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
 * `tv` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   title (required), year, creator.
 * Episode/season counts and per-episode runtime aren't built-in module
 * fields, but TMDB-enriched ContentRef data sometimes propagates them onto
 * the entry. We render whatever's present.
 */
export function renderTv(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## [[TV Shows|TV Show]]: ${title}` : "## [[TV Shows|TV Show]]";
    const lines: string[] = [heading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const year = str(entry, "year", "yearStart");
    const yearEnd = str(entry, "yearEnd");
    const creator = str(entry, "creator", "showrunner");
    const episodes = num(entry, "episodes", "episodeCount", "totalEpisodes");
    const runtime = num(entry, "runtime", "runtimeMinutes", "episodeRuntime");
    const rating = num(entry, "rating");
    const cast = list(entry, "cast", "actors");
    const genres = list(entry, "genres");

    const meta: string[] = [];
    if (year) {
      meta.push(`**Year:** ${mdEscape(yearEnd ? `${year}–${yearEnd}` : year)}`);
    }
    if (creator) meta.push(`**Creator:** ${mdEscape(creator)}`);
    if (episodes != null) meta.push(`**Episodes:** ${episodes}`);
    if (runtime != null) meta.push(`**Runtime:** ${runtime}m / ep`);
    if (rating != null) meta.push(`**Rating:** ${rating}`);
    if (genres.length) meta.push(`**Genres:** ${mdEscape(genres.join(", "))}`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    if (cast.length) {
      lines.push(`**Cast:** ${mdEscape(cast.slice(0, 5).join(", "))}`);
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
