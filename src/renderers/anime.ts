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
 * `anime` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   title (required), year, creator (Studio).
 * AniList enrichment can attach `episodeCount`, `genres`, and an `anilistRating`
 * indirectly via the matching ContentRef. We render whatever the entry carries.
 */
export function renderAnime(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## [[Anime|Anime]]: ${title}` : "## [[Anime|Anime]]";
    const lines: string[] = [heading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const year = str(entry, "year");
    const studio = str(entry, "creator", "studio");
    const episodes = num(entry, "episodes", "episodeCount");
    const rating = num(entry, "rating", "anilistRating");
    const genres = list(entry, "genres");
    const status = str(entry, "status");

    const meta: string[] = [];
    if (year) meta.push(`**Year:** ${mdEscape(year)}`);
    if (studio) meta.push(`**Studio:** ${mdEscape(studio)}`);
    if (episodes != null) meta.push(`**Episodes:** ${episodes}`);
    if (rating != null) meta.push(`**AniList rating:** ${rating}`);
    if (status) meta.push(`**Status:** ${mdEscape(status)}`);
    if (genres.length) meta.push(`**Genres:** ${mdEscape(genres.join(", "))}`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    const links = renderEnrichmentLinks(entry, {
      actionLabel: "Where to Watch",
      showActionType: true,
    });
    if (links) {
      lines.push(links);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}
