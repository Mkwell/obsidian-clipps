import type { ModuleSlugData, RecipeIngredient } from "../types";
import { asEntries, fmtMinutes, isObject, num, str, tidyBlock } from "./util";

/**
 * Render the `recipe` module. Handles both the per-module shape
 * (`moduleData.recipe`) and the legacy top-level `video.recipe` — both share
 * the {title, servings, prepTime, cookTime, ingredients[], instructions[]}
 * schema (see Recipe in shared/types.ts).
 */
export function renderRecipe(data: ModuleSlugData): string {
  const entries = asEntries(data);
  if (entries.length === 0) return "";

  const blocks: string[] = [];
  for (const entry of entries) {
    const title = str(entry, "title");
    const heading = title ? `## [[Recipes|Recipe]]: ${title}` : "## [[Recipes|Recipe]]";
    const lines: string[] = [heading, ""];

    const servings = num(entry, "servings");
    const prep = num(entry, "prepTime");
    const cook = num(entry, "cookTime");
    const meta: string[] = [];
    if (servings != null) meta.push(`**Servings:** ${servings}`);
    if (prep != null) meta.push(`**Prep:** ${fmtMinutes(prep)}`);
    if (cook != null) meta.push(`**Cook:** ${fmtMinutes(cook)}`);
    if (meta.length) {
      lines.push(meta.join(" · "));
      lines.push("");
    }

    const ingredients = entry.ingredients;
    if (Array.isArray(ingredients) && ingredients.length > 0) {
      lines.push("### Ingredients");
      lines.push("");
      for (const raw of ingredients) {
        if (!isObject(raw)) continue;
        const ing = raw as RecipeIngredient;
        lines.push(`- ${formatIngredient(ing)}`);
      }
      lines.push("");
    }

    // Module spec calls the field `instructions`; some legacy data uses `steps`.
    const stepsRaw = Array.isArray(entry.instructions)
      ? entry.instructions
      : Array.isArray(entry.steps)
        ? entry.steps
        : [];
    const steps = stepsRaw.filter(
      (s: unknown): s is string => typeof s === "string" && s.trim().length > 0,
    );
    if (steps.length > 0) {
      lines.push("### Steps");
      lines.push("");
      steps.forEach((step, idx) => {
        lines.push(`${idx + 1}. ${step.trim()}`);
      });
      lines.push("");
    }

    blocks.push(tidyBlock(lines.join("\n")));
  }

  return blocks.filter(Boolean).join("\n\n");
}

function formatIngredient(ing: RecipeIngredient): string {
  const name = typeof ing.name === "string" ? ing.name.trim() : "";
  const amount =
    typeof ing.amount === "number"
      ? formatAmount(ing.amount)
      : typeof ing.amount === "string"
        ? ing.amount.trim()
        : "";
  const unit = typeof ing.unit === "string" ? ing.unit.trim() : "";
  const parts = [amount, unit, name].filter(Boolean);
  let out = parts.join(" ").trim();
  if (!out) return "(unspecified ingredient)";
  if (ing.aiEstimated) out += " _(estimated)_";
  return out;
}

function formatAmount(amount: number): string {
  if (!Number.isFinite(amount)) return "";
  // Whole number → integer; otherwise round to 2 decimals.
  if (Number.isInteger(amount)) return String(amount);
  return Number(amount.toFixed(2)).toString();
}
