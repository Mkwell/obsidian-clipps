import type { ModuleSlugData } from "../types";
import { asEntries, list, mdEscape, str, tidyBlock } from "./util";

/**
 * `ai` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   toolName (required), category, url, description.
 * Some videos additionally tag pricing/capabilities; render those when
 * present even though they're not in the built-in schema.
 */
export function renderAi(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const toolName = str(entry, "toolName", "title", "name");
    const heading = toolName ? `## AI Tool: ${toolName}` : "## AI Tool";
    const lines: string[] = [heading, ""];

    const category = str(entry, "category");
    const url = str(entry, "url", "homepage");
    const pricing = str(entry, "pricing", "pricingTier", "tier");
    const capabilities = list(entry, "capabilities", "keyCapabilities");

    const meta: string[] = [];
    if (category) meta.push(`**Category:** ${mdEscape(category)}`);
    if (pricing) meta.push(`**Pricing:** ${mdEscape(pricing)}`);
    if (url) meta.push(`[Demo](${url})`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    const description = str(entry, "description");
    if (description) {
      lines.push(description);
      lines.push("");
    }

    if (capabilities.length) {
      lines.push("**Key capabilities:**");
      for (const c of capabilities) lines.push(`- ${c}`);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}
