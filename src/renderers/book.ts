import type { ModuleSlugData } from "../types";
import {
  asEntries,
  list,
  mdEscape,
  num,
  renderEnrichmentCover,
  renderEnrichmentLinks,
  str,
  tidyBlock,
} from "./util";

/**
 * `book` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   title (required), year, creator (Author).
 * Google Books / Hardcover enrichment can add pageCount, publisher,
 * categories, hardcoverRating; we render any of those when present on the
 * entry. The full per-book ContentRef enrichment lives elsewhere on the doc.
 */
export function renderBook(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## [[Books|Book]]: ${title}` : "## [[Books|Book]]";
    const lines: string[] = [heading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const year = str(entry, "year", "publishedDate");
    const author = str(entry, "creator", "author");
    const pages = num(entry, "pageCount", "pages");
    const publisher = str(entry, "publisher");
    const rating = num(entry, "rating", "hardcoverRating", "goodreadsRating");
    const categories = list(entry, "categories", "genres");

    const meta: string[] = [];
    if (year) meta.push(`**Year:** ${mdEscape(year)}`);
    if (author) meta.push(`**Author:** ${mdEscape(author)}`);
    if (pages != null) meta.push(`**Pages:** ${pages}`);
    if (publisher) meta.push(`**Publisher:** ${mdEscape(publisher)}`);
    if (rating != null) meta.push(`**Rating:** ${rating}`);
    if (categories.length) {
      meta.push(`**Categories:** ${mdEscape(categories.join(", "))}`);
    }
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    const links = renderEnrichmentLinks(entry, { actionLabel: "Buy/Read" });
    if (links) {
      lines.push(links);
      lines.push("");
    }

    const summary = str(entry, "description", "summary");
    if (summary) {
      lines.push(summary);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}
