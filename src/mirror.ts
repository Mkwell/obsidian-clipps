// Binary mirror layer for the Clipps plugin (v0.2).
//
// Responsible for:
//   1. Downloading thumbnails / private uploads / original video files from
//      Cloud Storage public URLs into <targetFolder>/_attachments/.
//   2. Skipping downloads when a recent local copy exists (< 7 days old).
//   3. Cleaning up orphan attachments at end-of-sync (videos no longer in
//      the server response).
//
// All file IO goes through `app.vault.adapter` so it works identically on
// desktop and mobile. Network IO goes through Obsidian's `requestUrl` to
// dodge mobile WebView CORS rules.

import { Notice, Platform, normalizePath, requestUrl, type App } from "obsidian";
import type { ClippsPluginSettings } from "./settings";
import type { SlimVideo } from "./types";

// 7 days. Re-download cadence — well under any meaningful URL rotation
// schedule on Cloud Storage and avoids re-pulling 30 MB of thumbnails on
// every sync.
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// saveType values that produce a private-media file the user uploaded
// directly. These are the user's only copy of the asset — mirroring them
// gives an offline backup. Excludes 'webpage' / 'url' / 'note' which are
// metadata-only and don't have a fileUrl worth pulling down.
const PRIVATE_SAVE_TYPES = new Set([
  "screenshot",
  "voice",
  "audio",
  "pdf",
  "document",
]);

const VIDEO_SAVE_TYPE = "video";

// Platforms whose source mp4 the worker deletes from Cloud Storage right
// after analysis (per the post-scan cleanup hook in worker/storage.ts).
// The plugin can't mirror what the server no longer holds, so the
// mirrorVideoFiles toggle skips these — otherwise every save from these
// platforms would 404 on download. Aligned with PUBLIC_SOURCE_PLATFORMS
// in worker/pipeline.ts; keep in sync.
const PUBLIC_SOURCE_PLATFORMS = new Set([
  "tiktok",
  "youtube",
  "instagram",
  "reddit",
  "twitter",
  "other",
]);

export interface MirrorPaths {
  thumbnail: string;
  privateMedia: string;
  videoFile: string;
}

/** Resolved local mirror paths for a single video, or null when ineligible. */
export interface MirrorPlan {
  thumbnail?: { url: string; path: string };
  privateMedia?: { url: string; path: string };
  videoFile?: { url: string; path: string };
}

export interface MirrorTotals {
  thumbnails: number;
  privateFiles: number;
  videos: number;
  orphansDeleted: number;
}

export function emptyTotals(): MirrorTotals {
  return { thumbnails: 0, privateFiles: 0, videos: 0, orphansDeleted: 0 };
}

/** Vault-relative attachment subfolders for a target folder. */
export function attachmentDirs(targetFolder: string): MirrorPaths {
  const base = `${targetFolder.replace(/^\/+|\/+$/g, "")}/_attachments`;
  return {
    thumbnail: `${base}/thumbnails`,
    privateMedia: `${base}/private`,
    videoFile: `${base}/videos`,
  };
}

/**
 * Pick a sane file extension for a private upload. We try (in order):
 *   1. The path of the URL — Cloud Storage URLs include the original filename.
 *   2. The doc title — set to the original filename on /api/upload.
 *   3. A fallback per saveType.
 */
function extForPrivate(video: SlimVideo): string {
  const fromUrl = extractExt(video.fileUrl || video.storagePath || "");
  if (fromUrl) return fromUrl;
  const fromTitle = extractExt(video.title || "");
  if (fromTitle) return fromTitle;
  switch ((video.saveType || "").toLowerCase()) {
    case "voice":
    case "audio":
      return "m4a";
    case "pdf":
    case "document":
      return "pdf";
    case "screenshot":
      return "jpg";
    case "video":
      return "mp4";
    default:
      return "bin";
  }
}

function extractExt(input: string): string {
  if (!input) return "";
  // Strip query string + fragment then take the trailing extension.
  const path = input.split(/[?#]/)[0];
  const last = path.split("/").pop() || "";
  const dot = last.lastIndexOf(".");
  if (dot < 0 || dot === last.length - 1) return "";
  const ext = last.slice(dot + 1).toLowerCase();
  // Reject anything obviously not an extension (whitespace, punctuation).
  if (!/^[a-z0-9]{1,8}$/.test(ext)) return "";
  return ext;
}

function safeId(id: string): string {
  return id.replace(/[\\/:*?"<>|]/g, "_");
}

/**
 * Compute which assets a video is eligible to mirror, given the current
 * settings. Returns an empty plan when nothing is eligible.
 */
export function planForVideo(
  video: SlimVideo,
  settings: ClippsPluginSettings,
): MirrorPlan {
  const dirs = attachmentDirs(settings.targetFolder);
  const id = safeId(video.id);
  const plan: MirrorPlan = {};

  if (settings.mirrorThumbnails) {
    const url = video.thumbnailUrl?.trim();
    if (url) {
      plan.thumbnail = { url, path: `${dirs.thumbnail}/${id}.jpg` };
    }
  }

  const saveType = (video.saveType || "").toLowerCase();
  const fileUrl = video.fileUrl?.trim();

  if (settings.mirrorPrivateMedia && fileUrl && PRIVATE_SAVE_TYPES.has(saveType)) {
    plan.privateMedia = {
      url: fileUrl,
      path: `${dirs.privateMedia}/${id}.${extForPrivate(video)}`,
    };
  }

  // Skip the mirror entirely for public-source platforms — the server
  // deletes the source mp4 right after analysis, so a fetch would 404.
  // Also skip when the doc is already flagged originalDeleted=true (the
  // post-scan cleanup hook leaves this marker behind).
  const platform = typeof video.platform === "string" ? video.platform.toLowerCase() : "";
  const originalDeleted = (video as { originalDeleted?: boolean }).originalDeleted === true;
  const sourcePlatformOmitsFile =
    originalDeleted || PUBLIC_SOURCE_PLATFORMS.has(platform);
  if (
    settings.mirrorVideoFiles &&
    fileUrl &&
    saveType === VIDEO_SAVE_TYPE &&
    !sourcePlatformOmitsFile
  ) {
    plan.videoFile = {
      url: fileUrl,
      path: `${dirs.videoFile}/${id}.${extForPrivate(video)}`,
    };
  }

  return plan;
}

/**
 * Ensure a vault directory exists. Idempotent — Obsidian's adapter will
 * happily mkdir a chain of nested folders, but only one level at a time.
 */
async function ensureDir(app: App, dir: string): Promise<void> {
  const adapter = app.vault.adapter;
  const parts = dir.split("/").filter(Boolean);
  let cursor = "";
  for (const part of parts) {
    cursor = cursor ? `${cursor}/${part}` : part;
    const exists = await adapter.exists(cursor);
    if (!exists) {
      try {
        await adapter.mkdir(cursor);
      } catch {
        // Race against another sync; tolerate.
      }
    }
  }
}

/**
 * Download a URL and write it to the vault. Returns true if a fresh write
 * happened, false if a recent copy was reused.
 */
async function fetchAndWrite(
  app: App,
  url: string,
  vaultPath: string,
): Promise<boolean> {
  const adapter = app.vault.adapter;
  const path = normalizePath(vaultPath);

  // Skip if a recent copy already exists.
  try {
    const exists = await adapter.exists(path);
    if (exists) {
      const stat = await adapter.stat(path);
      if (stat && typeof stat.mtime === "number") {
        const age = Date.now() - stat.mtime;
        if (age >= 0 && age < REFRESH_AFTER_MS && stat.size > 0) {
          return false;
        }
      }
    }
  } catch {
    // Ignore — fall through to download.
  }

  const dir = path.slice(0, path.lastIndexOf("/"));
  if (dir) await ensureDir(app, dir);

  const response = await requestUrl({ url, method: "GET", throw: false });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
  const buffer = response.arrayBuffer;
  if (!buffer || buffer.byteLength === 0) {
    throw new Error("empty response body");
  }
  await adapter.writeBinary(path, buffer);
  return true;
}

/**
 * Run all mirror downloads for one video. Errors per asset are logged but
 * don't abort the rest of the sync — a 404 on a single thumbnail shouldn't
 * leave 679 other notes unsynced.
 */
export async function mirrorOne(
  app: App,
  video: SlimVideo,
  settings: ClippsPluginSettings,
  totals: MirrorTotals,
): Promise<MirrorPlan> {
  const plan = planForVideo(video, settings);

  if (plan.thumbnail) {
    try {
      const fresh = await fetchAndWrite(app, plan.thumbnail.url, plan.thumbnail.path);
      if (fresh) totals.thumbnails += 1;
    } catch (err) {
      console.warn(
        `Clipps: thumbnail mirror failed for ${video.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      delete plan.thumbnail;
    }
  }

  if (plan.privateMedia) {
    try {
      const fresh = await fetchAndWrite(
        app,
        plan.privateMedia.url,
        plan.privateMedia.path,
      );
      if (fresh) totals.privateFiles += 1;
    } catch (err) {
      console.warn(
        `Clipps: private mirror failed for ${video.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      delete plan.privateMedia;
    }
  }

  if (plan.videoFile) {
    try {
      const fresh = await fetchAndWrite(app, plan.videoFile.url, plan.videoFile.path);
      if (fresh) totals.videos += 1;
    } catch (err) {
      console.warn(
        `Clipps: video mirror failed for ${video.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      delete plan.videoFile;
    }
  }

  return plan;
}

/**
 * After a sync finishes, walk the three _attachments subfolders and delete
 * any file whose videoId is no longer in `liveIds`. Returns the number of
 * files removed.
 */
export async function cleanupOrphans(
  app: App,
  settings: ClippsPluginSettings,
  liveIds: Set<string>,
): Promise<number> {
  if (!settings.cleanupOrphans) return 0;
  const dirs = attachmentDirs(settings.targetFolder);
  const adapter = app.vault.adapter;
  let removed = 0;

  for (const dir of [dirs.thumbnail, dirs.privateMedia, dirs.videoFile]) {
    try {
      const exists = await adapter.exists(dir);
      if (!exists) continue;
      const listed = await adapter.list(dir);
      for (const file of listed.files) {
        const name = file.split("/").pop() || "";
        const dot = name.lastIndexOf(".");
        const id = dot > 0 ? name.slice(0, dot) : name;
        if (!id || liveIds.has(id)) continue;
        try {
          await adapter.remove(file);
          removed += 1;
        } catch (err) {
          console.warn(
            `Clipps: orphan delete failed for ${file}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch {
      // Folder unreadable — skip silently.
    }
  }

  return removed;
}

/**
 * Used by sync.ts when rendering the markdown body. Given a plan for one
 * video, return the local vault path the body should embed instead of the
 * remote URL — or null when no mirror happened (caller falls back to URL).
 */
export function localPathFor(
  plan: MirrorPlan,
  asset: "thumbnail" | "privateMedia" | "videoFile",
  targetFolder: string,
): string | null {
  const item = plan[asset];
  if (!item) return null;
  // Strip the target folder prefix so the embed is relative to the note
  // location. Both note and attachment live under <targetFolder>/, so the
  // relative path is just `_attachments/...`.
  const folder = targetFolder.replace(/^\/+|\/+$/g, "");
  if (folder && item.path.startsWith(`${folder}/`)) {
    return item.path.slice(folder.length + 1);
  }
  return item.path;
}

/** Tiny convenience used by sync to short-circuit when nothing's enabled. */
export function anyMirrorEnabled(settings: ClippsPluginSettings): boolean {
  return (
    settings.mirrorThumbnails ||
    settings.mirrorPrivateMedia ||
    settings.mirrorVideoFiles
  );
}

/** Surface a one-time warning when running on mobile with mirrors enabled. */
export function maybeWarnMobile(settings: ClippsPluginSettings): void {
  if (!Platform.isMobile) return;
  if (!anyMirrorEnabled(settings)) return;
  new Notice(
    "Clipps: mirroring media on mobile — large libraries may exceed device storage.",
    6000,
  );
}
