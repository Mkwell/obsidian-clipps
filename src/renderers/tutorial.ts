import type { ModuleSlugData } from "../types";
import {
  asEntries,
  fmtMinutes,
  isObject,
  list,
  mdEscape,
  num,
  str,
  tidyBlock,
} from "./util";

/**
 * `tutorial` module — fields per BUILTIN_MODULE_DEFINITIONS:
 *   title (required), goal, technologies, prereqs, steps, commands,
 *   gotchas, estimatedMinutes, difficulty.
 * Steps render as numbered list entries; commands render in a single fenced
 * code block (one command/line each, language defaults to "bash" since the
 * builtin extraction prompt skews CLI-heavy).
 */
export function renderTutorial(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## Tutorial: ${title}` : "## Tutorial";
    const lines: string[] = [heading, ""];

    const goal = str(entry, "goal");
    const difficulty = str(entry, "difficulty");
    const minutes = num(entry, "estimatedMinutes");
    const technologies = list(entry, "technologies");
    const prereqs = list(entry, "prereqs");
    const gotchas = list(entry, "gotchas");
    const steps = list(entry, "steps");
    const commands = collectCommands(entry.commands);

    if (goal) {
      lines.push(`**Goal:** ${mdEscape(goal)}`);
      lines.push("");
    }

    const meta: string[] = [];
    if (difficulty) meta.push(`**Difficulty:** ${mdEscape(difficulty)}`);
    if (minutes != null) meta.push(`**Time:** ${fmtMinutes(minutes)}`);
    if (technologies.length) {
      meta.push(`**Tech:** ${mdEscape(technologies.join(", "))}`);
    }
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    if (prereqs.length) {
      lines.push("### Prerequisites");
      lines.push("");
      for (const p of prereqs) lines.push(`- ${p}`);
      lines.push("");
    }

    if (steps.length) {
      lines.push("### Steps");
      lines.push("");
      steps.forEach((step, idx) => {
        lines.push(`${idx + 1}. ${step}`);
      });
      lines.push("");
    }

    if (commands.length) {
      lines.push("### Commands");
      lines.push("");
      lines.push("```bash");
      for (const c of commands) lines.push(c);
      lines.push("```");
      lines.push("");
    }

    if (gotchas.length) {
      lines.push("### Gotchas");
      lines.push("");
      for (const g of gotchas) lines.push(`- ${g}`);
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}

/**
 * Commands sometimes come as `string[]`, sometimes as
 * `Array<{ command: string }>` depending on how the AI extracted them.
 * Normalize to plain strings.
 */
function collectCommands(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
    } else if (isObject(item)) {
      const cmd =
        (typeof item.command === "string" && item.command) ||
        (typeof item.cmd === "string" && item.cmd) ||
        (typeof item.code === "string" && item.code);
      if (cmd) out.push(cmd.trim());
    }
  }
  return out;
}
