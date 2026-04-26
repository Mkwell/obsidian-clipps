import type { ModuleSlugData } from "../types";
import {
  asEntries,
  fmtMinutes,
  mdEscape,
  num,
  renderEnrichmentCover,
  renderEnrichmentLinks,
  str,
  tidyBlock,
} from "./util";

/**
 * `music` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   songTitle (required), artist, album, genre.
 * MusicBrainz enrichment can attach a runtime (in ms) on the matching
 * ContentRef, but we don't reach across to that here — only render what's on
 * the module entry itself.
 */
export function renderMusic(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "songTitle", "title");
    const heading = title ? `## [[Music|Music]]: ${title}` : "## [[Music|Music]]";
    const lines: string[] = [heading, ""];

    const cover = renderEnrichmentCover(entry);
    if (cover) {
      lines.push(cover);
      lines.push("");
    }

    const artist = str(entry, "artist");
    const album = str(entry, "album");
    const year = str(entry, "year", "releaseYear");
    const genre = str(entry, "genre");
    const durationMs = num(entry, "durationMs");
    const durationMin = num(entry, "duration", "durationMinutes");

    const meta: string[] = [];
    if (artist) meta.push(`**Artist:** ${mdEscape(artist)}`);
    if (album) meta.push(`**Album:** ${mdEscape(album)}`);
    if (year) meta.push(`**Year:** ${mdEscape(year)}`);
    if (genre) meta.push(`**Genre:** ${mdEscape(genre)}`);
    const runtime =
      durationMin != null
        ? fmtMinutes(durationMin)
        : durationMs != null
          ? fmtMinutes(Math.round(durationMs / 60000))
          : "";
    if (runtime) meta.push(`**Runtime:** ${runtime}`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    const links = renderEnrichmentLinks(entry, { actionLabel: "Listen" });
    if (links) {
      lines.push(links);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}
