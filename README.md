# Clipps for Obsidian

Sync your [Clipps](https://clippsapp.com) library into your Obsidian vault as markdown notes.

## Features

- Pulls every video from your Clipps library in one request
- Writes one markdown file per clip with full frontmatter (title, source, platform, uploader, topics, status, timestamps)
- Body sections for Summary, Notes, Description, and Transcript
- Skips notes that haven't changed since the last sync, so manual edits to unchanged clips are preserved
- Test-connection button confirms your API key works before you sync
- Single command "Clipps: Sync library" plus a ribbon icon

## Install (manual, until the plugin is in the community store)

1. Build this package: `npm install && npm run build`
2. Copy `manifest.json`, `main.js`, and `versions.json` into `<your-vault>/.obsidian/plugins/clipps/`
3. In Obsidian, enable Community plugins, then enable "Clipps"
4. Open Settings → Clipps and paste your API key

## Configuration

| Setting | Default | Notes |
| --- | --- | --- |
| API base URL | `https://us-central1-vidbrain-app.cloudfunctions.net` | Leave on default unless you're pointing at a self-hosted backend |
| API key | _empty_ | Generate at `app.clippsapp.com → Settings → API keys` |
| Target folder | `Clipps` | Vault-relative folder, created on first sync |

## Development

```
npm install
npm run dev      # esbuild watch mode, rebuilds main.js on change
npm run build    # production bundle
npm run typecheck
```

The bundle output `main.js` is gitignored.

## Changelog

### 0.2.0

- New "Storage" section in settings with four toggles, all off by default:
  - **Mirror thumbnails:** downloads each video's thumbnail into `<targetFolder>/_attachments/thumbnails/<videoId>.jpg` and rewrites the markdown to embed the local file instead of the Cloud Storage URL.
  - **Mirror private media:** downloads voice notes, PDFs, screenshots, and user-uploaded mp4s into `<targetFolder>/_attachments/private/<videoId>.<ext>`. These uploads are the user's only copy in Clipps; this gives an offline backup.
  - **Mirror original video files:** downloads the source mp4 (TikTok / YouTube grabs / etc.) into `<targetFolder>/_attachments/videos/<videoId>.mp4`. Off by default, can add gigabytes to a vault.
  - **Clean up orphaned attachments:** on by default. After each sync, removes attachments whose video has been deleted from Clipps.
- Mobile (iOS / Android) defaults all mirror toggles to off, regardless of the desktop default, and shows a banner warning about storage and battery limits. The user can still flip them on manually.
- Network downloads use Obsidian's `requestUrl`, file IO uses `app.vault.adapter`, so the same code path runs on mobile and desktop with no Node imports.
- Re-download is throttled. Files newer than 7 days are reused without re-fetching.
- Markdown body switches embed syntax based on what was mirrored: thumbnails as `![](_attachments/thumbnails/<id>.jpg)`, voice memos as inline audio embeds, PDFs as `[Open PDF](...)`, original videos as a `<video controls>` element.

### 1.0.0

- Initial release. Pulls the full Clipps library, writes one markdown note per video, with module-aware rich body rendering (recipe, movie, tv, anime, manga, book, music, sneakers, tutorial, ai, reference, plus a generic fallback). Toggle "Rich rendering" off to fall back to a plain Summary / Notes / Description / Transcript dump.

## License

MIT
