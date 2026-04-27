import { Editor, Notice, Platform, Plugin, type ObsidianProtocolData } from "obsidian";
import { fetchBrains, fetchLists, submitVideo } from "./api";
import { BrainChatModal } from "./brain-chat-modal";
import { SearchLibraryModal } from "./search-modal";
import { ScopePickerModal, type PickerItem } from "./scope-picker";
import {
  ClippsSettingTab,
  DEFAULT_API_BASE_URL,
  DEFAULT_SETTINGS,
  readAuthRecord,
  type ClippsPluginSettings,
} from "./settings";

// The web app the user gets bounced to when starting the in-plugin sign-in
// flow. Lives at app.clippsapp.com/connect/obsidian — see
// packages/web/src/lib/components/ConnectObsidian.svelte. We hard-code the
// production host here rather than deriving it from `apiBaseUrl` because the
// API URL points at /api/api on cloudfunctions.net and isn't human-facing.
const SIGN_IN_BASE_URL = "https://app.clippsapp.com/connect/obsidian";

// 10-minute TTL on the in-flight CSRF nonce. If the user wanders off and the
// browser callback doesn't return within this window, we discard the nonce
// so a stale callback can't drop a key into the plugin without a fresh
// click on "Sign in".
const SIGN_IN_NONCE_TTL_MS = 10 * 60 * 1000;
import {
  listContentTypes,
  syncBrain,
  syncContentType,
  syncList,
  syncLibrary,
  type SyncSummary,
} from "./sync";

// Permissive URL regex used for "scan the active line for a URL". Covers
// http(s) only — Clipps doesn't accept file:// or other schemes anyway.
// We're deliberately not strict about the host: any non-whitespace,
// non-bracket chunk after the scheme is "the URL", trimmed of trailing
// punctuation to handle cases like "Check this out: https://x.com/."
const URL_REGEX = /https?:\/\/[^\s<>()[\]{}"']+/i;

export default class ClippsPlugin extends Plugin {
  settings: ClippsPluginSettings = { ...DEFAULT_SETTINGS };
  // Surfaced to the settings tab so the Storage section can show
  // "Currently 680 thumbnails ≈ 30 MB" without re-fetching the library.
  lastSyncedVideoCount = 0;
  private syncing = false;
  // CSRF nonce for the in-plugin sign-in flow. Generated when the user clicks
  // "Sign in with Clipps", validated when the obsidian://clipps-auth callback
  // fires. Held in memory only — never persisted to disk — so a crashed
  // Obsidian session forgets the in-flight flow rather than leaving a stale
  // nonce around. Refreshed on each new flow, expires after
  // SIGN_IN_NONCE_TTL_MS so we don't accept a callback for a flow the user
  // wandered away from.
  private signInNonce: { value: string; expiresAt: number } | null = null;
  // Keep a reference to the active settings tab so the protocol handler can
  // tell it to re-render once a key lands. Without this the user has to
  // close + reopen the settings pane to see the new connected state.
  private settingTab: ClippsSettingTab | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    // On first load, if we have no API key yet, try to pick one up from the
    // shared CLI auth file (~/.config/clipps/auth.json on desktop). Mobile
    // returns null and falls through to the manual paste flow.
    if (!this.settings.apiKey) {
      await this.refreshAuthFromCli();
    }

    this.settingTab = new ClippsSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);

    // Browser-side completion of the in-plugin sign-in flow. The web route
    // /connect/obsidian mints a labeled API key and bounces back here via
    // `obsidian://clipps-auth?key=<KEY>&state=<NONCE>&name=Obsidian+Plugin`.
    // Everything after the `?` becomes properties on `params`. The handler
    // validates the state nonce then writes the key into settings.
    this.registerObsidianProtocolHandler("clipps-auth", (params) => {
      this.handleAuthCallback(params);
    });

    // Main sync command. Routes to a picker when the user has set a
    // non-library default scope, otherwise runs the whole-library sync.
    this.addCommand({
      id: "clipps-sync",
      name: "Sync from Clipps",
      callback: () => {
        void this.runDefaultSync();
      },
    });

    // Explicit scoped commands — always open a picker, regardless of the
    // default scope setting.
    this.addCommand({
      id: "clipps-sync-brain",
      name: "Sync a brain",
      callback: () => {
        void this.openBrainPicker();
      },
    });

    this.addCommand({
      id: "clipps-sync-list",
      name: "Sync a list",
      callback: () => {
        void this.openListPicker();
      },
    });

    this.addCommand({
      id: "clipps-sync-content-type",
      name: "Sync a content type",
      callback: () => {
        void this.openContentTypePicker();
      },
    });

    // ── v0.3 commands: save URL, search library, brain chat ────────────
    this.addCommand({
      id: "clipps-save-url",
      name: "Save this URL",
      // editorCallback gives us the active Editor + view so we can read
      // the selection / current line without manually walking the
      // workspace tree. We don't need the view here — Editor alone
      // covers selection and cursor + line introspection.
      editorCallback: (editor) => {
        void this.saveUrlFromEditor(editor);
      },
    });

    this.addCommand({
      id: "clipps-search",
      name: "Search library",
      callback: () => {
        this.openSearchModal();
      },
    });

    this.addCommand({
      id: "clipps-brain-chat",
      name: "Ask my brain...",
      callback: () => {
        void this.openBrainChat();
      },
    });

    this.addRibbonIcon("refresh-cw", "Sync Clipps library", () => {
      void this.runDefaultSync();
    });
  }

  onunload(): void {
    // Nothing persistent to tear down — settings are saved on change and
    // there are no long-running listeners.
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<ClippsPluginSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
    // Mobile-safe defaults: if the user has never explicitly opted in on this
    // device, force the heavy mirror toggles off. Stored values still win on
    // re-launch — we only override when there's no stored mirror state at all.
    if (Platform.isMobile && !stored) {
      this.settings.mirrorThumbnails = false;
      this.settings.mirrorPrivateMedia = false;
      this.settings.mirrorVideoFiles = false;
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * Re-read ~/.config/clipps/auth.json. Returns true if a valid key was
   * loaded and persisted into plugin settings, false otherwise. Safe to
   * call on mobile — it just returns false.
   */
  async refreshAuthFromCli(): Promise<boolean> {
    const record = await readAuthRecord();
    if (!record) return false;
    this.settings.apiKey = record.apiKey;
    this.settings.apiBaseUrl = record.apiBase || DEFAULT_API_BASE_URL;
    this.settings.authSource = "cli";
    this.settings.authEmail = record.userEmail || "";
    await this.saveSettings();
    return true;
  }

  // ── In-plugin sign-in flow ──────────────────────────────────────────
  // OAuth-style: plugin opens app.clippsapp.com/connect/obsidian?state=<n>
  // in the user's browser. The web route mints a labeled API key under the
  // user's Firebase identity and redirects back to
  // obsidian://clipps-auth?key=...&state=<n>. The plugin verifies the state
  // matches the one it just generated (CSRF) and writes the key into
  // settings. Manual paste stays available below the button as a fallback.

  /**
   * Open the Clipps web sign-in flow in the user's default browser. The
   * web route handles auth + key minting and bounces back via the
   * obsidian:// scheme. Stores a fresh CSRF nonce in plugin runtime memory
   * (NOT settings — ephemeral by design). The previous nonce, if any, is
   * discarded; a click on "Sign in" always supersedes any in-flight flow.
   */
  startSignInFlow(): void {
    const nonce = generateNonceHex();
    this.signInNonce = {
      value: nonce,
      expiresAt: Date.now() + SIGN_IN_NONCE_TTL_MS,
    };
    const url = `${SIGN_IN_BASE_URL}?state=${encodeURIComponent(nonce)}`;
    // window.open + _blank pops the user's default browser on desktop and
    // the system browser on mobile. Obsidian's renderer is Chromium, so the
    // built-in window.open is reliable across platforms.
    window.open(url, "_blank");
    new Notice(
      "Clipps: continue in your browser. Come back once Clipps redirects you.",
    );
  }

  /**
   * Validate and apply a `obsidian://clipps-auth?...` callback. Refuses to
   * write a key if the nonce is missing, expired, or doesn't match. The
   * nonce is consumed regardless of outcome so a leaked callback URL can't
   * be replayed.
   */
  async handleAuthCallback(params: ObsidianProtocolData): Promise<void> {
    const incomingState = typeof params.state === "string" ? params.state : "";
    const incomingKey = typeof params.key === "string" ? params.key.trim() : "";
    const incomingName = typeof params.name === "string" ? params.name : "";
    const incomingError = typeof params.error === "string" ? params.error : "";

    // Always consume the nonce so a callback (success or failure) can't be
    // replayed against a future flow.
    const expected = this.signInNonce;
    this.signInNonce = null;

    if (incomingError) {
      new Notice(`Clipps: sign-in failed. ${incomingError}`);
      return;
    }
    if (!expected) {
      new Notice(
        "Clipps: sign-in callback arrived without an active flow. Click \"Sign in with Clipps\" again.",
      );
      return;
    }
    if (Date.now() > expected.expiresAt) {
      new Notice(
        "Clipps: sign-in flow expired. Click \"Sign in with Clipps\" again.",
      );
      return;
    }
    if (!incomingState || incomingState !== expected.value) {
      // Mismatch is the CSRF guard — bail loudly.
      new Notice(
        "Clipps: sign-in state mismatch. The callback didn't match the flow we started — for safety, no key was saved. Try again.",
      );
      return;
    }
    if (!incomingKey) {
      new Notice("Clipps: sign-in callback was missing the API key.");
      return;
    }

    this.settings.apiKey = incomingKey;
    // The web route mints the key under the active Firebase user, so we
    // record the source as "manual" — same handling as the paste field.
    // The callback also passes the key name; we don't store that today
    // (settings.ts only tracks an authEmail), but it's available if a
    // future iteration wants to surface "Connected as Obsidian Plugin".
    this.settings.authSource = "manual";
    this.settings.authEmail = "";
    await this.saveSettings();

    new Notice(
      incomingName
        ? `Clipps: signed in. Saved key "${incomingName}".`
        : "Clipps: signed in.",
    );
    // Re-render the settings tab so the input field shows the new key
    // immediately. display() is idempotent — safe to call even if the tab
    // isn't currently visible.
    this.settingTab?.display();
  }

  /**
   * Run whatever sync the `defaultSyncScope` setting points at. Library
   * runs immediately; the other three open a picker.
   */
  private async runDefaultSync(): Promise<void> {
    if (!this.requireKey()) return;
    switch (this.settings.defaultSyncScope) {
      case "brain":
        return this.openBrainPicker();
      case "list":
        return this.openListPicker();
      case "content-type":
        return this.openContentTypePicker();
      case "library":
      default:
        return this.syncLibrary();
    }
  }

  private requireKey(): boolean {
    if (!this.settings.apiKey) {
      new Notice("Clipps: add an API key in plugin settings first.");
      return false;
    }
    return true;
  }

  /**
   * Wraps a sync coroutine with the spinner-style guard around `this.syncing`.
   * Returns early if a sync is already running. Centralises notice + error
   * handling so each scoped sync looks the same to the user.
   */
  private async runSync(label: string, work: () => Promise<SyncSummary>): Promise<void> {
    if (this.syncing) {
      new Notice("Clipps: sync already in progress.");
      return;
    }
    this.syncing = true;
    try {
      const summary = await work();
      this.lastSyncedVideoCount = summary.total;
      const mirrored = summary.mirrored;
      const mirrorParts: string[] = [];
      if (mirrored.thumbnails) mirrorParts.push(`${mirrored.thumbnails} thumbnails`);
      if (mirrored.privateFiles) mirrorParts.push(`${mirrored.privateFiles} files`);
      if (mirrored.videos) mirrorParts.push(`${mirrored.videos} videos`);
      const mirrorMsg = mirrorParts.length ? `, mirrored ${mirrorParts.join(", ")}` : "";
      const orphanMsg = mirrored.orphansDeleted
        ? `, cleaned ${mirrored.orphansDeleted} orphan${mirrored.orphansDeleted === 1 ? "" : "s"}`
        : "";
      new Notice(
        `Clipps: ${label} synced ${summary.written} video${summary.written === 1 ? "" : "s"}, ` +
          `skipped ${summary.skipped} unchanged${mirrorMsg}${orphanMsg}.`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Clipps: sync failed. ${message}`);
      console.error("Clipps sync failed", err);
    } finally {
      this.syncing = false;
    }
  }

  async syncLibrary(): Promise<void> {
    if (!this.requireKey()) return;
    await this.runSync("library", () => syncLibrary(this.app, this.settings));
  }

  private async openBrainPicker(): Promise<void> {
    if (!this.requireKey()) return;
    let brains;
    try {
      brains = await fetchBrains(this.settings.apiBaseUrl, this.settings.apiKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Clipps: couldn't load brains. ${message}`);
      return;
    }
    const items: PickerItem[] = brains.map((brain) => ({
      id: brain.id,
      name: brain.name || brain.id,
      description: brain.description,
      // Brain summaries include the videoIds list; surface the count so the
      // user knows what they're about to pull. Falls back gracefully.
      count: Array.isArray(brain.videoIds) ? brain.videoIds.length : undefined,
    }));
    new ScopePickerModal(this.app, {
      title: "Sync a brain",
      items,
      placeholder: "Filter brains…",
      emptyMessage:
        "You don't have any brains yet. Create one at app.clippsapp.com.",
      onPick: (item) => {
        void this.runSync(`brain "${item.name}"`, () =>
          syncBrain(this.app, this.settings, item.id, item.name),
        );
      },
    }).open();
  }

  private async openListPicker(): Promise<void> {
    if (!this.requireKey()) return;
    let lists;
    try {
      lists = await fetchLists(this.settings.apiBaseUrl, this.settings.apiKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Clipps: couldn't load lists. ${message}`);
      return;
    }
    const items: PickerItem[] = lists.map((list) => ({
      id: list.id,
      name: list.name || list.id,
      description: list.description,
      count: Array.isArray(list.videoIds) ? list.videoIds.length : undefined,
    }));
    new ScopePickerModal(this.app, {
      title: "Sync a list",
      items,
      placeholder: "Filter lists…",
      emptyMessage:
        "You don't have any lists yet. Create one at app.clippsapp.com.",
      onPick: (item) => {
        void this.runSync(`list "${item.name}"`, () =>
          syncList(this.app, this.settings, item.id, item.name),
        );
      },
    }).open();
  }

  private async openContentTypePicker(): Promise<void> {
    if (!this.requireKey()) return;
    let entries;
    try {
      entries = await listContentTypes(this.settings);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Clipps: couldn't load content types. ${message}`);
      return;
    }
    const items: PickerItem[] = entries.map(({ slug, count }) => ({
      id: slug,
      name: slug,
      // Slugs are short — no description to show, just the count of videos
      // with that module's data populated. That's the only metadata we have
      // without re-resolving the user's module list.
      count,
    }));
    new ScopePickerModal(this.app, {
      title: "Sync a content type",
      items,
      placeholder: "Filter content types…",
      emptyMessage:
        "No content types found yet — your library has no videos with module data.",
      onPick: (item) => {
        void this.runSync(`content type "${item.id}"`, () =>
          syncContentType(this.app, this.settings, item.id),
        );
      },
    }).open();
  }

  // ── v0.3 command implementations ──────────────────────────────────────

  /**
   * Find the URL the user wants to save: prefer an active selection over a
   * cursor-only line scan. Returns the matched URL plus a marker telling
   * the caller whether to honour the editor-rewrite path. Cursor-only
   * matches never trigger the rewrite (we'd be overwriting characters
   * the user didn't ask us to touch).
   */
  private extractUrlFromEditor(editor: Editor): {
    url: string;
    selectionRange: { from: { line: number; ch: number }; to: { line: number; ch: number } } | null;
  } | null {
    const selection = editor.getSelection();
    if (selection) {
      const match = selection.match(URL_REGEX);
      if (match) {
        const url = trimTrailingPunctuation(match[0]);
        const from = editor.getCursor("from");
        const to = editor.getCursor("to");
        return { url, selectionRange: { from, to } };
      }
    }
    // Fall back to scanning the line under the cursor. This intentionally
    // does NOT walk neighbouring lines — keeps the "what gets saved" mental
    // model predictable.
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const lineMatch = line.match(URL_REGEX);
    if (lineMatch) {
      const url = trimTrailingPunctuation(lineMatch[0]);
      return { url, selectionRange: null };
    }
    return null;
  }

  private async saveUrlFromEditor(editor: Editor): Promise<void> {
    if (!this.requireKey()) return;

    const found = this.extractUrlFromEditor(editor);
    if (!found) {
      new Notice(
        "Clipps: highlight a URL or place the cursor on a line containing one.",
      );
      return;
    }

    new Notice("Clipps: saving…");
    let saved;
    try {
      saved = await submitVideo(
        this.settings.apiBaseUrl,
        this.settings.apiKey,
        found.url,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Clipps: save failed: ${message}`);
      return;
    }

    new Notice(
      `Clipps: saved as ${saved.videoId} — will appear on next sync.`,
    );

    // Inline rewrite — only when the user had a selection AND the toggle
    // is on. Cursor-only saves leave the editor untouched so we don't
    // mangle a line the user didn't intend to mutate.
    if (this.settings.replaceUrlOnSave && found.selectionRange) {
      const replacement = `[${saved.sourceUrl}](${saved.sourceUrl}) (saved to Clipps as ${saved.videoId})`;
      editor.replaceRange(
        replacement,
        found.selectionRange.from,
        found.selectionRange.to,
      );
    }
  }

  private openSearchModal(): void {
    if (!this.requireKey()) return;
    new SearchLibraryModal(this.app, {
      settings: this.settings,
      onSyncRequest: () => this.syncLibrary(),
    }).open();
  }

  /**
   * Two-step brain chat: pick a brain via the existing scope picker,
   * then open the chat modal scoped to that brain. We reuse the picker
   * code path even though the post-pick action isn't a sync — the
   * picker doesn't know or care what onPick does, so it's the natural
   * place to mount this UI.
   */
  private async openBrainChat(): Promise<void> {
    if (!this.requireKey()) return;
    let brains;
    try {
      brains = await fetchBrains(this.settings.apiBaseUrl, this.settings.apiKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Clipps: couldn't load brains. ${message}`);
      return;
    }
    if (!brains.length) {
      new Notice(
        "Clipps: you don't have any brains yet. Create one at app.clippsapp.com.",
      );
      return;
    }
    const items: PickerItem[] = brains.map((brain) => ({
      id: brain.id,
      name: brain.name || brain.id,
      description: brain.description,
      count: Array.isArray(brain.videoIds) ? brain.videoIds.length : undefined,
    }));
    new ScopePickerModal(this.app, {
      title: "Ask my brain — pick a brain",
      items,
      placeholder: "Filter brains…",
      emptyMessage:
        "You don't have any brains yet. Create one at app.clippsapp.com.",
      onPick: (item) => {
        // Re-resolve the original brain summary so we can pass through
        // the description to the chat modal — the picker item only has
        // the description string, which is what we need anyway.
        const brain = brains.find((b) => b.id === item.id);
        new BrainChatModal(this.app, {
          settings: this.settings,
          brainId: item.id,
          brainName: item.name,
          brainDescription: brain?.description,
        }).open();
      },
    }).open();
  }
}

/**
 * Strip the kind of trailing punctuation that often sits next to a URL in
 * prose without being part of the URL itself: "Check https://x.com." or
 * "Check https://x.com," — we take the URL up to the trailing token. The
 * regex already excludes brackets and quotes, so we only deal with stray
 * sentence punctuation here.
 */
function trimTrailingPunctuation(url: string): string {
  return url.replace(/[.,;:!?]+$/, "");
}

/**
 * 32 random bytes encoded as 64 hex chars. Cryptographically secure on every
 * platform Obsidian runs (Chromium provides crypto.getRandomValues across
 * desktop, iOS, and Android). Used as the CSRF nonce for the sign-in flow.
 */
function generateNonceHex(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}
