// Slim Video shape returned by POST /api/videos/all.
// Heavy fields (deepAnalysis, keyFrames, embedding) are stripped server-side
// before the response is sent — clients fetch the full doc via /api/videos/:id
// when they actually need them.

export type FirestoreTimestamp =
  | { _seconds: number; _nanoseconds: number }
  | { seconds: number; nanoseconds: number }
  | string
  | number
  | null
  | undefined;

export interface WatchProvider {
  name: string;
  logoUrl?: string;
  url: string;
  type: "stream" | "rent" | "buy" | string;
}

export interface ContentRef {
  contentType?: string;
  type?: string;
  name?: string;
  title?: string;
  url?: string;
  primary?: boolean;
  year?: string;
  tmdbId?: number;
  imdbId?: string;
  googleBooksId?: string;
  imageUrl?: string;
  posterUrl?: string;
  rating?: number;
  description?: string;
  watchProviders?: WatchProvider[];
  justWatchUrl?: string;
  trailerYoutubeId?: string;
  // Enrichment sub-objects — left as `unknown` so renderers can pick out the
  // few fields they care about without us mirroring 200 LOC of upstream types.
  anilist?: Record<string, unknown>;
  book?: Record<string, unknown>;
  hardcover?: Record<string, unknown>;
  gutenberg?: Record<string, unknown>;
  musicBrainz?: Record<string, unknown>;
  research?: Record<string, unknown>;
  steam?: Record<string, unknown>;
  comicVine?: Record<string, unknown>;
  ebay?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface RecipeIngredient {
  name?: string;
  amount?: number | string;
  unit?: string;
  aiEstimated?: boolean;
  [key: string]: unknown;
}

export interface Recipe {
  title?: string;
  servings?: number;
  prepTime?: number;
  cookTime?: number;
  ingredients?: RecipeIngredient[];
  instructions?: string[];
  steps?: string[]; // legacy alias
  sourceVideoId?: string;
  aiEstimated?: boolean;
  [key: string]: unknown;
}

export interface Reference {
  kind?: string; // 'imdb' | 'mal' | 'anilist' | 'goodreads' | etc.
  type?: string; // 'tool' | 'repo' | 'website' | 'course' | 'resource'
  url?: string;
  label?: string;
  name?: string;
  description?: string;
  [key: string]: unknown;
}

// moduleData[slug] is intentionally loose — every module ships its own field
// schema (see BUILTIN_MODULE_DEFINITIONS in shared/types.ts) and user-defined
// modules add more. Renderers narrow per-slug.
export type ModuleEntry = Record<string, unknown>;
export type ModuleSlugData = ModuleEntry | ModuleEntry[] | undefined;

// Server-resolved unified content link. The API at /api/videos/all and
// /api/videos/list runs the shared `selectContentLinks` helper per video
// using the user's modules + contentSources, so plugin/CLI consumers get
// pre-baked URLs (Spotify, Letterboxd, IMDb, etc.) without needing to load
// the user's module list themselves. Older API responses (pre-server-resolve)
// will not include this field — render code must degrade gracefully.
export interface UnifiedLink {
  name: string;
  url: string;
  logoUrl?: string;
  kind: "watch" | "find";
  watchType?: "stream" | "rent" | "buy";
}

export interface SlimVideo {
  id: string;
  title?: string;
  sourceUrl?: string;
  platform?: string;
  uploader?: string;
  duration?: number;
  status?: string;
  contentType?: string;
  thumbnailUrl?: string;
  // moduleData maps slug → entry (or array of entries) for that module.
  moduleData?: Record<string, ModuleSlugData>;
  contentRefs?: ContentRef[];
  recipe?: Recipe;
  references?: Reference[];
  topics?: string[];
  searchTokens?: string[];
  createdAt?: FirestoreTimestamp;
  updatedAt?: FirestoreTimestamp;
  processingProgress?: number;
  isPin?: boolean;
  summary?: string;
  description?: string;
  notes?: string;
  transcript?: string;
  // User-uploaded content fields. Set by /api/upload when the user drops a
  // screenshot / voice memo / PDF / mp4 — the URL is the user's only copy.
  // Survives the slim filter (only deepAnalysis/keyFrames/embedding strip).
  saveType?: string; // 'screenshot' | 'voice' | 'audio' | 'pdf' | 'document' | 'video' | 'note' | 'webpage' | 'url'
  fileUrl?: string;
  storagePath?: string;
  // Server-resolved unified content links — Spotify, Apple Music, Letterboxd,
  // IMDb, watch providers, etc. Pre-baked from the user's modules +
  // contentSources so headless consumers (this plugin, MCP, CLI) don't need
  // to reload the user's settings to render link rows. May be missing on
  // older API responses; render code must handle the undefined case.
  clipps_links?: UnifiedLink[];
}

export interface VideosResponse {
  videos: SlimVideo[];
}

export interface WhoamiResponse {
  uid: string;
  email?: string;
  handle?: string;
  displayName?: string;
}

// A renderer is a pure function that takes the slug data and returns a markdown
// string. It must be safe to call with `unknown` shapes — the data comes from a
// Firestore document, not a typed source.
export type ModuleRenderer = (data: ModuleSlugData, slug: string) => string;

// ─── Brains & Lists (scoped sync types) ──────────────────────────────
// BrainSummary / ListSummary are the lightweight shapes the picker
// renders — id, name, description, plus an optional videoIds list so we
// can show "(N videos)" without a second fetch. The full export shape
// includes a `videos: SlimVideo[]` field that uses the same
// post-/videos/all server resolution (clipps_links etc.), so
// buildMarkdown works against it without branching.

export interface BrainSummary {
  id: string;
  name?: string;
  description?: string;
  videoIds?: string[];
}

export interface ListSummary {
  id: string;
  name?: string;
  description?: string;
  videoIds?: string[];
  isPublic?: boolean;
  shareSlug?: string;
  userId?: string;
}

export interface BrainExport {
  brain: BrainSummary;
  videos: SlimVideo[];
}

export interface ListExport {
  list: ListSummary;
  videos: SlimVideo[];
}
