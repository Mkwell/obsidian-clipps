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
 * Renders the built-in `clothing` module and its `sneakers` user-module
 * cousin. The built-in `clothing` schema (BUILTIN_MODULE_DEFINITIONS) ships:
 *   itemName (required), brand, category, color, price, era, fabric,
 *   pattern, fit, styleTags, authenticitySignals.
 * The user-built `sneakers` module isn't in the shared types — we look up
 * the same conventional keys (model, colorway, retail, releaseYear,
 * condition) and silently drop anything we can't find.
 */
export function renderSneakers(data: ModuleSlugData, slug: string): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const heading = slug === "sneakers" ? "Sneakers" : "Clothing";
  const mocLink = `[[${heading}|${heading.replace(/s$/, "")}]]`;
  const blocks: string[] = [];
  for (const entry of entries) {
    const itemName = str(entry, "itemName", "model", "title");
    const blockHeading = itemName
      ? `## ${mocLink}: ${itemName}`
      : `## ${mocLink}`;
    const lines: string[] = [blockHeading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const brand = str(entry, "brand");
    const colorway = str(entry, "colorway", "color");
    const releaseYear = str(entry, "releaseYear", "era", "year");
    const retail = num(entry, "retailPrice", "price");
    const condition = str(entry, "condition", "fit");
    const category = str(entry, "category");
    const fabric = str(entry, "fabric");
    const pattern = str(entry, "pattern");
    const styleTags = list(entry, "styleTags");
    const authSignals = list(entry, "authenticitySignals");

    const meta: string[] = [];
    if (brand) meta.push(`**Brand:** ${mdEscape(brand)}`);
    if (colorway) meta.push(`**Color:** ${mdEscape(colorway)}`);
    if (releaseYear) meta.push(`**Year:** ${mdEscape(releaseYear)}`);
    if (retail != null) meta.push(`**Retail:** $${retail}`);
    if (condition) meta.push(`**Condition:** ${mdEscape(condition)}`);
    if (category) meta.push(`**Category:** ${mdEscape(category)}`);
    if (fabric) meta.push(`**Fabric:** ${mdEscape(fabric)}`);
    if (pattern) meta.push(`**Pattern:** ${mdEscape(pattern)}`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    if (styleTags.length) {
      lines.push(`**Style:** ${mdEscape(styleTags.join(", "))}`);
      lines.push("");
    }
    if (authSignals.length) {
      lines.push(`**Authenticity signals:** ${mdEscape(authSignals.join(", "))}`);
      lines.push("");
    }

    const links = renderEnrichmentLinks(entry, { actionLabel: "Retailers" });
    if (links) {
      lines.push(links);
      lines.push("");
    }

    // Where-to-buy links — the link pool lives on the video, not the entry,
    // so just surface a Google Lens URL if present.
    const lensUrl = str(entry, "lensUrl", "googleLensUrl");
    if (lensUrl) {
      lines.push(`[Reverse-image search](${lensUrl})`);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}
