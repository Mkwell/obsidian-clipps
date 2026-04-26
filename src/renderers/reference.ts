import type { ModuleSlugData } from "../types";
import { asEntries, mdEscape, str, tidyBlock } from "./util";

/**
 * `reference` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   name (required), url, type (tool/repo/website/course/resource), description.
 * For paper-style entries (kind: 'paper'/'article'/'post') a `publicationDate`
 * field sometimes shows up too; we render it as Year.
 */
export function renderReference(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const lines: string[] = ["## References", ""];
  for (const entry of entries) {
    const name = str(entry, "name", "title");
    const url = str(entry, "url");
    const type = str(entry, "type", "kind");
    const date = str(entry, "publicationDate", "publishedDate", "year");
    const desc = str(entry, "description");

    const label = name || type || "Reference";
    const head = url ? `[${mdEscape(label)}](${url})` : mdEscape(label);
    const meta: string[] = [];
    if (type) meta.push(`_${mdEscape(type)}_`);
    if (date) meta.push(mdEscape(date));
    const metaSuffix = meta.length ? ` — ${meta.join(" · ")}` : "";
    lines.push(`- ${head}${metaSuffix}${desc ? ` — ${mdEscape(desc)}` : ""}`);
  }

  return tidyBlock(lines.join("\n"));
}
