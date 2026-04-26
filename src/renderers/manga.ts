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
 * `manga` (also `manhwa`, `manhua` — same shape, different label).
 * Fields per BUILTIN_MODULE_DEFINITIONS:
 *   title (required), year, creator (Mangaka/Author).
 * AniList/MAL enrichment may add chapterCount, status, genres on the entry.
 */
export function renderManga(data: ModuleSlugData, slug: string): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const label = labelForSlug(slug);
  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## [[Manga|${label}]]: ${title}` : `## [[Manga|${label}]]`;
    const lines: string[] = [heading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const year = str(entry, "year");
    const creator = str(entry, "creator", "author", "mangaka");
    const volumes = num(entry, "volumes", "volumeCount");
    const chapters = num(entry, "chapters", "chapterCount");
    const status = str(entry, "status");
    const genres = list(entry, "genres");

    const meta: string[] = [];
    if (year) meta.push(`**Year:** ${mdEscape(year)}`);
    if (creator) meta.push(`**Author:** ${mdEscape(creator)}`);
    if (volumes != null) meta.push(`**Volumes:** ${volumes}`);
    if (chapters != null) meta.push(`**Chapters:** ${chapters}`);
    if (status) meta.push(`**Status:** ${mdEscape(status)}`);
    if (genres.length) meta.push(`**Genres:** ${mdEscape(genres.join(", "))}`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    const links = renderEnrichmentLinks(entry, { actionLabel: "Read" });
    if (links) {
      lines.push(links);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}

function labelForSlug(slug: string): string {
  switch (slug) {
    case "manhwa":
      return "Manhwa";
    case "manhua":
      return "Manhua";
    case "manga":
    default:
      return "Manga";
  }
}
