import {
  Component,
  MarkdownRenderer,
  MarkdownView,
  Modal,
  Notice,
  TFile,
  type App,
} from "obsidian";
import {
  brainQuery,
  type BrainChatHistoryEntry,
  type BrainChatResponse,
  type BrainChatSource,
} from "./api";
import type { ClippsPluginSettings } from "./settings";

interface BrainChatOptions {
  settings: ClippsPluginSettings;
  brainId: string;
  brainName: string;
  brainDescription?: string;
}

interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
  // Sources only populated on assistant turns. Keeping them on the same
  // structure (rather than a parallel array) makes "insert into note"
  // a single-pass loop.
  sources?: BrainChatSource[];
}

/**
 * Multi-turn brain chat. The user picks a brain via ScopePickerModal
 * upstream; this modal scopes every /api/brain/query call to that brain
 * via filter.brainId. Conversation history is sent on each turn so the
 * model has prior context (server caps history at 50 entries — we send
 * everything below that ceiling).
 *
 * The modal is built around three regions stacked vertically:
 *   header: brain name + description + provider badge after first response
 *   conversation pane: rendered Q&A turns, scrolls
 *   input row: textarea + Send + "Insert into note" + Close
 *
 * Citation rendering: each assistant turn ends with a "Sources" section.
 * For each source we look up the corresponding markdown file by
 * frontmatter `clipps_id`. If found, render `[[file-basename]]` so the
 * Obsidian link infrastructure handles previews. If not found, fall back
 * to a Markdown link to the original source URL — or, last resort, an
 * "Open in Clipps" link to the canonical app URL.
 */
export class BrainChatModal extends Modal {
  private readonly options: BrainChatOptions;
  private readonly conversation: ConversationTurn[] = [];
  // Re-used for every MarkdownRenderer.render call so when the modal
  // closes we tear down all the rendered children together.
  private readonly renderHost = new Component();
  private conversationPaneEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private sendButton: HTMLButtonElement | null = null;
  private statusEl: HTMLElement | null = null;
  private busy = false;

  constructor(app: App, options: BrainChatOptions) {
    super(app);
    this.options = options;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("clipps-brain-chat");
    contentEl.style.minWidth = "min(720px, 90vw)";

    this.renderHeader(contentEl);
    this.renderConversationPane(contentEl);
    this.renderInputRow(contentEl);

    this.renderHost.load();

    // Defer focus to the input so the user can start typing without
    // clicking — same pattern the scope picker uses.
    window.setTimeout(() => this.inputEl?.focus(), 0);
  }

  onClose(): void {
    this.renderHost.unload();
    this.contentEl.empty();
  }

  private renderHeader(parent: HTMLElement): void {
    const header = parent.createEl("div");
    header.style.marginBottom = "12px";
    header.style.paddingBottom = "8px";
    header.style.borderBottom = "1px solid var(--background-modifier-border)";

    const heading = header.createEl("h3", {
      text: this.options.brainName || "Brain chat",
    });
    heading.style.margin = "0 0 4px 0";

    if (this.options.brainDescription) {
      const desc = header.createEl("div");
      desc.style.fontSize = "0.85em";
      desc.style.opacity = "0.7";
      desc.setText(this.options.brainDescription);
    }

    const status = header.createEl("div");
    status.style.fontSize = "0.75em";
    status.style.opacity = "0.6";
    status.style.marginTop = "4px";
    status.setText("Ask anything grounded in this brain's clips.");
    this.statusEl = status;
  }

  private renderConversationPane(parent: HTMLElement): void {
    const pane = parent.createEl("div");
    // Fixed-height scroll region. An auto-grow modal looks great with
    // short conversations but feels disorienting when the modal jumps
    // half the viewport on a long answer — fixed height keeps the
    // input row anchored at the bottom regardless of length.
    pane.style.maxHeight = "min(520px, 60vh)";
    pane.style.minHeight = "200px";
    pane.style.overflowY = "auto";
    pane.style.padding = "4px 2px";
    pane.style.display = "flex";
    pane.style.flexDirection = "column";
    pane.style.gap = "12px";
    this.conversationPaneEl = pane;
    // Empty-state hint — replaced once the user sends the first message.
    const hint = pane.createEl("div");
    hint.style.opacity = "0.5";
    hint.style.fontSize = "0.85em";
    hint.style.padding = "16px 8px";
    hint.style.textAlign = "center";
    hint.setText("No messages yet. Ask a question to get started.");
  }

  private renderInputRow(parent: HTMLElement): void {
    const row = parent.createEl("div");
    row.style.marginTop = "12px";
    row.style.display = "flex";
    row.style.flexDirection = "column";
    row.style.gap = "8px";

    const textarea = row.createEl("textarea", {
      attr: {
        placeholder: "Ask my brain…",
        rows: "3",
      },
    });
    textarea.style.width = "100%";
    textarea.style.padding = "8px";
    textarea.style.boxSizing = "border-box";
    textarea.style.resize = "vertical";
    textarea.style.fontFamily = "inherit";
    textarea.style.fontSize = "0.95em";
    this.inputEl = textarea;

    textarea.addEventListener("keydown", (event) => {
      // Cmd/Ctrl+Enter sends — Enter alone keeps newlines because users
      // commonly want to paste multi-line context.
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void this.handleSend();
      }
    });

    const buttons = row.createEl("div");
    buttons.style.display = "flex";
    buttons.style.justifyContent = "space-between";
    buttons.style.alignItems = "center";
    buttons.style.gap = "8px";

    const left = buttons.createEl("div");
    left.style.fontSize = "0.75em";
    left.style.opacity = "0.6";
    left.setText("Cmd/Ctrl+Enter to send");

    const right = buttons.createEl("div");
    right.style.display = "flex";
    right.style.gap = "8px";

    const insertBtn = right.createEl("button", { text: "Insert into note" });
    insertBtn.addEventListener("click", () => {
      this.insertConversationIntoActiveNote();
    });

    const sendBtn = right.createEl("button", { text: "Send" });
    sendBtn.addClass("mod-cta");
    sendBtn.addEventListener("click", () => {
      void this.handleSend();
    });
    this.sendButton = sendBtn;
  }

  private async handleSend(): Promise<void> {
    if (this.busy) return;
    const textarea = this.inputEl;
    if (!textarea) return;
    const message = textarea.value.trim();
    if (!message) return;

    this.busy = true;
    if (this.sendButton) {
      this.sendButton.disabled = true;
      this.sendButton.setText("Thinking…");
    }
    this.statusEl?.setText("Querying brain…");

    // Push the user turn first so the optimistic render shows their
    // question while we wait for the model. We swap in the assistant
    // turn once the response arrives.
    const userTurn: ConversationTurn = { role: "user", content: message };
    this.conversation.push(userTurn);
    textarea.value = "";
    this.appendTurnToPane(userTurn);

    // Build the history payload — everything before the user turn we
    // just pushed (the server stitches the current `message` separately).
    const history: BrainChatHistoryEntry[] = this.conversation
      .slice(0, -1)
      .map((t) => ({ role: t.role, content: t.content }));

    let response: BrainChatResponse;
    try {
      response = await brainQuery(
        this.options.settings.apiBaseUrl,
        this.options.settings.apiKey,
        {
          message,
          brainId: this.options.brainId,
          history,
        },
      );
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : String(err);
      this.statusEl?.setText(`Brain query failed: ${errMessage}`);
      // Surface the failure as an assistant turn so the user can see what
      // went wrong without losing their question. Doesn't get folded into
      // history — a re-send wouldn't want this turn as context.
      const failureTurn: ConversationTurn = {
        role: "assistant",
        content: `_Error: ${errMessage}_`,
      };
      // Don't push to `conversation` — keeping history clean for the next
      // attempt. Just render to the pane so the failure is visible.
      this.appendTurnToPane(failureTurn);
      this.busy = false;
      if (this.sendButton) {
        this.sendButton.disabled = false;
        this.sendButton.setText("Send");
      }
      return;
    }

    const assistantTurn: ConversationTurn = {
      role: "assistant",
      content: response.response,
      sources: response.sources,
    };
    this.conversation.push(assistantTurn);
    this.appendTurnToPane(assistantTurn);

    if (this.options.settings.brainChatInsertOnConfirm) {
      this.insertTurnIntoActiveNote(message, assistantTurn, /*close*/ false);
    }

    const providerLabel = [response.provider, response.model]
      .filter(Boolean)
      .join(" · ");
    this.statusEl?.setText(
      providerLabel ? `Answered via ${providerLabel}.` : "Answer received.",
    );
    this.busy = false;
    if (this.sendButton) {
      this.sendButton.disabled = false;
      this.sendButton.setText("Send");
    }
  }

  private appendTurnToPane(turn: ConversationTurn): void {
    const pane = this.conversationPaneEl;
    if (!pane) return;

    // Empty-state hint clears on first turn.
    if (this.conversation.length <= 1 && turn.role === "user") {
      pane.empty();
    } else if (pane.children.length === 1) {
      const first = pane.children[0] as HTMLElement | null;
      if (first?.style?.textAlign === "center") pane.empty();
    }

    const bubble = pane.createEl("div");
    bubble.style.padding = "10px 12px";
    bubble.style.borderRadius = "8px";
    bubble.style.maxWidth = "95%";
    if (turn.role === "user") {
      bubble.style.alignSelf = "flex-end";
      bubble.style.background = "var(--background-modifier-form-field)";
      bubble.style.border = "1px solid var(--background-modifier-border)";
    } else {
      bubble.style.alignSelf = "flex-start";
      bubble.style.background = "var(--background-secondary)";
      bubble.style.border = "1px solid var(--background-modifier-border)";
    }

    if (turn.role === "user") {
      // User questions render as plain text — no markdown surprise.
      const p = bubble.createEl("div");
      p.style.whiteSpace = "pre-wrap";
      p.setText(turn.content);
    } else {
      const body = bubble.createEl("div");
      body.style.lineHeight = "1.45";
      void MarkdownRenderer.render(
        this.app,
        turn.content,
        body,
        this.activeNotePath(),
        this.renderHost,
      );

      if (turn.sources && turn.sources.length) {
        const sourcesEl = bubble.createEl("div");
        sourcesEl.style.marginTop = "8px";
        sourcesEl.style.paddingTop = "8px";
        sourcesEl.style.borderTop = "1px solid var(--background-modifier-border)";
        sourcesEl.style.fontSize = "0.85em";
        const sourcesMd = this.formatSourcesMarkdown(turn.sources);
        void MarkdownRenderer.render(
          this.app,
          sourcesMd,
          sourcesEl,
          this.activeNotePath(),
          this.renderHost,
        );
      }
    }

    // Scroll to bottom so the latest turn is in view.
    pane.scrollTop = pane.scrollHeight;
  }

  /**
   * Build the "Sources" markdown block for an assistant turn. The output
   * format is identical to what the "Insert into note" button writes —
   * keeps the in-modal preview and the inserted note byte-for-byte the
   * same.
   */
  private formatSourcesMarkdown(sources: BrainChatSource[]): string {
    if (!sources.length) return "";
    const lines: string[] = ["**Sources:**"];
    for (const source of sources) {
      lines.push(`- ${this.formatSourceLink(source)}`);
    }
    return lines.join("\n");
  }

  /**
   * Resolve a single citation to its rendered link. Three cases:
   *  1. The source is in the vault (frontmatter `clipps_id` match) —
   *     render as a wikilink so previews + graph view work.
   *  2. The source has a public sourceUrl — render a markdown link to
   *     the origin so the user can hop straight to TikTok / YouTube /
   *     etc.
   *  3. Fallback — link to the canonical Clipps app URL so the user can
   *     at least open the clip in Clipps.
   */
  private formatSourceLink(source: BrainChatSource): string {
    const file = this.findSyncedFile(source.videoId);
    const escapedTitle = source.title.replace(/[\[\]]/g, "");
    if (file) {
      const base = file.basename;
      // Show the title alongside the wikilink alias so the displayed
      // text is a friendly title, not the slug-id filename. Obsidian
      // resolves both halves of `[[file|alias]]` correctly.
      return `[[${base}|${escapedTitle}]]`;
    }
    if (source.sourceUrl) {
      return `[${escapedTitle}](${source.sourceUrl})`;
    }
    // Last-resort link back to the Clipps web app for this video so the
    // citation isn't dead.
    return `[${escapedTitle}](https://app.clippsapp.com/v/${source.videoId}) — _not yet in vault, run sync to import_`;
  }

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

  private activeNotePath(): string {
    const file = this.app.workspace.getActiveFile();
    return file?.path ?? "";
  }

  /**
   * Build the markdown blob for an entire Q&A pair. Sources lazily
   * deduped by videoId so a follow-up that re-cites the same video
   * doesn't bloat the inserted block.
   */
  private formatTurnMarkdown(question: string, answer: ConversationTurn): string {
    const lines: string[] = [];
    lines.push(`### ${question}`);
    lines.push("");
    lines.push(answer.content.trim());
    if (answer.sources && answer.sources.length) {
      lines.push("");
      lines.push(this.formatSourcesMarkdown(answer.sources));
    }
    return lines.join("\n");
  }

  /**
   * Insert a single Q&A pair (used by the auto-insert toggle). Doesn't
   * close the modal — the user is still mid-conversation.
   */
  private insertTurnIntoActiveNote(
    question: string,
    answer: ConversationTurn,
    close: boolean,
  ): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      new Notice("Clipps: open a markdown note before inserting.");
      return;
    }
    const block = `\n${this.formatTurnMarkdown(question, answer)}\n`;
    view.editor.replaceSelection(block);
    if (close) this.close();
  }

  /**
   * Insert the entire conversation into the active note's cursor
   * position. Wrapped in a "## Brain chat — <brain name>" heading so the
   * inserted block is easy to scan and re-find later.
   */
  private insertConversationIntoActiveNote(): void {
    if (!this.conversation.length) {
      new Notice("Clipps: nothing to insert yet.");
      return;
    }
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      new Notice("Clipps: open a markdown note before inserting.");
      return;
    }

    const lines: string[] = [];
    lines.push(`## Brain chat — ${this.options.brainName || "Clipps"}`);
    if (this.options.brainDescription) {
      lines.push("");
      lines.push(`> ${this.options.brainDescription}`);
    }
    // Walk the conversation in pairs. The conversation alternates
    // user/assistant; if there's a trailing user turn (i.e. they sent
    // a message but the model errored), it gets emitted as a heading
    // with no body so the user can see what they asked.
    for (let i = 0; i < this.conversation.length; i += 1) {
      const turn = this.conversation[i];
      if (turn.role === "user") {
        const next = this.conversation[i + 1];
        const answer = next && next.role === "assistant" ? next : null;
        lines.push("");
        if (answer) {
          lines.push(this.formatTurnMarkdown(turn.content, answer));
          i += 1; // consumed the assistant turn
        } else {
          lines.push(`### ${turn.content}`);
          lines.push("");
          lines.push("_(no answer recorded)_");
        }
      } else if (i === 0) {
        // Defensive — shouldn't happen, but if a stray assistant turn
        // is at the front (e.g. a future "system greeting") render it
        // standalone.
        lines.push("");
        lines.push(turn.content);
      }
    }
    lines.push("");

    view.editor.replaceSelection(lines.join("\n"));
    this.close();
    new Notice("Clipps: inserted brain chat into note.");
  }
}
