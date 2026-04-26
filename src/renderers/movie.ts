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
 * `movie` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   title (required), year, creator (Director).
 * Some videos also carry a `cast` array on the entry; we render top 5 if so.
 * Rating/runtime usually live on the matching ContentRef, not the module
 * entry, so they're rendered in the references row not here.
 */
export function renderMovie(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## [[Movies|Movie]]: ${title}` : "## [[Movies|Movie]]";
    const lines: string[] = [heading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const year = str(entry, "year", "releaseYear");
    const director = str(entry, "creator", "director");
    const runtime = num(entry, "runtime", "runtimeMinutes");
    const rating = num(entry, "rating");
    const cast = list(entry, "cast", "actors");
    const genres = list(entry, "genres");

    const meta: string[] = [];
    if (year) meta.push(`**Year:** ${mdEscape(year)}`);
    if (director) meta.push(`**Director:** ${mdEscape(director)}`);
    if (runtime != null) meta.push(`**Runtime:** ${runtime}m`);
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
