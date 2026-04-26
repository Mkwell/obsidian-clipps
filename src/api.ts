import { Platform, requestUrl, type RequestUrlParam } from "obsidian";
import type {
  BrainExport,
  BrainSummary,
  ListExport,
  ListSummary,
  SlimVideo,
  VideosResponse,
  WhoamiResponse,
} from "./types";

// ─── Save URL / search / brain chat shapes ───────────────────────────
// All three live in api.ts so the modal/main code can import a single
// surface and so the request/response types track the server contract
// in `packages/functions/src/api.ts`.

export interface SubmitVideoResponse {
  videoId: string;
  status: string;
  // The server doesn't actually echo the URL back today, but the client
  // wants to surface it inline so we synthesize it on the caller side.
  // Kept on the interface so callers can pretend it's part of the wire
  // shape without an extra type.
  sourceUrl: string;
}

export interface SearchResult {
  videoId: string;
  title: string;
  summary: string;
  platform: string;
  // Score isn't returned by /api/search today — Firestore array-contains-any
  // doesn't rank — but we keep it optional for future ranking changes.
  score?: number;
}

export interface BrainChatSource {
  videoId: string;
  title: string;
  reason?: string;
  thumbnailUrl?: string;
  sourceUrl?: string;
}

export interface BrainChatResponse {
  response: string;
  sources: BrainChatSource[];
  provider?: string;
  model?: string;
}

export interface BrainChatHistoryEntry {
  role: "user" | "assistant";
  content: string;
}

// Use Obsidian's requestUrl rather than fetch so the plugin works on iOS
// and Android (mobile WebView CORS rules block direct fetches to
// cloudfunctions.net) and so the same code path runs on desktop.

export interface AuthRecord {
  apiKey: string;
  userEmail?: string;
  userId?: string;
  apiBase?: string;
  createdAt?: string;
}

function joinUrl(base: string, path: string): string {
  const trimmedBase = base.replace(/\/+$/, "");
  const trimmedPath = path.replace(/^\/+/, "");
  return `${trimmedBase}/${trimmedPath}`;
}

/**
 * Resolve the path the Clipps CLI uses for its persisted auth record.
 * Mirrors the priority order in `clipps-cli/src/auth.ts → authPath`:
 *   1. $CLIPPS_CONFIG_DIR
 *   2. $XDG_CONFIG_HOME/clipps/auth.json
 *   3. ~/.config/clipps/auth.json
 *
 * Returns "" on mobile / where Node primitives are not available.
 */
export function authPath(): string {
  if (!Platform.isDesktop) return "";
  try {
    // Lazy-require to avoid pulling node:* into the mobile bundle.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require("node:path") as typeof import("node:path");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const os = require("node:os") as typeof import("node:os");
    const env = (process?.env ?? {}) as Record<string, string | undefined>;
    const override = env.CLIPPS_CONFIG_DIR;
    if (override) return path.join(override, "auth.json");
    const xdg = env.XDG_CONFIG_HOME;
    const base = xdg || path.join(os.homedir(), ".config");
    return path.join(base, "clipps", "auth.json");
  } catch {
    return "";
  }
}

/**
 * Read the CLI-shared auth.json on desktop. Returns null on mobile, when
 * the file is absent, or when the contents are malformed / lack an apiKey.
 * The plugin never writes this file — only the CLI does.
 */
export async function readAuthRecord(): Promise<AuthRecord | null> {
  if (!Platform.isDesktop) return null;
  const file = authPath();
  if (!file) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require("node:fs") as typeof import("node:fs");
    const contents: string = await new Promise((resolve, reject) => {
      fs.readFile(file, "utf8", (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });
    const parsed = JSON.parse(contents) as AuthRecord;
    if (!parsed || typeof parsed.apiKey !== "string" || !parsed.apiKey) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function clippsRequest<T>(
  apiBase: string,
  apiKey: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  if (!apiBase) {
    throw new Error("Clipps API base URL is not configured.");
  }
  if (!apiKey) {
    throw new Error("Clipps API key is not configured.");
  }

  const url = joinUrl(apiBase, path);
  const params: RequestUrlParam = {
    url,
    method: init.method ?? "GET",
    headers: {
      // Clipps API accepts API keys via X-API-Key header. The Authorization
      // Bearer scheme is for Firebase ID tokens, which the plugin doesn't use.
      "X-API-Key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    throw: false,
  };

  if (init.body !== undefined) {
    params.body = JSON.stringify(init.body);
  }

  const response = await requestUrl(params);

  if (response.status < 200 || response.status >= 300) {
    let message = `Clipps API ${response.status} on ${path}`;
    try {
      const data = response.json as { error?: string } | undefined;
      if (data && typeof data.error === "string") {
        message = `${message}: ${data.error}`;
      } else if (response.text) {
        message = `${message}: ${response.text.slice(0, 200)}`;
      }
    } catch {
      // ignore parse errors, fall through with status-only message
    }
    throw new Error(message);
  }

  try {
    return response.json as T;
  } catch (err) {
    throw new Error(
      `Clipps API returned non-JSON response on ${path}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

export async function fetchAllVideos(
  apiBase: string,
  apiKey: string,
): Promise<SlimVideo[]> {
  const data = await clippsRequest<VideosResponse>(apiBase, apiKey, "/videos/all", {
    method: "POST",
    body: {},
  });
  if (!data || !Array.isArray(data.videos)) {
    throw new Error("Clipps API returned an unexpected shape for /videos/all.");
  }
  return data.videos;
}

export async function whoami(apiBase: string, apiKey: string): Promise<WhoamiResponse> {
  return clippsRequest<WhoamiResponse>(apiBase, apiKey, "/auth/whoami", {
    method: "GET",
  });
}

// ─── Brains ──────────────────────────────────────────────────────────
// /brains returns `{ brains: BrainSummary[] }`. The summary includes the
// videoIds membership list — useful for showing a count next to each
// brain in the picker without a second round-trip.

export async function fetchBrains(
  apiBase: string,
  apiKey: string,
): Promise<BrainSummary[]> {
  const data = await clippsRequest<{ brains?: BrainSummary[] }>(
    apiBase,
    apiKey,
    "/brains",
    { method: "GET" },
  );
  if (!data || !Array.isArray(data.brains)) {
    throw new Error("Clipps API returned an unexpected shape for /brains.");
  }
  return data.brains;
}

export async function fetchBrainExport(
  apiBase: string,
  apiKey: string,
  brainId: string,
): Promise<BrainExport> {
  // format=json gets us the brain metadata plus videos resolved into the
  // same SlimVideo shape /videos/all returns, which means buildMarkdown
  // works without any per-shape branching.
  const data = await clippsRequest<BrainExport>(
    apiBase,
    apiKey,
    `/brains/${encodeURIComponent(brainId)}/export?format=json`,
    { method: "GET" },
  );
  if (!data || !Array.isArray(data.videos)) {
    throw new Error(
      "Clipps API returned an unexpected shape for /brains/:id/export.",
    );
  }
  return data;
}

// ─── Lists ───────────────────────────────────────────────────────────
// /my/lists returns either an array directly (older shape) or
// `{ lists: ListSummary[] }` (newer). Tolerate both — same as the CLI
// resolveList helper.

export async function fetchLists(
  apiBase: string,
  apiKey: string,
): Promise<ListSummary[]> {
  const data = await clippsRequest<ListSummary[] | { lists?: ListSummary[] }>(
    apiBase,
    apiKey,
    "/my/lists",
    { method: "GET" },
  );
  const arr = Array.isArray(data) ? data : data?.lists;
  if (!Array.isArray(arr)) {
    throw new Error("Clipps API returned an unexpected shape for /my/lists.");
  }
  return arr;
}

export async function fetchListExport(
  apiBase: string,
  apiKey: string,
  listId: string,
): Promise<ListExport> {
  const data = await clippsRequest<ListExport>(
    apiBase,
    apiKey,
    `/my/lists/${encodeURIComponent(listId)}/export`,
    { method: "GET" },
  );
  if (!data || !Array.isArray(data.videos)) {
    throw new Error(
      "Clipps API returned an unexpected shape for /my/lists/:id/export.",
    );
  }
  return data;
}

// ─── Submit URL ──────────────────────────────────────────────────────
// POST /api/submit accepts `{ url }` and returns `{ videoId, status }`.
// The endpoint also has rate-limit middleware (30/hour for API-key
// callers) — so an HTTP 429 is a real possibility when a user tries to
// blast a backlog of URLs through the plugin. The thrown Error message
// surfaces the server's error body verbatim so the Notice is actionable.

export async function submitVideo(
  apiBase: string,
  apiKey: string,
  url: string,
): Promise<SubmitVideoResponse> {
  const data = await clippsRequest<{ videoId?: string; status?: string }>(
    apiBase,
    apiKey,
    "/submit",
    { method: "POST", body: { url } },
  );
  if (!data || typeof data.videoId !== "string" || !data.videoId) {
    throw new Error("Clipps API returned an unexpected shape for /submit.");
  }
  // The server's /submit response intentionally omits the source URL since
  // it's already in the request body. Round-trip it on the client side so
  // callers have a single object to reference for editor rewrites.
  return {
    videoId: data.videoId,
    status: typeof data.status === "string" ? data.status : "pending",
    sourceUrl: url,
  };
}

// ─── Search library ──────────────────────────────────────────────────
// GET /api/search?q= returns an array of full Firestore video docs (not
// the slim shape /videos/all returns). We narrow to the four fields the
// modal renders here so the rest of the codebase doesn't have to deal
// with the heavier shape — keep noise out of the modal.

export async function searchLibrary(
  apiBase: string,
  apiKey: string,
  query: string,
): Promise<SearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const data = await clippsRequest<unknown>(
    apiBase,
    apiKey,
    `/search?q=${encodeURIComponent(trimmed)}`,
    { method: "GET" },
  );
  if (!Array.isArray(data)) {
    throw new Error("Clipps API returned an unexpected shape for /search.");
  }
  const results: SearchResult[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const v = raw as {
      id?: unknown;
      title?: unknown;
      summary?: unknown;
      description?: unknown;
      platform?: unknown;
    };
    const videoId = typeof v.id === "string" ? v.id : "";
    if (!videoId) continue;
    const title = typeof v.title === "string" && v.title ? v.title : "Untitled clip";
    const summary =
      typeof v.summary === "string" && v.summary
        ? v.summary
        : typeof v.description === "string"
          ? v.description
          : "";
    const platform = typeof v.platform === "string" ? v.platform : "";
    results.push({ videoId, title, summary, platform });
  }
  return results;
}

// ─── Brain chat ──────────────────────────────────────────────────────
// POST /api/brain/query expects `{ message, history?, filter? }` and
// returns `{ response, sources, provider?, model? }`. The plugin always
// pins the brain via filter.brainId so users can scope a chat to one
// brain at a time — matches the modal flow (pick brain first, then
// chat). The history array is what enables follow-up turns; we pass
// the entire prior transcript on every call (server caps at 50 entries).

export async function brainQuery(
  apiBase: string,
  apiKey: string,
  params: {
    message: string;
    brainId: string;
    history?: BrainChatHistoryEntry[];
  },
): Promise<BrainChatResponse> {
  const body: Record<string, unknown> = {
    message: params.message,
    filter: { brainId: params.brainId },
  };
  if (params.history && params.history.length) {
    body.history = params.history;
  }
  const data = await clippsRequest<{
    response?: string;
    sources?: unknown;
    provider?: string;
    model?: string;
  }>(apiBase, apiKey, "/brain/query", { method: "POST", body });
  if (!data || typeof data.response !== "string") {
    throw new Error("Clipps API returned an unexpected shape for /brain/query.");
  }
  const sources: BrainChatSource[] = [];
  if (Array.isArray(data.sources)) {
    for (const raw of data.sources) {
      if (!raw || typeof raw !== "object") continue;
      const s = raw as {
        videoId?: unknown;
        title?: unknown;
        reason?: unknown;
        thumbnailUrl?: unknown;
        sourceUrl?: unknown;
      };
      const videoId = typeof s.videoId === "string" ? s.videoId : "";
      if (!videoId) continue;
      sources.push({
        videoId,
        title: typeof s.title === "string" && s.title ? s.title : "Untitled clip",
        reason: typeof s.reason === "string" ? s.reason : undefined,
        thumbnailUrl: typeof s.thumbnailUrl === "string" ? s.thumbnailUrl : undefined,
        sourceUrl: typeof s.sourceUrl === "string" ? s.sourceUrl : undefined,
      });
    }
  }
  return {
    response: data.response,
    sources,
    provider: typeof data.provider === "string" ? data.provider : undefined,
    model: typeof data.model === "string" ? data.model : undefined,
  };
}
