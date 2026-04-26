import { Notice, TFile, normalizePath, type App, type Vault } from "obsidian";
import {
  fetchAllVideos,
  fetchBrainExport,
  fetchListExport,
} from "./api";
import {
  anyMirrorEnabled,
  cleanupOrphans,
  emptyTotals,
  localPathFor,
  maybeWarnMobile,
  mirrorOne,
  type MirrorPlan,
  type MirrorTotals,
} from "./mirror";
import { renderModule } from "./renderers";
import { mdEscape, tidyBlock } from "./renderers/util";
import type { ClippsPluginSettings } from "./settings";
import type {
  FirestoreTimestamp,
  Reference,
  SlimVideo,
  UnifiedLink,
  WatchProvider,
} from "./types";

export interface SyncSummary {
  written: number;
  skipped: number;
  total: number;
  mirrored: MirrorTotals;
}

const APP_BASE = "https://app.clippsapp.com/v/";
const APP_LEGACY_BASE = "https://app.clippsapp.com/video/";

/**
 * Body/frontmatter schema version. Bump this any time the markdown
 * shape changes (new sections, new frontmatter fields, renamed fields).
 * Files synced under an older schema will be force-rewritten on the
 * next sync regardless of whether `updated` matches — so users always
 * end up with the current note structure.
 *
 * Version 3: H1 strips trailing hashtags; clipps_links rendering;
 *            namespaced `tags:` array (clipps/, clipps/topic/, clipps/platform/).
 * Version 4: Optional `clipps_brain` / `clipps_list` frontmatter fields
 *            written by scoped sync commands so users can tell at a
 *            glance which scope produced a file.
 * Version 5: `clipps/module/<slug>` tags for every populated module on
 *            the video. Pairs with auto-generated MOC notes under
 *            <syncFolder>/Modules/ that list every entry per module.
 */
const CURRENT_SCHEMA = 6;

/**
 * Per-sync context describing the scope a video came from. Threaded through
 * buildMarkdown / buildFrontmatter so notes synced via "Sync a brain" /
 * "Sync a list" / "Sync a content type" carry a `clipps_brain:` /
 * `clipps_list:` / `clipps_content_type:` field — handy for Dataview
 * queries and quick visual inspection.
 */
export interface SyncScope {
  kind: "library" | "brain" | "list" | "content-type";
  // The user-facing label (e.g. "Anime watchlist") — preserved with case.
  // Used in frontmatter and the per-folder _index.md heading.
  name?: string;
  // The Firestore id, when the scope is a brain or list.
  id?: string;
  // The module slug, when the scope is a content type.
  slug?: string;
}

// Reference kinds we want at the front of the references row, in this order.
// Anything else falls through to "and the rest" and renders after.
const REFERENCE_PRIORITY = ["imdb", "tmdb", "mal", "anilist", "goodreads"];

// Watch-provider buckets render in this order — streaming first because that's
// what most viewers want, then rent, then buy.
const WATCH_TYPE_ORDER: Array<WatchProvider["type"]> = ["stream", "rent", "buy"];

// Firestore Timestamp values come back from the API in a few different
// shapes depending on which serializer ran. Normalize them to ISO strings
// so frontmatter is deterministic across the library.
function toIso(value: FirestoreTimestamp): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  if (typeof value === "number") {
    return new Date(value).toISOString();
  }
  if (typeof value === "object") {
    const seconds =
      "_seconds" in value
        ? value._seconds
        : "seconds" in value
          ? value.seconds
          : undefined;
    if (typeof seconds === "number") {
      return new Date(seconds * 1000).toISOString();
    }
  }
  return "";
}

function escapeYamlString(input: string): string {
  // Basic YAML scalar escaping: wrap in double quotes and escape backslashes
  // and double quotes. Newlines collapse to spaces — this keeps frontmatter
  // safe without pulling in a full YAML library for ~12 fields.
  const cleaned = input.replace(/\r?\n+/g, " ").trim();
  return `"${cleaned.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function yamlStringList(values: readonly string[]): string {
  if (values.length === 0) return "[]";
  return `[${values.map((v) => escapeYamlString(v)).join(", ")}]`;
}

function moduleSlugs(video: SlimVideo): string[] {
  if (!video.moduleData || typeof video.moduleData !== "object") return [];
  return Object.keys(video.moduleData).filter((slug) => {
    const data = video.moduleData?.[slug];
    if (data == null) return false;
    if (Array.isArray(data)) return data.length > 0;
    return typeof data === "object" && Object.keys(data).length > 0;
  });
}

/**
 * Normalize an arbitrary string into an Obsidian-tag-safe segment. Obsidian
 * tags allow letters, digits, hyphens, underscores, and forward-slashes
 * (for hierarchy). Anything else collapses to a hyphen.
 */
function tagSegment(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[‘’“”]/g, "'")
    .replace(/[^a-z0-9_/-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Build the array of Obsidian tags that should appear in frontmatter.
 * All Clipps-derived tags live under `clipps/...` so they group cleanly
 * in the tag pane and don't collide with the user's existing tags.
 *  - clipps/<module-slug> for each populated moduleData slug (clickable filter:
 *    "show me everything music") — kept for backwards compatibility with
 *    existing user tag-based queries.
 *  - clipps/module/<module-slug> for each populated moduleData slug. This is
 *    the canonical form the auto-generated MOC notes under <sync>/Modules/
 *    query against — namespacing under `module/` keeps it disambiguated from
 *    arbitrary user-defined slugs that might collide with other Clipps
 *    sub-namespaces (e.g. `topic`, `platform`).
 *  - clipps/topic/<topic-slug> for each topic on the video (clickable like
 *    hashtags: "show me everything tagged hip-hop")
 *  - clipps/platform/<platform> so users can quickly slice by source
 */
function buildClippsTags(video: SlimVideo): string[] {
  const tags: string[] = ["clipps"];
  for (const slug of moduleSlugs(video)) {
    const seg = tagSegment(slug);
    if (!seg) continue;
    tags.push(`clipps/${seg}`);
    tags.push(`clipps/module/${seg}`);
  }
  for (const topic of video.topics ?? []) {
    if (typeof topic !== "string") continue;
    const seg = tagSegment(topic);
    if (seg) tags.push(`clipps/topic/${seg}`);
  }
  if (video.platform && typeof video.platform === "string") {
    const seg = tagSegment(video.platform);
    if (seg) tags.push(`clipps/platform/${seg}`);
  }
  // Dedupe while preserving order.
  return Array.from(new Set(tags));
}

// Map of module slug → user-facing pluralized title. Used by the auto-
// generated MOC pages so the on-disk filename and H1 read naturally
// (`Books.md` / "Books") rather than echoing the raw slug. Anything not
// in the table falls back to a Title-Cased version of the slug.
const MODULE_MOC_TITLES: Record<string, string> = {
  book: "Books",
  movie: "Movies",
  tv: "TV Shows",
  anime: "Anime",
  manga: "Manga",
  music: "Music",
  recipe: "Recipes",
  sneakers: "Sneakers",
  tutorial: "Tutorials",
  ai: "AI Tools",
  reference: "References",
};

function moduleMocTitle(slug: string): string {
  if (MODULE_MOC_TITLES[slug]) return MODULE_MOC_TITLES[slug];
  // Defensive fallback for user-defined / unknown slugs — Title-case the
  // slug and naively pluralize. We never persist this for known slugs so
  // typos don't matter in practice.
  const cap = slug.charAt(0).toUpperCase() + slug.slice(1);
  return cap.endsWith("s") ? cap : `${cap}s`;
}

/**
 * Build the contents of the MOC note for `slug`. Includes a Dataview block
 * that lists every note tagged `clipps/module/<slug>` under the user's
 * sync folder. We exclude notes that have `clipps_moc: true` so the MOC
 * page itself never shows up in its own listing (otherwise a `Books.md`
 * tagged `clipps/module/book` would self-list).
 */
function buildMocContent(slug: string, syncFolder: string): string {
  const title = moduleMocTitle(slug);
  const lower = title.toLowerCase();
  const folder = syncFolder.replace(/^\/+|\/+$/g, "");
  // Dataview's FROM clause takes a folder string. When the user's sync folder
  // is the vault root we omit FROM entirely so the query searches the whole
  // vault — passing an empty string or "/" results in zero matches in
  // practice.
  const fromClause = folder ? `FROM "${folder}"\n  ` : "";
  return [
    "---",
    "clipps_moc: true",
    `clipps_schema: ${CURRENT_SCHEMA}`,
    "type: moc",
    `module: ${slug}`,
    "tags: [clipps/moc]",
    "---",
    `# ${title}`,
    "",
    `Every ${lower} in your Clipps library, auto-listed by module tag.`,
    "",
    "```dataview",
    "TABLE WITHOUT ID",
    "  file.link AS Title,",
    "  platform AS Platform,",
    "  topics AS Topics",
    `${fromClause}WHERE contains(tags, "clipps/module/${slug}") AND clipps_moc != true`,
    "SORT file.cday DESC",
    "```",
    "",
    "> [!info]",
    "> This page is auto-generated by the Clipps plugin. Edit freely — only the Dataview block updates.",
    "> If you don't have the Dataview plugin installed, the table below won't render. Install it from Community Plugins.",
    "",
  ].join("\n");
}

/**
 * Ensure a MOC note exists at <syncFolder>/Modules/<Title>.md for every
 * module slug present in this sync run. We never overwrite an existing
 * file: even when `clipps_moc: true` marks a previously-generated note,
 * users routinely customize the body (extra Dataview blocks, notes,
 * comments) and clobbering that on every sync would erase their work.
 * Future schema migrations should add a new field rather than rewrite.
 */
export async function ensureModuleMocs(
  app: App,
  syncFolder: string,
  presentSlugs: Set<string>,
): Promise<void> {
  if (presentSlugs.size === 0) return;
  const adapter = app.vault.adapter;
  const modulesFolder = normalizePath(`${syncFolder}/Modules`);
  // Make sure the Modules subfolder exists. We use the vault API for the
  // folder so Obsidian's metadata cache picks it up; adapter.write handles
  // the actual MOC files.
  const existingFolder = app.vault.getAbstractFileByPath(modulesFolder);
  if (!existingFolder) {
    try {
      await app.vault.createFolder(modulesFolder);
    } catch {
      // createFolder throws if the folder was created concurrently; safe to
      // swallow because the next adapter.exists check covers correctness.
    }
  }
  for (const slug of presentSlugs) {
    if (!slug) continue;
    const filename = moduleMocTitle(slug);
    const path = normalizePath(`${modulesFolder}/${filename}.md`);
    let exists = false;
    try {
      exists = await adapter.exists(path);
    } catch {
      exists = false;
    }
    if (exists) continue;
    try {
      await adapter.write(path, buildMocContent(slug, syncFolder));
    } catch (err) {
      console.warn(
        `Clipps: failed to write MOC for ${slug}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

function buildFrontmatter(video: SlimVideo, scope?: SyncScope): string {
  const lines: string[] = ["---"];
  lines.push(`clipps_id: ${escapeYamlString(video.id)}`);
  lines.push(`clipps_url: ${escapeYamlString(`${APP_BASE}${video.id}`)}`);
  lines.push(`title: ${escapeYamlString(video.title ?? "")}`);
  lines.push(`source: ${escapeYamlString(video.sourceUrl ?? "")}`);
  lines.push(`platform: ${escapeYamlString(video.platform ?? "")}`);
  lines.push(`uploader: ${escapeYamlString(video.uploader ?? "")}`);
  lines.push(`content_type: ${escapeYamlString(video.contentType ?? "")}`);
  lines.push(
    `duration_seconds: ${typeof video.duration === "number" ? video.duration : 0}`,
  );
  lines.push(`created: ${escapeYamlString(toIso(video.createdAt))}`);
  lines.push(`updated: ${escapeYamlString(toIso(video.updatedAt))}`);
  lines.push(`topics: ${yamlStringList(video.topics ?? [])}`);
  lines.push(`status: ${escapeYamlString(video.status ?? "")}`);
  lines.push(`module_slugs: ${yamlStringList(moduleSlugs(video))}`);
  lines.push(
    `content_refs: ${Array.isArray(video.contentRefs) ? video.contentRefs.length : 0}`,
  );
  // Obsidian renders frontmatter `tags` as clickable hashtag-style chips in
  // both reading mode and the tag pane, plus they appear in the graph view.
  // Namespacing under `clipps/...` keeps them grouped.
  lines.push(`tags: ${yamlStringList(buildClippsTags(video))}`);
  // Scope hints — only emitted when this file was synced via a scoped
  // command. Library-wide syncs leave these out so unscoped notes don't
  // accumulate empty fields. The `_id` flavours are the canonical join
  // keys; the bare label is for human glance.
  if (scope && scope.kind !== "library") {
    if (scope.kind === "brain") {
      if (scope.id) lines.push(`clipps_brain_id: ${escapeYamlString(scope.id)}`);
      if (scope.name) lines.push(`clipps_brain: ${escapeYamlString(scope.name)}`);
    } else if (scope.kind === "list") {
      if (scope.id) lines.push(`clipps_list_id: ${escapeYamlString(scope.id)}`);
      if (scope.name) lines.push(`clipps_list: ${escapeYamlString(scope.name)}`);
    } else if (scope.kind === "content-type") {
      if (scope.slug)
        lines.push(`clipps_content_type: ${escapeYamlString(scope.slug)}`);
    }
  }
  // Schema version this file was written against. The sync loop checks this
  // to decide whether a previously-synced file needs a rewrite when the
  // plugin's body/frontmatter shape changes.
  lines.push(`clipps_schema: ${CURRENT_SCHEMA}`);
  lines.push("---");
  return lines.join("\n");
}

/** Find the first useful trailer URL across contentRefs. */
function pickTrailerUrl(video: SlimVideo): string {
  const refs = Array.isArray(video.contentRefs) ? video.contentRefs : [];
  for (const ref of refs) {
    const yt = ref?.trailerYoutubeId;
    if (typeof yt === "string" && yt.trim()) {
      return `https://www.youtube.com/watch?v=${yt.trim()}`;
    }
  }
  return "";
}

/** Pull the union of watch providers across all contentRefs, deduped by URL. */
function collectWatchProviders(video: SlimVideo): WatchProvider[] {
  const refs = Array.isArray(video.contentRefs) ? video.contentRefs : [];
  const seen = new Set<string>();
  const out: WatchProvider[] = [];
  for (const ref of refs) {
    const list = Array.isArray(ref?.watchProviders) ? ref.watchProviders : [];
    for (const wp of list) {
      if (!wp || typeof wp.url !== "string" || !wp.url) continue;
      if (seen.has(wp.url)) continue;
      seen.add(wp.url);
      out.push(wp);
    }
  }
  return out;
}

function buildWatchLine(video: SlimVideo): string {
  const providers = collectWatchProviders(video);
  if (providers.length === 0) return "";

  // Group by type, preserving the priority order.
  const grouped = new Map<string, WatchProvider[]>();
  for (const p of providers) {
    const key = typeof p.type === "string" ? p.type : "other";
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(p);
  }

  const orderedKeys: string[] = [];
  for (const t of WATCH_TYPE_ORDER) if (grouped.has(t)) orderedKeys.push(t);
  for (const k of grouped.keys()) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }

  const parts: string[] = [];
  for (const key of orderedKeys) {
    const list = grouped.get(key) ?? [];
    if (!list.length) continue;
    const links = list
      .map((p) => `[${mdEscape(p.name)}](${p.url})`)
      .join(" · ");
    const labelMap: Record<string, string> = {
      stream: "Stream",
      rent: "Rent",
      buy: "Buy",
    };
    const label = labelMap[key] || key.charAt(0).toUpperCase() + key.slice(1);
    parts.push(`_${label}_: ${links}`);
  }
  if (!parts.length) return "";
  return `**Watch**: ${parts.join(" · ")}`;
}

function referencePriority(ref: Reference): number {
  const k = (ref.kind || ref.type || "").toString().toLowerCase();
  const idx = REFERENCE_PRIORITY.indexOf(k);
  return idx === -1 ? REFERENCE_PRIORITY.length : idx;
}

function buildReferencesLine(video: SlimVideo): string {
  const refs = Array.isArray(video.references) ? video.references : [];
  if (!refs.length) return "";
  const sorted = [...refs].sort(
    (a, b) => referencePriority(a) - referencePriority(b),
  );
  const items: string[] = [];
  const seen = new Set<string>();
  for (const ref of sorted) {
    const url = typeof ref.url === "string" ? ref.url.trim() : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const rawLabel =
      ref.label ||
      ref.name ||
      (ref.kind ? ref.kind.toUpperCase() : "") ||
      (ref.type ? ref.type : "Link");
    items.push(`[${mdEscape(rawLabel)}](${url})`);
  }
  if (!items.length) return "";
  return `**References**: ${items.join(" · ")}`;
}

// ─── Unified clipps_links rendering ─────────────────────────────────
// New API field. Pre-resolved, deduped server-side from the user's modules
// + contentSources, so we get Spotify/Apple Music/Letterboxd buttons even
// for moduleData-driven content (music, sneakers, recipe) that isn't on
// `contentRefs`. Rendered as two rows — Watch (stream/rent/buy first) and
// Links (everything else) — to mirror VideoDetail.svelte's grouping.

function unifiedLinksList(video: SlimVideo): UnifiedLink[] {
  return Array.isArray(video.clipps_links) ? video.clipps_links : [];
}

function buildUnifiedWatchLine(video: SlimVideo): string {
  const all = unifiedLinksList(video);
  const watch = all.filter((l) => l && l.kind === "watch");
  if (!watch.length) return "";
  // Order: stream → rent → buy → other (e.g. JustWatch fallback).
  const bucketOrder: Array<UnifiedLink["watchType"] | undefined> = [
    "stream",
    "rent",
    "buy",
    undefined,
  ];
  const grouped = new Map<string, UnifiedLink[]>();
  for (const l of watch) {
    const k = l.watchType ?? "other";
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k)!.push(l);
  }
  const labelMap: Record<string, string> = {
    stream: "Stream",
    rent: "Rent",
    buy: "Buy",
    other: "Watch",
  };
  const parts: string[] = [];
  for (const t of bucketOrder) {
    const k = t ?? "other";
    const list = grouped.get(k);
    if (!list || !list.length) continue;
    const links = list
      .map((l) => `[${mdEscape(l.name)}](${l.url})`)
      .join(" · ");
    // When the only bucket is "other" we don't want "_Watch_: …" — keep it
    // bare so the line reads naturally next to a Stream/Rent/Buy split.
    if (k === "other" && parts.length === 0) {
      parts.push(links);
    } else {
      const label = labelMap[k] || k.charAt(0).toUpperCase() + k.slice(1);
      parts.push(`_${label}_: ${links}`);
    }
  }
  if (!parts.length) return "";
  return `**Watch**: ${parts.join(" · ")}`;
}

function buildUnifiedFindLine(video: SlimVideo): string {
  const all = unifiedLinksList(video);
  const find = all.filter((l) => l && l.kind === "find");
  if (!find.length) return "";
  // Order is significant — selectContentLinks already sorts by priority
  // (watchProviders > referenceLinks > userSources > moduleLinkSources)
  // and dedupes by name. Preserve that ordering verbatim.
  const items: string[] = [];
  for (const l of find) {
    if (!l.url) continue;
    items.push(`[${mdEscape(l.name)}](${l.url})`);
  }
  if (!items.length) return "";
  return `**Links**: ${items.join(" · ")}`;
}

/**
 * Rich body output. Module-aware sections + watch / references rows + thumbnail.
 * Sections with no data are omitted entirely (no `_No notes._` placeholders).
 */
/**
 * Strip trailing hashtag clusters from a title. TikTok titles are often
 * "Real sentence here. #hashtag1 #hashtag2 #hashtag3" — the hashtag tail
 * is noise to readers but lives on as Obsidian tags via frontmatter.
 * The full original title stays in frontmatter `title:` for Dataview.
 */
function cleanTitleForHeading(raw: string): string {
  if (!raw) return "Untitled clip";
  // Strip trailing run of hashtag tokens (one or more #word groups, possibly
  // separated by whitespace/punctuation). We're conservative: only the
  // contiguous suffix that's all hashtags gets cut. Inline hashtags mid-
  // sentence stay (rare, but kept since they may be meaningful).
  const cleaned = raw.replace(/\s*(?:#[\w-]+[\s,;:.]*)+\s*$/u, "").trim();
  return cleaned || raw.trim() || "Untitled clip";
}

function buildRichBody(
  video: SlimVideo,
  plan: MirrorPlan,
  settings: ClippsPluginSettings,
): string {
  const title = cleanTitleForHeading(video.title ?? "");
  const clippsLink = `${APP_BASE}${video.id}`;
  const sections: string[] = [];

  sections.push(`# ${mdEscape(title)}`);

  // Thumbnail: prefer the local mirror path when one was downloaded.
  const localThumb = localPathFor(plan, "thumbnail", settings.targetFolder);
  if (localThumb) {
    sections.push(`![](${localThumb})`);
  } else if (typeof video.thumbnailUrl === "string" && video.thumbnailUrl.trim()) {
    sections.push(`![](${video.thumbnailUrl.trim()})`);
  }

  // Private media (voice / pdf / screenshot / user-uploaded mp4) — embed
  // the local file when mirrored so audio renders inline and PDFs link.
  const localPrivate = localPathFor(plan, "privateMedia", settings.targetFolder);
  const localVideo = localPathFor(plan, "videoFile", settings.targetFolder);
  const saveType = (video.saveType || "").toLowerCase();
  if (localPrivate) {
    if (saveType === "voice" || saveType === "audio") {
      sections.push(`![](${localPrivate})`);
    } else if (saveType === "pdf" || saveType === "document") {
      sections.push(`[Open PDF](${localPrivate})`);
    } else if (saveType === "screenshot") {
      // Screenshots are already shown above as the thumbnail when fileUrl ===
      // thumbnailUrl. Skip a second embed unless they differ.
      if (!localThumb || localThumb !== localPrivate) {
        sections.push(`![](${localPrivate})`);
      }
    }
  }
  if (localVideo) {
    sections.push(`<video src="${localVideo}" controls></video>`);
  }

  // Top link row.
  const linkRow: string[] = [`[Open in Clipps](${clippsLink})`];
  const source = typeof video.sourceUrl === "string" ? video.sourceUrl.trim() : "";
  if (source) linkRow.push(`[Source](${source})`);
  const trailer = pickTrailerUrl(video);
  if (trailer) linkRow.push(`[Trailer](${trailer})`);
  sections.push(linkRow.join(" · "));

  // Top-level Watch/Links rows only when the video has NO module entries.
  // With modules (book, movie, etc.), each entry renders its own cover and
  // links beneath its heading. A lumped top-level section would duplicate.
  const moduleDataKeys =
    video.moduleData && typeof video.moduleData === "object"
      ? Object.keys(video.moduleData).filter((k) => (video.moduleData as Record<string, unknown>)[k] != null)
      : [];
  const hasModuleEntries = moduleDataKeys.length > 0;
  if (!hasModuleEntries) {
    const hasUnified = unifiedLinksList(video).length > 0;
    if (hasUnified) {
      const watchLine = buildUnifiedWatchLine(video);
      if (watchLine) sections.push(watchLine);

      const linksLine = buildUnifiedFindLine(video);
      if (linksLine) sections.push(linksLine);
    } else {
      const watchLine = buildWatchLine(video);
      if (watchLine) sections.push(watchLine);

      const refsLine = buildReferencesLine(video);
      if (refsLine) sections.push(refsLine);
    }
  }

  const summary = video.summary?.trim();
  if (summary) sections.push(`## Summary\n\n${summary}`);

  const notes = video.notes?.trim();
  if (notes) sections.push(`## Notes\n\n${notes}`);

  // Module sections — iterate in stable insertion order, skip empties.
  const moduleData = video.moduleData;
  if (moduleData && typeof moduleData === "object") {
    for (const slug of Object.keys(moduleData)) {
      const block = renderModule(slug, moduleData[slug]).trim();
      if (block) sections.push(block);
    }
  }

  // Top-level legacy `recipe` field — render only if a moduleData.recipe didn't
  // already cover the same ground. Cheap dedupe: skip when moduleData has it.
  if (video.recipe && !(moduleData && "recipe" in moduleData)) {
    const block = renderModule("recipe", video.recipe).trim();
    if (block) sections.push(block);
  }

  const description = video.description?.trim();
  if (description) sections.push(`## Description\n\n${description}`);

  // Transcript can run very long — wrap in a foldable callout so notes stay
  // navigable in Obsidian. Reading view collapses callouts cleanly.
  const transcript = video.transcript?.trim();
  if (transcript) {
    const indented = transcript
      .split(/\r?\n/)
      .map((l) => `> ${l}`)
      .join("\n");
    sections.push(`## Transcript\n\n> [!note]- Transcript\n${indented}`);
  }

  return tidyBlock(sections.join("\n\n")) + "\n";
}

/**
 * Original v1 body kept for users who flip `richRendering` off. Pure text dump,
 * no module logic, with the placeholders the trial guide originally documented.
 */
function buildPlainBody(video: SlimVideo): string {
  const title = video.title?.trim() || "Untitled clip";
  const clippsLink = `${APP_BASE}${video.id}`;
  const source = video.sourceUrl?.trim();
  const sourceLink = source ? ` · [Source](${source})` : "";

  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`[Open in Clipps](${clippsLink})${sourceLink}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(video.summary?.trim() || "_No summary yet._");
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  lines.push(video.notes?.trim() || "_No notes._");
  lines.push("");
  lines.push("## Description");
  lines.push("");
  lines.push(video.description?.trim() || "_No description._");
  lines.push("");
  lines.push("## Transcript");
  lines.push("");
  lines.push(video.transcript?.trim() || "_No transcript._");
  lines.push("");
  return lines.join("\n");
}

function buildMarkdown(
  video: SlimVideo,
  settings: ClippsPluginSettings,
  plan: MirrorPlan = {},
  scope?: SyncScope,
): string {
  const body = settings.richRendering
    ? buildRichBody(video, plan, settings)
    : buildPlainBody(video);
  return `${buildFrontmatter(video, scope)}\n\n${body}`;
}

// Pull a top-level frontmatter scalar out of an existing note. We do this
// manually rather than going through Obsidian's metadata cache so the sync
// works even on the very first run, before the cache has indexed new files.
function readFrontmatterField(content: string, field: string): string | null {
  if (!content.startsWith("---")) return null;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return null;
  const block = content.slice(3, end);
  const lines = block.split(/\r?\n/);
  const prefix = `${field}:`;
  for (const line of lines) {
    if (!line.startsWith(prefix)) continue;
    let raw = line.slice(prefix.length).trim();
    if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
      raw = raw.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    return raw;
  }
  return null;
}

async function ensureFolder(vault: Vault, folderPath: string): Promise<void> {
  const normalized = normalizePath(folderPath);
  const existing = vault.getAbstractFileByPath(normalized);
  if (existing) return;
  await vault.createFolder(normalized);
}

function safeFileName(id: string): string {
  // Firestore IDs are URL-safe but be defensive for any future ID shape.
  return id.replace(/[\\/:*?"<>|]/g, "_");
}

/**
 * Build the user-friendly filename for a synced note. We slugify the title
 * (or fall back to description / "untitled"), truncate to a sensible length,
 * and append a short ID suffix to keep filenames unique across collisions
 * and stable through title edits. The frontmatter's `clipps_id` field is
 * still the canonical identity for sync — the filename is for humans.
 */
function buildFileName(video: SlimVideo): string {
  const titleSource =
    (video.title && video.title.trim()) ||
    (video.description && video.description.trim()) ||
    "untitled";

  const slug = titleSource
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")    // smart quotes → straight
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")              // strip punctuation/emoji
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)
    .replace(/-$/, "")
    || "untitled";

  const idSuffix = safeFileName(video.id).slice(0, 6);
  return `${slug}-${idSuffix}`;
}

function shouldSkipExisting(existingContent: string, video: SlimVideo): boolean {
  const existingId = readFrontmatterField(existingContent, "clipps_id");
  if (existingId !== video.id) return false;
  const existingUpdated = readFrontmatterField(existingContent, "updated") ?? "";
  const incomingUpdated = toIso(video.updatedAt);
  if (!incomingUpdated) return true; // no new info, leave the file alone
  if (!existingUpdated) return false;
  return existingUpdated >= incomingUpdated;
}

export async function syncLibrary(
  app: App,
  settings: ClippsPluginSettings,
): Promise<SyncSummary> {
  new Notice("Clipps: syncing library…");
  const videos = await fetchAllVideos(settings.apiBaseUrl, settings.apiKey);
  return writeVideos(app, settings, videos, {
    folder: settings.targetFolder,
    scope: { kind: "library" },
    // Library sync uses the original migration semantics — orphan cleanup
    // and rename-migration both operate against the whole target folder.
    runOrphanCleanup: true,
    runLegacyRename: true,
  });
}

/**
 * Core writer shared by every sync entry point. Walks the supplied videos,
 * applies mirror, schema-version-rewrite, rename-migration, and orphan
 * cleanup, all routed at the folder boundary the caller specified. The
 * library sync writes into <targetFolder>/ and cleans the whole tree;
 * scoped syncs (brain / list / content-type) write into a subfolder and
 * scope orphan cleanup to that subfolder only.
 */
async function writeVideos(
  app: App,
  settings: ClippsPluginSettings,
  videos: SlimVideo[],
  options: {
    folder: string;
    scope: SyncScope;
    runOrphanCleanup: boolean;
    runLegacyRename: boolean;
    indexHeading?: string;
    indexBody?: string;
  },
): Promise<SyncSummary> {
  const vault = app.vault;
  await ensureFolder(vault, options.folder);

  // _index.md inside each scoped folder — gives the user a friendly anchor
  // page with the original casing, plus the brain/list description if any.
  // Library syncs skip this since the target folder itself is the index.
  if (options.indexHeading) {
    await writeIndexFile(vault, options.folder, options.indexHeading, options.indexBody ?? "");
  }

  const totals = emptyTotals();
  const liveIds = new Set<string>();
  // Accumulator for module slugs seen across the synced batch. After the
  // loop we use this to ensure a Map-of-Content note exists under
  // <targetFolder>/Modules/ for each one — letting users click any module
  // in a note's tag pane and land on a Dataview-driven listing of every
  // entry of that type.
  const presentModuleSlugs = new Set<string>();
  const mirrorActive = anyMirrorEnabled(settings);
  if (mirrorActive) maybeWarnMobile(settings);

  let written = 0;
  let skipped = 0;

  for (const video of videos) {
    if (!video || !video.id) {
      skipped += 1;
      continue;
    }
    const fileBase = buildFileName(video);
    // liveIds is keyed by safe-videoId because that's the filename
    // convention used by the _attachments/{thumbnails,private,videos}/
    // folders the orphan-cleanup pass walks. Markdown files use the
    // friendly slug-based filename; attachments stay videoId-keyed for
    // stability across title edits.
    liveIds.add(safeFileName(video.id));

    // Collect module slugs we'll need MOCs for after the loop. Same shape
    // we use for the `clipps/module/<slug>` tags in buildClippsTags so a
    // user clicking that tag always finds the matching MOC page.
    for (const slug of moduleSlugs(video)) {
      const seg = tagSegment(slug);
      if (seg) presentModuleSlugs.add(seg);
    }

    // Mirror first so the markdown can reference the local path the body
    // builder is about to embed. Errors per asset are swallowed in mirrorOne.
    // NB: mirroring writes to <targetFolder>/_attachments/, NOT into the
    // scope subfolder — attachments are deduped across scopes (a video in
    // two brains still only stores one thumbnail). The body's relative
    // path `_attachments/...` does need to walk back out of the scope
    // folder, so we adjust the embed prefix in localPathFor's caller.
    const plan: MirrorPlan = mirrorActive
      ? await mirrorOne(app, video, settings, totals)
      : {};

    const filePath = normalizePath(`${options.folder}/${fileBase}.md`);
    const markdown = buildMarkdownForFolder(
      video,
      settings,
      plan,
      options.folder,
      options.scope,
    );

    // Migration: rename a legacy <videoId>.md sibling in the SAME folder
    // to the slug-based filename. We only do this when the caller asked
    // for it (library sync) — scoped syncs skip rename-migration because
    // their folder is brand new and won't contain pre-v0.2.0 files.
    let justRenamed = false;
    if (options.runLegacyRename) {
      const legacyPath = normalizePath(
        `${options.folder}/${safeFileName(video.id)}.md`,
      );
      const legacyFile = vault.getAbstractFileByPath(legacyPath);
      if (
        legacyFile instanceof TFile &&
        legacyPath !== filePath &&
        !vault.getAbstractFileByPath(filePath)
      ) {
        try {
          await app.fileManager.renameFile(legacyFile, filePath);
          justRenamed = true;
        } catch {
          // Rename can fail if a file already exists at filePath (race) or
          // adapter rejects — fall through to the existing-file branch below.
        }
      }
    }

    const existing = vault.getAbstractFileByPath(filePath);
    if (existing instanceof TFile) {
      const existingContent = await vault.read(existing);
      // Force a rewrite when:
      //  1. We just migrated this file from a legacy path — the rename
      //     moved bytes but they still have the old schema (no `tags:`,
      //     no `clipps_links` rendering, possibly raw H1 with hashtags).
      //  2. The existing file's `clipps_schema` frontmatter is missing or
      //     older than CURRENT_SCHEMA — means the body shape changed
      //     (new sections, new frontmatter fields) since the file was
      //     last written and we want all notes to converge.
      //  3. The mirror plan (toggling thumbnails/private/video) makes
      //     planChangesBody true.
      const existingSchema = readFrontmatterField(existingContent, "clipps_schema");
      const schemaOutdated = !existingSchema || Number(existingSchema) < CURRENT_SCHEMA;
      if (
        !justRenamed &&
        !schemaOutdated &&
        shouldSkipExisting(existingContent, video) &&
        !planChangesBody(existingContent, plan)
      ) {
        skipped += 1;
        continue;
      }
      await vault.modify(existing, markdown);
      written += 1;
    } else {
      await vault.create(filePath, markdown);
      written += 1;
    }
  }

  if (options.runOrphanCleanup) {
    totals.orphansDeleted = await cleanupOrphans(app, settings, liveIds);
  } else if (settings.cleanupOrphans && options.scope.kind !== "library") {
    // Scoped orphan cleanup: walk the .md files in this scope folder and
    // delete any whose `clipps_id` isn't in the live set we just wrote.
    // Critically, this only touches files inside the scope folder — never
    // the wider Clipps tree. _index.md and non-md files are skipped.
    totals.orphansDeleted += await cleanupScopeFolder(
      app,
      options.folder,
      liveIds,
    );
  }

  // MOCs always live under the user's primary sync folder (settings.targetFolder),
  // not the per-scope subfolder — that way a brain/list/content-type sync still
  // contributes to the same global Modules/ index and one Books.md aggregates
  // across every scope.
  await ensureModuleMocs(app, settings.targetFolder, presentModuleSlugs);

  return { written, skipped, total: videos.length, mirrored: totals };
}

/**
 * Delete .md files inside `folder` whose `clipps_id` frontmatter is not in
 * `liveIds`. Skips `_index.md`. Returns the number of files removed.
 */
async function cleanupScopeFolder(
  app: App,
  folder: string,
  liveIds: Set<string>,
): Promise<number> {
  const adapter = app.vault.adapter;
  const norm = normalizePath(folder);
  let listed: { files: string[]; folders: string[] };
  try {
    listed = await adapter.list(norm);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const file of listed.files) {
    if (!file.endsWith(".md")) continue;
    if (file.endsWith("/_index.md") || file.endsWith("_index.md")) continue;
    try {
      const content = await adapter.read(file);
      const rawId = readFrontmatterField(content, "clipps_id");
      const id = rawId ? safeFileName(rawId) : "";
      if (!id || liveIds.has(id)) continue;
      await adapter.remove(file);
      removed += 1;
    } catch (err) {
      console.warn(
        `Clipps: scoped orphan delete failed for ${file}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return removed;
}

/**
 * Render markdown for a video that will be written into `folder`. Library
 * sync writes directly under `settings.targetFolder` so the existing
 * `_attachments/...` relative path works as-is. Scoped syncs write into
 * `targetFolder/<sub>/<sub>/`, so the embed needs to walk up `../` per
 * extra path segment to reach the shared `_attachments/` folder.
 */
function buildMarkdownForFolder(
  video: SlimVideo,
  settings: ClippsPluginSettings,
  plan: MirrorPlan,
  folder: string,
  scope: SyncScope,
): string {
  const targetSegments = settings.targetFolder.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  const folderSegments = folder.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  // How many `../` are needed to walk back up from `folder` to `targetFolder`?
  let walkUp = 0;
  if (folderSegments.length > targetSegments.length) {
    // folder is targetFolder + N extra segments — walk up N levels.
    walkUp = folderSegments.length - targetSegments.length;
  }
  if (walkUp === 0) {
    return buildMarkdown(video, settings, plan, scope);
  }
  // Patch the plan paths so localPathFor() emits a relative `../_attachments/`.
  // Cheaper than re-implementing the whole body builder.
  const prefix = "../".repeat(walkUp);
  const adjusted: MirrorPlan = {};
  if (plan.thumbnail) adjusted.thumbnail = { ...plan.thumbnail, path: prefixPath(plan.thumbnail.path, prefix, settings.targetFolder) };
  if (plan.privateMedia) adjusted.privateMedia = { ...plan.privateMedia, path: prefixPath(plan.privateMedia.path, prefix, settings.targetFolder) };
  if (plan.videoFile) adjusted.videoFile = { ...plan.videoFile, path: prefixPath(plan.videoFile.path, prefix, settings.targetFolder) };
  return buildMarkdown(video, settings, adjusted, scope);
}

/**
 * `localPathFor` strips the targetFolder prefix and returns whatever
 * remains as a note-relative embed. For scoped folders we want it to
 * emit `../_attachments/...`. We achieve that by rewriting the plan's
 * `path` to start with `<targetFolder>/<prefix>` so the strip in
 * localPathFor still works and the prefix survives.
 */
function prefixPath(path: string, prefix: string, targetFolder: string): string {
  const folder = targetFolder.replace(/^\/+|\/+$/g, "");
  if (!folder) return `${prefix}${path}`;
  if (path.startsWith(`${folder}/`)) {
    const rest = path.slice(folder.length + 1);
    return `${folder}/${prefix}${rest}`;
  }
  return `${prefix}${path}`;
}

/** Sanitize a brain / list name for use as a folder segment. */
function folderSegment(name: string): string {
  if (!name) return "untitled";
  const cleaned = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[‘’“”]/g, "'")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "untitled";
}

/**
 * Write/refresh an `_index.md` inside the scoped folder so the user has a
 * friendly home page with the brain/list/content-type's original casing
 * and description. Idempotent — overwrites on every sync so the description
 * stays current with the source of truth.
 */
async function writeIndexFile(
  vault: Vault,
  folder: string,
  heading: string,
  body: string,
): Promise<void> {
  const path = normalizePath(`${folder}/_index.md`);
  const existing = vault.getAbstractFileByPath(path);
  const lines: string[] = [`# ${heading}`];
  const trimmed = body.trim();
  if (trimmed) {
    lines.push("");
    lines.push(trimmed);
  }
  const content = `${lines.join("\n")}\n`;
  if (existing instanceof TFile) {
    await vault.modify(existing, content);
  } else {
    await vault.create(path, content);
  }
}

/**
 * Sync a single brain into <targetFolder>/Brains/<sanitized-name>/.
 * The brain's full export is fetched in one call, so each video already
 * has the same SlimVideo shape /videos/all returns (clipps_links etc.).
 * Orphan cleanup is scoped to the brain folder — videos removed from the
 * brain disappear from the local folder, but never touch siblings.
 */
export async function syncBrain(
  app: App,
  settings: ClippsPluginSettings,
  brainId: string,
  brainName: string,
): Promise<SyncSummary> {
  new Notice(`Clipps: syncing brain "${brainName}"…`);
  const data = await fetchBrainExport(settings.apiBaseUrl, settings.apiKey, brainId);
  const folder = `${settings.targetFolder}/Brains/${folderSegment(brainName)}`;
  const heading = data.brain?.name || brainName || "Untitled brain";
  const description = data.brain?.description || "";
  return writeVideos(app, settings, data.videos, {
    folder,
    scope: { kind: "brain", id: brainId, name: heading },
    // Scoped: writeVideos handles per-folder orphan cleanup itself.
    runOrphanCleanup: false,
    runLegacyRename: false,
    indexHeading: heading,
    indexBody: description,
  });
}

/**
 * Sync a single list into <targetFolder>/Lists/<sanitized-name>/.
 * Same pattern as syncBrain — see comments there.
 */
export async function syncList(
  app: App,
  settings: ClippsPluginSettings,
  listId: string,
  listName: string,
): Promise<SyncSummary> {
  new Notice(`Clipps: syncing list "${listName}"…`);
  const data = await fetchListExport(settings.apiBaseUrl, settings.apiKey, listId);
  const folder = `${settings.targetFolder}/Lists/${folderSegment(listName)}`;
  const heading = data.list?.name || listName || "Untitled list";
  const description = data.list?.description || "";
  return writeVideos(app, settings, data.videos, {
    folder,
    scope: { kind: "list", id: listId, name: heading },
    runOrphanCleanup: false,
    runLegacyRename: false,
    indexHeading: heading,
    indexBody: description,
  });
}

/**
 * Sync every video in the user's library that has populated moduleData
 * for the given slug, into <targetFolder>/<slug>/. Uses /videos/all to
 * stay consistent with the rest of the plugin's data path.
 */
export async function syncContentType(
  app: App,
  settings: ClippsPluginSettings,
  slug: string,
): Promise<SyncSummary> {
  if (!slug) throw new Error("Clipps: a content-type slug is required.");
  new Notice(`Clipps: syncing content type "${slug}"…`);
  const all = await fetchAllVideos(settings.apiBaseUrl, settings.apiKey);
  const filtered = all.filter((v) => moduleSlugs(v).includes(slug));
  const folder = `${settings.targetFolder}/${folderSegment(slug)}`;
  const heading = slug;
  const description = `Auto-synced view of every video in your library with populated \`${slug}\` module data.`;
  return writeVideos(app, settings, filtered, {
    folder,
    scope: { kind: "content-type", slug, name: slug },
    runOrphanCleanup: false,
    runLegacyRename: false,
    indexHeading: heading,
    indexBody: description,
  });
}

/**
 * Scan all videos for which module slugs have populated data. Used by the
 * "Sync a content type" picker so we only show slugs the user actually
 * has notes under. Returns slug + count, sorted by descending count.
 */
export async function listContentTypes(
  settings: ClippsPluginSettings,
): Promise<Array<{ slug: string; count: number }>> {
  const all = await fetchAllVideos(settings.apiBaseUrl, settings.apiKey);
  const counts = new Map<string, number>();
  for (const video of all) {
    for (const slug of moduleSlugs(video)) {
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([slug, count]) => ({ slug, count }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Detect when a previously-synced note needs a rewrite because the user
 * just enabled (or disabled) a mirror toggle. Cheap heuristic: if the plan
 * has a local path and the current body still embeds a remote URL, we
 * must rewrite. Likewise, if the plan is empty but the body has a
 * `_attachments/` reference, the user disabled a toggle and wants the
 * remote URL back.
 */
function planChangesBody(existingContent: string, plan: MirrorPlan): boolean {
  const wantsLocalThumb = !!plan.thumbnail;
  const hasLocalRef = /_attachments\//.test(existingContent);
  if (wantsLocalThumb && !hasLocalRef) return true;
  if (!wantsLocalThumb && !plan.privateMedia && !plan.videoFile && hasLocalRef) {
    return true;
  }
  return false;
}

// Exports kept for any test / introspection harness — not used by main.ts.
export {
  buildMarkdown,
  buildPlainBody,
  buildRichBody,
  buildFrontmatter,
  APP_BASE,
  APP_LEGACY_BASE,
};
