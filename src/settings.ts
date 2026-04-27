import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type ClippsPlugin from "./main";
import {
  authPath,
  readAuthRecord,
  whoami,
  type AuthRecord,
} from "./api";

export interface ClippsPluginSettings {
  apiBaseUrl: string;
  apiKey: string;
  targetFolder: string;
  // Set when the apiKey was loaded from the shared CLI auth.json. Tracked so
  // the settings UI can show "Authenticated as <email>" / "Disconnect" instead
  // of the bare paste box.
  authSource: "manual" | "cli" | "";
  authEmail: string;
  // When true (default), the sync renders module-aware bodies with thumbnails,
  // watch providers, references, and per-module tables. Toggle off to fall
  // back to the original plain-text dump (Summary / Notes / Description /
  // Transcript only) for users who want minimal markdown.
  richRendering: boolean;
  // ── v0.2 mirror settings ──────────────────────────────────────────────
  // When on, the sync downloads each video's thumbnail.jpg into
  // <targetFolder>/_attachments/thumbnails/ and rewrites the markdown to
  // embed the local file. ~30 KB / thumbnail on average.
  mirrorThumbnails: boolean;
  // When on, the sync downloads user-uploaded private media (voice memos,
  // PDFs, screenshots, user-uploaded mp4s) into _attachments/private/.
  // These files ARE the user's only copy — useful for offline access and
  // long-term archive. Off by default everywhere because PDFs and audio
  // can add hundreds of MB to a vault.
  mirrorPrivateMedia: boolean;
  // When on, the sync downloads the original video file when one is
  // hosted in Clipps storage (TikTok / YouTube grabs, etc.). Very off by
  // default — a single 1080p TikTok is 5–20 MB and 680 of them tips you
  // into "gigabytes" territory.
  mirrorVideoFiles: boolean;
  // When on (default), the end-of-sync pass deletes attachments under
  // _attachments/{thumbnails|private|videos}/ for videoIds the server no
  // longer returns. Off if you want a pure archive that survives Clipps
  // server-side deletions.
  cleanupOrphans: boolean;
  // Routes the main "Clipps: Sync from Clipps" command. "library" keeps
  // the original whole-vault behaviour. The other three open a picker
  // before syncing — useful for users who only want to keep a single
  // brain or list mirrored. The three explicit scoped commands
  // (clipps-sync-brain / -list / -content-type) ignore this setting.
  defaultSyncScope: "library" | "brain" | "list" | "content-type";
  // ── v0.3 command toggles ──────────────────────────────────────────────
  // When on (default), "Clipps: Save this URL" replaces a selected URL in
  // the editor with `[<url>](<url>) (saved to Clipps as <id>)` so the
  // user sees the round-trip evidence inline. Cursor-only saves never
  // rewrite — only selected text is touched. Off if you'd rather keep
  // the editor surface untouched.
  replaceUrlOnSave: boolean;
  // When on, brain chat answers auto-insert into the active note as soon
  // as they arrive instead of waiting for the "Insert into note" button.
  // Off by default — most users want a chance to read before the answer
  // lands in their note. Turn on for a "draft as I chat" workflow.
  brainChatInsertOnConfirm: boolean;
  // Debounce window for the search modal. 300ms balances "feels
  // responsive" against "don't spam the API on every keystroke". Power
  // users on flaky networks may want to bump it higher.
  searchModalDebounceMs: number;
}

// The Cloud Functions service is named `api`, and its router matches paths
// beginning with `/api/...`, so the URL needs both segments. The CLI shares
// this same default (see clipps-cli/src/auth.ts → DEFAULT_API_BASE).
export const DEFAULT_API_BASE_URL =
  "https://us-central1-vidbrain-app.cloudfunctions.net/api/api";

export const DEFAULT_SETTINGS: ClippsPluginSettings = {
  apiBaseUrl: DEFAULT_API_BASE_URL,
  apiKey: "",
  targetFolder: "Clipps",
  authSource: "",
  authEmail: "",
  richRendering: true,
  // All mirror toggles ship off — the user opts in once they understand the
  // storage cost. On mobile we override to off regardless during onload.
  mirrorThumbnails: false,
  mirrorPrivateMedia: false,
  mirrorVideoFiles: false,
  cleanupOrphans: true,
  defaultSyncScope: "library",
  replaceUrlOnSave: true,
  brainChatInsertOnConfirm: false,
  searchModalDebounceMs: 300,
};

export class ClippsSettingTab extends PluginSettingTab {
  plugin: ClippsPlugin;

  constructor(app: App, plugin: ClippsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Clipps" });

    if (this.plugin.settings.authSource === "cli" && this.plugin.settings.apiKey) {
      this.renderConnected(containerEl);
    } else {
      this.renderDisconnected(containerEl);
    }

    this.renderStorageSection(containerEl);

    new Setting(containerEl)
      .setName("Target folder")
      .setDesc(
        "Vault-relative folder where Clipps notes will be written. Created automatically if missing.",
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.targetFolder)
          .setValue(this.plugin.settings.targetFolder)
          .onChange(async (value) => {
            // Strip leading/trailing slashes — Obsidian wants vault-relative paths.
            const cleaned = value.trim().replace(/^\/+|\/+$/g, "");
            this.plugin.settings.targetFolder = cleaned || DEFAULT_SETTINGS.targetFolder;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Rich rendering")
      .setDesc(
        "Render module-aware notes with thumbnails, watch providers, references, recipes, etc. Disable for plain Summary / Notes / Description / Transcript markdown.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.richRendering)
          .onChange(async (value) => {
            this.plugin.settings.richRendering = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default sync scope")
      .setDesc(
        "What the main Sync command (Cmd/Ctrl+P → \"Clipps: Sync from Clipps\") does. " +
          "Library = whole library, no prompt. Brain / List / Content opens a picker on every sync. " +
          "The explicit \"Sync a brain\", \"Sync a list\", and \"Sync a content type\" commands always work regardless of this setting.",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("library", "Library (sync everything)")
          .addOption("brain", "Brain (pick a brain on each sync)")
          .addOption("list", "List (pick a list on each sync)")
          .addOption("content-type", "Content type (pick a content type)")
          .setValue(this.plugin.settings.defaultSyncScope)
          .onChange(async (value) => {
            this.plugin.settings.defaultSyncScope =
              value as ClippsPluginSettings["defaultSyncScope"];
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Sync now")
      .setDesc("Pull every video from your Clipps library into the target folder.")
      .addButton((button) =>
        button
          .setButtonText("Sync")
          .onClick(async () => {
            button.setDisabled(true);
            try {
              await this.plugin.syncLibrary();
            } finally {
              button.setDisabled(false);
            }
          }),
      );

    this.renderCommandsSection(containerEl);
  }

  // --- Commands section (v0.3) ---
  // Tunes the behaviour of the new editor commands: "Save this URL",
  // "Search library", and "Ask my brain…". Defaults are sensible — these
  // are surfaced for power users who want a different feel without us
  // baking opinions into the commands themselves.
  private renderCommandsSection(containerEl: HTMLElement): void {
    containerEl.createEl("h3", { text: "Commands" });

    new Setting(containerEl)
      .setName("Replace URL with Clipps link on save")
      .setDesc(
        "When you save a selected URL via \"Clipps: Save this URL\", replace it inline with " +
          "`[<url>](<url>) (saved to Clipps as <id>)`. Cursor-only saves (no selection) are never rewritten.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.replaceUrlOnSave)
          .onChange(async (value) => {
            this.plugin.settings.replaceUrlOnSave = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Auto-insert brain chat answers")
      .setDesc(
        "Insert each brain chat answer into the active note as it arrives, instead of waiting for the " +
          "\"Insert into note\" button. Off by default — keeps your note clean while you read the response.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.brainChatInsertOnConfirm)
          .onChange(async (value) => {
            this.plugin.settings.brainChatInsertOnConfirm = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Search debounce (ms)")
      .setDesc(
        "How long the search modal waits after each keystroke before hitting the Clipps API. Higher = fewer requests, slower feel.",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("150", "150 ms (fast)")
          .addOption("300", "300 ms (default)")
          .addOption("500", "500 ms (relaxed)")
          .addOption("800", "800 ms (slow)")
          .setValue(String(this.plugin.settings.searchModalDebounceMs))
          .onChange(async (value) => {
            const parsed = Number(value);
            this.plugin.settings.searchModalDebounceMs =
              Number.isFinite(parsed) && parsed > 0 ? parsed : 300;
            await this.plugin.saveSettings();
          }),
      );
  }

  // --- Storage / mirror section (v0.2) ---
  private renderStorageSection(containerEl: HTMLElement): void {
    containerEl.createEl("h3", { text: "Storage" });

    if (Platform.isMobile) {
      const warn = containerEl.createEl("div", {
        cls: "callout callout-warning",
      });
      warn.style.padding = "8px 12px";
      warn.style.margin = "8px 0";
      warn.style.borderLeft = "3px solid var(--text-warning)";
      warn.style.background = "var(--background-secondary)";
      warn.style.opacity = "0.85";
      warn.setText(
        "Mirroring media files on mobile is not recommended due to storage and battery limits.",
      );
    }

    // "Currently used" line — async-stat the attachments folder if we can.
    const usageEl = containerEl.createEl("p");
    usageEl.style.fontSize = "0.85em";
    usageEl.style.opacity = "0.7";
    usageEl.style.marginTop = "0";
    usageEl.setText("Calculating attachment size…");
    if (Platform.isMobile) {
      // Recursive stat is slow on mobile filesystems and Obsidian's adapter
      // doesn't expose a single-call directory size. Skip rather than hang.
      usageEl.setText("");
    } else {
      void this.computeAttachmentSize().then((bytes) => {
        if (bytes < 0) {
          usageEl.setText("");
        } else if (bytes === 0) {
          usageEl.setText("Mirror folder is empty.");
        } else {
          usageEl.setText(`Currently mirroring ${formatBytes(bytes)} in _attachments/.`);
        }
      });
    }

    const videoCount = this.plugin.lastSyncedVideoCount;
    const thumbDesc =
      "Save each video's thumbnail.jpg into the vault and embed it locally. About 30 KB per thumbnail — small, but adds up across a large library.";
    const thumbEstimate =
      videoCount > 0
        ? `Currently ${videoCount} videos ≈ ${formatBytes(videoCount * 30 * 1024)} of thumbnails.`
        : "";

    new Setting(containerEl)
      .setName("Mirror thumbnails")
      .setDesc(thumbEstimate ? `${thumbDesc} ${thumbEstimate}` : thumbDesc)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.mirrorThumbnails)
          .onChange(async (value) => {
            this.plugin.settings.mirrorThumbnails = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Mirror private media")
      .setDesc(
        "Save user-uploaded files (voice notes, PDFs, screenshots, uploaded mp4s) into the vault. " +
          "These uploads are your only copy in Clipps — mirroring keeps a redundant offline copy. " +
          "Can run from tens of MB up to several GB depending on what you've uploaded.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.mirrorPrivateMedia)
          .onChange(async (value) => {
            this.plugin.settings.mirrorPrivateMedia = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Mirror original video files")
      .setDesc(
        "Download source mp4 files into your vault for videos you uploaded directly. " +
          "Public-source videos (TikTok, YouTube, Instagram, Reddit, Twitter) are not retained " +
          "after Clipps finishes analysis, so this toggle has no effect on them. " +
          "Can add gigabytes if you upload large mp4 files yourself.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.mirrorVideoFiles)
          .onChange(async (value) => {
            this.plugin.settings.mirrorVideoFiles = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Clean up orphaned attachments")
      .setDesc(
        "After each sync, delete attachments whose video has been removed from Clipps. " +
          "Turn off if you want to keep mirrored files around even after deleting the source clip.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.cleanupOrphans)
          .onChange(async (value) => {
            this.plugin.settings.cleanupOrphans = value;
            await this.plugin.saveSettings();
          }),
      );
  }

  /**
   * Walk <targetFolder>/_attachments/ and sum file sizes. Returns -1 when the
   * folder doesn't exist or the adapter throws (e.g. permission issues).
   */
  private async computeAttachmentSize(): Promise<number> {
    const folder = this.plugin.settings.targetFolder.replace(/^\/+|\/+$/g, "");
    const root = `${folder}/_attachments`;
    const adapter = this.app.vault.adapter;
    try {
      const exists = await adapter.exists(root);
      if (!exists) return 0;
    } catch {
      return -1;
    }
    let total = 0;
    const stack: string[] = [root];
    while (stack.length) {
      const dir = stack.pop()!;
      let listed;
      try {
        listed = await adapter.list(dir);
      } catch {
        continue;
      }
      for (const file of listed.files) {
        try {
          const stat = await adapter.stat(file);
          if (stat && typeof stat.size === "number") total += stat.size;
        } catch {
          // Skip unreadable files.
        }
      }
      for (const sub of listed.folders) stack.push(sub);
    }
    return total;
  }

  // --- Connected state (auth came from ~/.config/clipps/auth.json) ---
  private renderConnected(containerEl: HTMLElement): void {
    const who = this.plugin.settings.authEmail || "Clipps";
    const desc = containerEl.createEl("p");
    desc.appendText("Authenticated as ");
    desc.createEl("strong", { text: who });
    desc.appendText(" via the Clipps CLI auth file.");

    new Setting(containerEl)
      .setName("Disconnect")
      .setDesc(
        "Forget the API key in this plugin. The shared auth file at ~/.config/clipps/auth.json is left untouched.",
      )
      .addButton((button) =>
        button
          .setButtonText("Disconnect")
          .setWarning()
          .onClick(async () => {
            this.plugin.settings.apiKey = "";
            this.plugin.settings.authSource = "";
            this.plugin.settings.authEmail = "";
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName("Reload from auth.json")
      .setDesc("Re-read the shared CLI auth file in case you ran `clipps login` again.")
      .addButton((button) =>
        button
          .setButtonText("Reload")
          .onClick(async () => {
            const reloaded = await this.plugin.refreshAuthFromCli();
            if (reloaded) {
              new Notice("Clipps: reloaded auth from CLI.");
              this.display();
            } else {
              new Notice("Clipps: no valid auth.json found.");
            }
          }),
      );
  }

  // --- Disconnected state (manual paste, optionally try to auto-detect) ---
  private renderDisconnected(containerEl: HTMLElement): void {
    containerEl.createEl("p", {
      text: "Sync your Clipps library into your vault. Either run `clipps login` from the CLI and reload, or paste a Clipps API key from app.clippsapp.com → Settings → Developer.",
    });

    if (Platform.isDesktop) {
      new Setting(containerEl)
        .setName("Reload from auth.json")
        .setDesc(
          `Auto-detect credentials saved by the Clipps CLI at ${authPath()}.`,
        )
        .addButton((button) =>
          button
            .setButtonText("Reload from auth.json")
            .setCta()
            .onClick(async () => {
              const reloaded = await this.plugin.refreshAuthFromCli();
              if (reloaded) {
                new Notice("Clipps: connected via CLI auth file.");
                this.display();
              } else {
                new Notice(
                  "Clipps: no auth.json found. Run `clipps login` first or paste an API key below.",
                );
              }
            }),
        );
    } else {
      // On mobile, fs is unavailable. Be explicit so the user isn't confused.
      const note = containerEl.createEl("p");
      note.style.opacity = "0.7";
      note.setText(
        "Mobile Obsidian can't read the CLI auth file. Paste an API key below.",
      );
    }

    // OAuth-style in-plugin sign-in. One click bounces the user to
    // app.clippsapp.com/connect/obsidian, which mints a labeled API key
    // under their account and redirects back via obsidian://clipps-auth.
    // The manual paste field below is intentionally kept as a fallback —
    // mobile users without a default-app association for obsidian:// URIs
    // sometimes prefer copy/paste, and CLI users may already have a key
    // they want to reuse.
    new Setting(containerEl)
      .setName("Sign in with Clipps")
      .setDesc(
        "Open Clipps in your browser to mint a key and connect this plugin automatically.",
      )
      .addButton((button) =>
        button
          .setButtonText(this.plugin.settings.apiKey ? "Re-authenticate" : "Sign in")
          .setCta()
          .onClick(() => {
            this.plugin.startSignInFlow();
          }),
      );

    new Setting(containerEl)
      .setName("API base URL")
      .setDesc(
        "Where the Clipps backend lives. Most users should leave this on the default.",
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.apiBaseUrl)
          .setValue(this.plugin.settings.apiBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.apiBaseUrl = value.trim() || DEFAULT_SETTINGS.apiBaseUrl;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("API key")
      .setDesc(
        "A Clipps-issued API key. Generate one at app.clippsapp.com → Settings → Developer, or use the Sign in button above.",
      )
      .addText((text) => {
        text
          .setPlaceholder("clp_...")
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (value) => {
            const trimmed = value.trim();
            this.plugin.settings.apiKey = trimmed;
            // Manual paste resets any prior CLI-sourced auth metadata.
            this.plugin.settings.authSource = trimmed ? "manual" : "";
            this.plugin.settings.authEmail = "";
            await this.plugin.saveSettings();
          });
        text.inputEl.type = "password";
        text.inputEl.autocomplete = "off";
      });

    new Setting(containerEl)
      .setName("Test connection")
      .setDesc("Verify the API key is valid and the backend is reachable.")
      .addButton((button) =>
        button
          .setButtonText("Test")
          .setCta()
          .onClick(async () => {
            button.setDisabled(true);
            button.setButtonText("Testing…");
            try {
              const me = await whoami(
                this.plugin.settings.apiBaseUrl,
                this.plugin.settings.apiKey,
              );
              const who = me.email || me.handle || me.uid || "unknown user";
              new Notice(`Clipps: connected as ${who}.`);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              new Notice(`Clipps: connection failed. ${message}`);
            } finally {
              button.setDisabled(false);
              button.setButtonText("Test");
            }
          }),
      );
  }
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = n;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  // 1 decimal once we cross to KB+, integer for raw bytes.
  return i === 0 ? `${Math.round(value)} ${units[i]}` : `${value.toFixed(1)} ${units[i]}`;
}

// Re-export so main.ts can call it without pulling in the api module twice.
export type { AuthRecord };
export { readAuthRecord };
