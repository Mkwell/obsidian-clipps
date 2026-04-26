import type { ModuleSlugData } from "../types";
import {
  asEntries,
  isObject,
  mdEscape,
  moduleHeading,
  tidyBlock,
} from "./util";

/**
 * Generic fallback for any module slug we don't have a dedicated renderer
 * for. User-built modules (sneaker bot, music-prod variants, custom Pinterest
 * trackers, etc.) all flow through here — their schemas are stored only in
 * the user's `users/{uid}/modules/{id}` doc, which the plugin doesn't fetch,
 * so the best we can do is dump the entry as a key/value table.
 */
export function renderUnknown(data: ModuleSlugData, slug: string): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const titleKey =
      pickKey(entry, ["title", "name", "label", "itemName"]) || "";
    const titleVal = titleKey ? entry[titleKey] : undefined;
    const titleStr =
      typeof titleVal === "string" && titleVal.trim()
        ? `: ${titleVal.trim()}`
        : entries.length > 1
          ? ` ${i + 1}`
          : "";

    const lines: string[] = [`${moduleHeading(slug)}${titleStr}`, ""];
    const tableRows: string[] = [];
    for (const [key, value] of Object.entries(entry)) {
      const formatted = formatValue(value);
      if (formatted == null) continue;
      tableRows.push(`| ${mdEscape(key)} | ${formatted} |`);
    }
    if (tableRows.length) {
      lines.push("| Field | Value |");
      lines.push("| --- | --- |");
      lines.push(...tableRows);
      lines.push("");
    }
    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}

function pickKey(
  entry: Record<string, unknown>,
  candidates: string[],
): string | null {
  for (const k of candidates) {
    const v = entry[k];
    if (typeof v === "string" && v.trim()) return k;
  }
  return null;
}

/**
 * Render a single value for the table. Returns null when the value is empty
 * (so the caller can skip the row entirely).
 */
function formatValue(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return mdEscape(trimmed);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === "boolean") {
    return value ? "yes" : "no";
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    const parts = value
      .map((v) => {
        if (typeof v === "string") return v.trim();
        if (typeof v === "number") return String(v);
        if (isObject(v)) {
          const name =
            (typeof v.name === "string" && v.name) ||
            (typeof v.label === "string" && v.label) ||
            (typeof v.title === "string" && v.title);
          return name ? String(name) : "";
        }
        return "";
      })
      .filter(Boolean);
    if (!parts.length) return null;
    return mdEscape(parts.join(", "));
  }
  if (isObject(value)) {
    // Don't recurse — just summarize as key list so the table stays readable.
    const keys = Object.keys(value);
    if (!keys.length) return null;
    return mdEscape(`{${keys.join(", ")}}`);
  }
  return null;
}
