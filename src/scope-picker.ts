import { Modal, type App } from "obsidian";

// A row the picker can display. Brains/lists usually have a description and a
// videoIds-derived count; content types only have a slug + count. We treat all
// fields as optional so callers can mix shapes — the renderer only emits
// metadata it has.
export interface PickerItem {
  id: string;
  name: string;
  description?: string;
  count?: number;
}

interface ScopePickerOptions {
  title: string;
  items: PickerItem[];
  // Placeholder shown in the search input. Caller-supplied so it can be
  // tailored ("Filter brains…" vs "Filter lists…").
  placeholder?: string;
  // Empty-state message — rendered when the user has no items of this kind
  // ("You don't have any brains yet…"). Caller-supplied so phrasing matches
  // the scope.
  emptyMessage?: string;
  onPick: (item: PickerItem) => void;
}

/**
 * Lightweight scope-picker modal. Not the same code path as Obsidian's
 * built-in command palette / SuggestModal — those classes are designed for
 * a single column of "match → execute" entries and don't easily render the
 * "name + small description + count" rows we want. So we extend Obsidian's
 * generic Modal and roll a small input + scrollable list inside.
 *
 * Behaviours:
 *  - Search input filters by name + description, case-insensitive.
 *  - Enter selects the first visible row.
 *  - Up/Down arrows move the highlighted row, Enter picks it.
 *  - Click on any row picks it.
 *  - Esc closes (Modal default).
 */
export class ScopePickerModal extends Modal {
  private readonly options: ScopePickerOptions;
  private filter = "";
  private highlightIndex = 0;
  private listEl: HTMLElement | null = null;

  constructor(app: App, options: ScopePickerOptions) {
    super(app);
    this.options = options;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("clipps-scope-picker");

    contentEl.createEl("h3", { text: this.options.title });

    if (!this.options.items.length) {
      const empty = contentEl.createEl("p");
      empty.style.opacity = "0.7";
      empty.setText(
        this.options.emptyMessage || "Nothing to pick yet.",
      );
      return;
    }

    const input = contentEl.createEl("input", {
      attr: {
        type: "search",
        placeholder: this.options.placeholder || "Filter…",
        spellcheck: "false",
      },
    });
    input.style.width = "100%";
    input.style.marginBottom = "8px";
    input.style.padding = "6px 8px";
    input.style.boxSizing = "border-box";

    const list = contentEl.createEl("div");
    list.style.maxHeight = "360px";
    list.style.overflowY = "auto";
    list.style.borderTop = "1px solid var(--background-modifier-border)";
    this.listEl = list;

    input.addEventListener("input", () => {
      this.filter = input.value.toLowerCase();
      this.highlightIndex = 0;
      this.renderList();
    });

    input.addEventListener("keydown", (event) => {
      const visible = this.visibleItems();
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (visible.length === 0) return;
        this.highlightIndex = Math.min(this.highlightIndex + 1, visible.length - 1);
        this.renderList();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (visible.length === 0) return;
        this.highlightIndex = Math.max(this.highlightIndex - 1, 0);
        this.renderList();
      } else if (event.key === "Enter") {
        event.preventDefault();
        const target = visible[this.highlightIndex];
        if (target) this.pick(target);
      }
    });

    this.renderList();
    // Defer focus to ensure Obsidian's modal has finished mounting before
    // we steal focus — otherwise the focus is overwritten on the next tick.
    window.setTimeout(() => input.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private visibleItems(): PickerItem[] {
    const filter = this.filter.trim();
    if (!filter) return this.options.items;
    return this.options.items.filter((item) => {
      const haystack = `${item.name} ${item.description || ""}`.toLowerCase();
      return haystack.includes(filter);
    });
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();

    const visible = this.visibleItems();
    if (visible.length === 0) {
      const empty = list.createEl("p");
      empty.style.padding = "12px";
      empty.style.opacity = "0.6";
      empty.setText("No matches.");
      return;
    }

    visible.forEach((item, index) => {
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

      const name = top.createEl("span", { text: item.name || "(unnamed)" });
      name.style.fontWeight = "500";

      if (typeof item.count === "number") {
        const count = top.createEl("span");
        count.style.fontSize = "0.85em";
        count.style.opacity = "0.65";
        count.setText(`${item.count} item${item.count === 1 ? "" : "s"}`);
      }

      if (item.description) {
        const desc = row.createEl("div");
        desc.style.fontSize = "0.85em";
        desc.style.opacity = "0.7";
        desc.style.overflow = "hidden";
        desc.style.textOverflow = "ellipsis";
        desc.style.whiteSpace = "nowrap";
        desc.setText(item.description);
      }

      row.addEventListener("mouseenter", () => {
        this.highlightIndex = index;
        this.renderList();
      });
      row.addEventListener("click", () => {
        this.pick(item);
      });
    });
  }

  private pick(item: PickerItem): void {
    this.close();
    // Defer the callback so the modal close animation runs first; otherwise
    // a long sync blocks the close transition and feels janky.
    window.setTimeout(() => this.options.onPick(item), 0);
  }
}
