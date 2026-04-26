import { Modal, Notice, TFile, type App } from "obsidian";
import { searchLibrary, type SearchResult } from "./api";
import type { ClippsPluginSettings } from "./settings";

interface SearchModalOptions {
  settings: ClippsPluginSettings;
  // Caller-supplied callback for the per-row "Sync now" fallback when a hit
  // hasn't been imported into the vault yet. Lets the modal reuse the same
  // sync coroutine the main library command runs without re-importing it
  // (and pulling in the heavy sync.ts module up front).
  onSyncRequest: () => Promise<void> | void;
}

/**
 * Free-form search across the user's Clipps library. The list is wired to
 * the synced vault via the `clipps_id` frontmatter field — clicking a row
 * opens the local note when one exists, or surfaces a "Sync now" prompt
 * when the result hasn't been imported yet (e.g. the user just saved it
 * via "Clipps: Save this URL" but hasn't run a sync).
 *
 * Mirrors the structure of `ScopePickerModal`: search input + scrollable
 * list with arrow-key navigation. We don't reuse ScopePickerModal directly
 * because rows here need extra metadata (platform badge, summary, dynamic
 * "open vs sync" affordance per row) and the loading lifecycle is
 * different — list refreshes on every debounced keystroke instead of
 * filtering a static array.
 */
export class SearchLibraryModal extends Modal {
  private readonly options: SearchModalOptions;
  private query = "";
  private highlightIndex = 0;
  private results: SearchResult[] = [];
  private listEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  // Tracks the active debounce timer so successive keystrokes cancel the
  // pending fetch instead of stacking up. Null between keystrokes / after
  // the request fires.
  private debounceHandle: number | null = null;
  // Monotonically increasing request token. Each fetch records the token
  // it was issued under so out-of-order responses (slow first request,
  // fast second request) don't clobber the displayed results.
  private latestRequest = 0;

  constructor(app: App, options: SearchModalOptions) {
    super(app);
    this.options = options;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("clipps-search-modal");

    contentEl.createEl("h3", { text: "Search Clipps library" });

    const input = contentEl.createEl("input", {
      attr: {
        type: "search",
        placeholder: "Search titles, summaries, transcripts…",
        spellcheck: "false",
      },
    });
    input.style.width = "100%";
    input.style.marginBottom = "8px";
    input.style.padding = "6px 8px";
    input.style.boxSizing = "border-box";

    const status = contentEl.createEl("div");
    status.style.fontSize = "0.85em";
    status.style.opacity = "0.7";
    status.style.marginBottom = "6px";
    status.setText("Type to search.");
    this.statusEl = status;

    const list = contentEl.createEl("div");
    list.style.maxHeight = "420px";
    list.style.overflowY = "auto";
    list.style.borderTop = "1px solid var(--background-modifier-border)";
    this.listEl = list;

    input.addEventListener("input", () => {
      this.query = input.value;
      this.highlightIndex = 0;
      this.scheduleSearch();
    });

    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (this.results.length === 0) return;
        this.highlightIndex = Math.min(this.highlightIndex + 1, this.results.length - 1);
        this.renderList();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (this.results.length === 0) return;
        this.highlightIndex = Math.max(this.highlightIndex - 1, 0);
        this.renderList();
      } else if (event.key === "Enter") {
        event.preventDefault();
        const target = this.results[this.highlightIndex];
        if (target) void this.openResult(target);
      }
    });

    window.setTimeout(() => input.focus(), 0);
  }

  onClose(): void {
    if (this.debounceHandle !== null) {
      window.clearTimeout(this.debounceHandle);
      this.debounceHandle = null;
    }
    this.contentEl.empty();
  }

  private scheduleSearch(): void {
    if (this.debounceHandle !== null) {
      window.clearTimeout(this.debounceHandle);
    }
    const trimmed = this.query.trim();
    if (!trimmed) {
      this.results = [];
      this.renderList();
      this.statusEl?.setText("Type to search.");
      return;
    }
    const wait = this.options.settings.searchModalDebounceMs || 300;
    this.debounceHandle = window.setTimeout(() => {
      this.debounceHandle = null;
      void this.runSearch(trimmed);
    }, wait);
  }

  private async runSearch(query: string): Promise<void> {
    const requestToken = ++this.latestRequest;
    this.statusEl?.setText("Searching…");
    try {
      const results = await searchLibrary(
        this.options.settings.apiBaseUrl,
        this.options.settings.apiKey,
        query,
      );
      // A newer keystroke fired while we were in flight — drop the stale
      // result rather than overwrite the user's current display.
      if (requestToken !== this.latestRequest) return;
      this.results = results;
      this.highlightIndex = 0;
      this.renderList();
      if (results.length === 0) {
        this.statusEl?.setText("No matches.");
      } else {
        this.statusEl?.setText(
          `${results.length} result${results.length === 1 ? "" : "s"}.`,
        );
      }
    } catch (err) {
      if (requestToken !== this.latestRequest) return;
      const message = err instanceof Error ? err.message : String(err);
      this.statusEl?.setText(`Search failed: ${message}`);
      this.results = [];
      this.renderList();
    }
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();

    if (this.results.length === 0) return;

    this.results.forEach((result, index) => {
      const row = list.createEl("div");
      row.style.padding = "8px 10px";
      row.style.cursor = "pointer";
      row.style.borderBottom = "1px solid var(--background-modifier-border)";
      row.style.display = "flex";
      row.style.flexDirection = "column";
      row.style.gap = "2px";
      if (index === this.highlightIndex) {
        row.style.background = "var(--background-modifier-hover)";
      }

      const top = row.createEl("div");
      top.style.display = "flex";
      top.style.justifyContent = "space-between";
      top.style.alignItems = "baseline";
      top.style.gap = "12px";

      const title = top.createEl("span", { text: result.title || "(untitled)" });
      title.style.fontWeight = "600";
      title.style.overflow = "hidden";
      title.style.textOverflow = "ellipsis";
      title.style.whiteSpace = "nowrap";
      title.style.flex = "1";

      const right = top.createEl("div");
      right.style.display = "flex";
      right.style.gap = "6px";
      right.style.alignItems = "center";

      if (result.platform) {
        const badge = right.createEl("span", { text: result.platform });
        badge.style.fontSize = "0.7em";
        badge.style.padding = "2px 6px";
        badge.style.borderRadius = "10px";
        badge.style.background = "var(--background-secondary)";
        badge.style.opacity = "0.8";
        badge.style.textTransform = "lowercase";
      }

      // Inline status — flips between "Open" (when synced) and "Sync now"
      // (when the result lives only in Clipps). Resolved per-render so a
      // fresh sync surface immediately reflects when a row becomes openable.
      const synced = this.findSyncedFile(result.videoId);
      const action = right.createEl("button", {
        text: synced ? "Open" : "Sync now",
      });
      action.style.fontSize = "0.75em";
      action.style.padding = "2px 8px";
      action.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.handleAction(result);
      });

      if (result.summary) {
        const summary = row.createEl("div");
        summary.style.fontSize = "0.85em";
        summary.style.opacity = "0.7";
        summary.style.overflow = "hidden";
        summary.style.textOverflow = "ellipsis";
        summary.style.whiteSpace = "nowrap";
        summary.setText(result.summary);
      }

      row.addEventListener("mouseenter", () => {
        this.highlightIndex = index;
        this.renderList();
      });
      row.addEventListener("click", () => {
        void this.openResult(result);
      });
    });
  }

  /**
   * Walk every markdown file in the vault and find the one whose
   * frontmatter `clipps_id` matches. Done via a metadata-cache lookup so
   * we don't have to read each file off disk — Obsidian's cache is
   * populated lazily as files are loaded, but library-synced notes have
   * already been seen by the cache by the time the user can open this
   * modal (the sync `vault.create` / `vault.modify` triggers a cache
   * refresh).
   */
  private findSyncedFile(videoId: string): TFile | null {
    if (!videoId) return null;
    const files = this.app.vault.getMarkdownFiles();
    for (const file of files) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fmId = cache?.frontmatter?.clipps_id;
      if (typeof fmId === "string" && fmId === videoId) return file;
    }
    return null;
  }

  /**
   * Click-on-row vs click-on-button both end up here. If the clip is
   * already in the vault, open it; otherwise prompt for a sync. Keeps the
   * "happy path" a single click and the "missing path" a single click +
   * a Notice the user can act on.
   */
  private async openResult(result: SearchResult): Promise<void> {
    const file = this.findSyncedFile(result.videoId);
    if (file) {
      this.close();
      window.setTimeout(() => {
        void this.app.workspace.openLinkText(file.path, "");
      }, 0);
      return;
    }
    new Notice(
      `Clipps: "${result.title}" isn't in your vault yet. Run "Clipps: Sync from Clipps" to import it.`,
    );
  }

  private async handleAction(result: SearchResult): Promise<void> {
    const file = this.findSyncedFile(result.videoId);
    if (file) {
      void this.openResult(result);
      return;
    }
    // Sync-now fallback: dismiss the modal and trigger the caller's sync
    // coroutine. After the sync the user can re-open this modal and the
    // row will resolve to "Open".
    this.close();
    window.setTimeout(() => {
      void this.options.onSyncRequest();
    }, 0);
  }
}
