// Tiny helpers shared by the per-module renderers. Pure functions — no
// Obsidian APIs, no Node imports — so they're mobile-safe.

import type { ModuleEntry, ModuleSlugData } from "../types";

/**
 * Module data on a video can be a single object or an array of objects (e.g.
 * a video that references multiple movies). Normalize to an array of entries
 * for uniform iteration.
 */
export function asEntries(data: ModuleSlugData): ModuleEntry[] {
  if (data == null) return [];
  if (Array.isArray(data)) {
    return data.filter((entry): entry is ModuleEntry => isObject(entry));
  }
  return isObject(data) ? [data] : [];
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pull a string-ish field off an entry. Returns "" if absent. */
export function str(entry: ModuleEntry, ...keys: string[]): string {
  for (const key of keys) {
    const v = entry[key];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return "";
}

/** Pull a numeric field. Returns null when absent or unparseable. */
export function num(entry: ModuleEntry, ...keys: string[]): number | null {
  for (const key of keys) {
    const v = entry[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim()) {
      const parsed = Number(v);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

/** Pull a string-array field — handles `tags`-typed module fields. */
export function list(entry: ModuleEntry, ...keys: string[]): string[] {
  for (const key of keys) {
    const v = entry[key];
    if (Array.isArray(v)) {
      const out: string[] = [];
      for (const item of v) {
        if (typeof item === "string" && item.trim()) out.push(item.trim());
        else if (typeof item === "number") out.push(String(item));
        else if (isObject(item)) {
          const name =
            (typeof item.name === "string" && item.name) ||
            (typeof item.label === "string" && item.label) ||
            (typeof item.title === "string" && item.title);
          if (name) out.push(name);
        }
      }
      if (out.length) return out;
    }
  }
  return [];
}

/**
 * Markdown-escape just enough that titles/labels with `[`, `]`, `|` don't
 * accidentally close a link or table cell. We deliberately don't escape `*`
 * or `_` — those are common in titles ("Marvel's Spider-Man") and Obsidian's
 * preview tolerates them inline.
 */
export function mdEscape(input: string): string {
  return input.replace(/([\\`[\]|])/g, "\\$1");
}

/** Render a key/value table row, escaping the value. Skips empty values. */
export function row(label: string, value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return `| ${label} | ${mdEscape(trimmed)} |`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `| ${label} | ${value} |`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    const joined = value
      .map((v) => (typeof v === "string" ? v : String(v)))
      .map((v) => v.trim())
      .filter(Boolean)
      .join(", ");
    if (!joined) return null;
    return `| ${label} | ${mdEscape(joined)} |`;
  }
  return null;
}

/** Format minutes as "1h 23m" / "45m". */
export function fmtMinutes(min: number | null): string {
  if (min == null || min <= 0) return "";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Drop trailing whitespace and elide consecutive blank lines (>1) to one. */
export function tidyBlock(input: string): string {
  return input
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Build a section: heading + body, or empty string if body is blank. */
export function section(heading: string, body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  return `## ${heading}\n\n${trimmed}`;
}

/** Build a "## Module: <slug>" subsection with a body. */
export function moduleHeading(slug: string, label?: string): string {
  if (label) return `## ${label}`;
  // Slugs come in as kebab-case or single words; humanize them.
  const human = slug
    .split(/[-_\s]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return `## ${human}`;
}

/** Convenience: link if URL present, else plain label. */
export function link(label: string, url?: string | null): string {
  if (!label) return "";
  if (!url) return mdEscape(label);
  return `[${mdEscape(label)}](${url})`;
}

interface EnrichmentLink {
  source?: string;
  name?: string;
  url?: string;
  type?: string;
}

function readEnrichment(entry: ModuleEntry): Record<string, unknown> | null {
  const e = entry?.enrichment;
  return isObject(e) ? e : null;
}

function pickCoverUrl(enrichment: Record<string, unknown>): string {
  const direct =
    typeof enrichment.posterUrl === "string" && enrichment.posterUrl.trim()
      ? enrichment.posterUrl.trim()
      : typeof enrichment.imageUrl === "string" && enrichment.imageUrl.trim()
        ? enrichment.imageUrl.trim()
        : "";
  if (direct) return direct;
  const hardcover = isObject(enrichment.hardcover) ? enrichment.hardcover : null;
  if (
    hardcover &&
    typeof hardcover.coverImageUrl === "string" &&
    hardcover.coverImageUrl.trim()
  ) {
    return hardcover.coverImageUrl.trim();
  }
  const book = isObject(enrichment.book) ? enrichment.book : null;
  if (
    book &&
    typeof book.coverImageUrl === "string" &&
    book.coverImageUrl.trim()
  ) {
    return book.coverImageUrl.trim();
  }
  return "";
}

/**
 * Returns a markdown image line for the entry, or empty string. Tries
 * posterUrl → imageUrl → hardcover.coverImageUrl → book.coverImageUrl.
 * Renders at ~180px wide so Obsidian's preview keeps it inline.
 */
export function renderEnrichmentCover(entry: ModuleEntry): string {
  const enrichment = readEnrichment(entry);
  if (!enrichment) return "";
  const url = pickCoverUrl(enrichment);
  if (!url) return "";
  return `![cover|180](${url})`;
}

function normalizeLinks(value: unknown): EnrichmentLink[] {
  if (!Array.isArray(value)) return [];
  const out: EnrichmentLink[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!url) continue;
    const source =
      (typeof item.source === "string" && item.source.trim()) ||
      (typeof item.name === "string" && item.name.trim()) ||
      "";
    if (!source) continue;
    const type = typeof item.type === "string" ? item.type.trim() : "";
    out.push({ source, url, type });
  }
  return out;
}

function dedupeLinks(links: EnrichmentLink[]): EnrichmentLink[] {
  const seen = new Set<string>();
  const out: EnrichmentLink[] = [];
  for (const link of links) {
    const key = `${(link.source || "").toLowerCase()}|${link.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

function formatLinkLabel(link: EnrichmentLink, includeType: boolean): string {
  const label = link.source || link.name || "";
  if (!label) return "";
  const md = `[${mdEscape(label)}](${link.url})`;
  if (includeType && link.type && link.type !== "reference") {
    return `${md} (${mdEscape(link.type)})`;
  }
  return md;
}

export interface EnrichmentLinkOptions {
  /** Heading label for buy/stream/rent links. Default "Buy/Stream". */
  actionLabel?: string;
  /** Heading label for reference links. Default "References". */
  referenceLabel?: string;
  /** When true, append "(stream)" / "(rent)" / "(buy)" to each action link. */
  showActionType?: boolean;
}

/**
 * Returns a markdown links section (Buy/Stream + Reference) for the entry,
 * or empty string. Skips a section when no links of that type exist.
 */
export function renderEnrichmentLinks(
  entry: ModuleEntry,
  options: EnrichmentLinkOptions = {}
): string {
  const enrichment = readEnrichment(entry);
  if (!enrichment) return "";

  const streaming = normalizeLinks(enrichment.streamingLinks);
  const watchProviders = normalizeLinks(enrichment.watchProviders);
  const actionLinks = dedupeLinks(
    streaming.length > 0 ? streaming : watchProviders
  );
  const referenceLinks = dedupeLinks(normalizeLinks(enrichment.referenceLinks));

  const lines: string[] = [];
  if (actionLinks.length) {
    const label = options.actionLabel ?? "Buy/Stream";
    const formatted = actionLinks
      .map((l) => formatLinkLabel(l, !!options.showActionType))
      .filter(Boolean)
      .join(" · ");
    if (formatted) lines.push(`**${label}:** ${formatted}`);
  }
  if (referenceLinks.length) {
    const label = options.referenceLabel ?? "References";
    const formatted = referenceLinks
      .map((l) => formatLinkLabel(l, false))
      .filter(Boolean)
      .join(" · ");
    if (formatted) lines.push(`**${label}:** ${formatted}`);
  }
  return lines.join("\n");
}
