import type { ModuleRenderer, ModuleSlugData } from "../types";
import { renderAi } from "./ai";
import { renderAnime } from "./anime";
import { renderBook } from "./book";
import { renderManga } from "./manga";
import { renderMovie } from "./movie";
import { renderMusic } from "./music";
import { renderRecipe } from "./recipe";
import { renderReference } from "./reference";
import { renderSneakers } from "./sneakers";
import { renderTutorial } from "./tutorial";
import { renderTv } from "./tv";
import { renderUnknown } from "./unknown";

const RENDERERS: Record<string, ModuleRenderer> = {
  recipe: renderRecipe,
  movie: renderMovie,
  tv: renderTv,
  anime: renderAnime,
  manga: renderManga,
  manhwa: renderManga, // alias — same shape, just relabeled
  manhua: renderManga, // alias — same shape, just relabeled
  book: renderBook,
  music: renderMusic,
  // Built-in slug is `clothing`; user-built sneaker module typically uses
  // `sneakers`. Both share enough fields that one renderer covers both.
  sneakers: renderSneakers,
  clothing: renderSneakers,
  tutorial: renderTutorial,
  ai: renderAi,
  reference: renderReference,
};

/**
 * Look up the renderer for a slug, falling back to the generic key/value
 * table when no dedicated renderer exists. Returns markdown — empty string
 * when the data is missing or has no useful fields.
 */
export function renderModule(slug: string, data: ModuleSlugData): string {
  const fn = RENDERERS[slug] || renderUnknown;
  try {
    return fn(data, slug);
  } catch (err) {
    // Never let a single bad module entry break the whole sync — log and
    // emit a small marker the user can grep for.
    // eslint-disable-next-line no-console
    console.error(`Clipps: renderer for "${slug}" failed`, err);
    return `_(failed to render module: ${slug})_`;
  }
}

export { RENDERERS };
