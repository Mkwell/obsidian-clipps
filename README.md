# Clipps for Obsidian

Sync your [Clipps](https://clippsapp.com) library into your Obsidian vault as rich markdown.

Save a TikTok, YouTube, Instagram, Twitter, or webpage to Clipps from your phone or laptop. The plugin pulls every save into your vault as a markdown note with frontmatter, cover art, watch and reference links, and the full transcript when one exists.

## Features

- Per-clip markdown notes with rich frontmatter (title, source, platform, uploader, topics, status, timestamps, schema version)
- Module-aware body sections for movies, TV, anime, manga, books, recipes, music, sneakers, tutorials, AI tools, references
- Cover art and per-entry links rendered for media modules: Where to Watch, Buy/Read, Listen, Retailers, plus references like Goodreads, IMDB, MAL
- Namespaced tags: `clipps/`, `clipps/topic/<topic>`, `clipps/platform/<platform>`, `clipps/module/<slug>`
- Auto-generated MOC notes at `<your folder>/Modules/Books.md`, `Movies.md`, `Recipes.md`, etc., with Dataview queries that list every saved item by module
- Four sync scopes: full library, by Brain, by List, by content type
- Save URL command: highlight a URL in any note, run "Clipps: Save this URL", it goes to your Clipps library
- Search command: search your library live from inside Obsidian, click a result to open the local note
- Brain chat command: pick a Brain, get a multi-turn AI chat with citations rendered as wikilinks to the local notes
- Mirror media toggle: optionally cache thumbnails, voice notes, PDFs, screenshots, and original video files into the vault
- Schema versioning + safe rewrites: re-syncing only rewrites notes where Clipps has fresher data, your manual edits stay

## Install

### Via BRAT (recommended while the plugin is in beta)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) from Obsidian's Community Plugins
2. Open BRAT settings, click **Add Beta plugin**, paste `Mkwell/obsidian-clipps`
3. Enable Clipps in Community Plugins
4. Open Settings → Clipps and paste your API key (generate one at [app.clippsapp.com](https://app.clippsapp.com) → Settings → Developer)

BRAT keeps the plugin auto-updated as new releases ship.

### Manual install

1. Grab `main.js`, `manifest.json`, `versions.json` from the [latest release](https://github.com/Mkwell/obsidian-clipps/releases)
2. Drop them into `<your-vault>/.obsidian/plugins/clipps/` (create the `clipps` folder)
3. Restart Obsidian, enable Community Plugins, enable Clipps
4. Settings → Clipps, paste your API key

### Community Plugins

Pending review by the Obsidian team. Use BRAT in the meantime.

## Authenticate

Two ways:

- **Auto detect**: if you've run `clipps login` via the [Clipps CLI](https://www.npmjs.com/package/clippsapp), the plugin reads `~/.config/clipps/auth.json` automatically on desktop. Click **Reload from auth.json** in plugin settings.
- **Paste an API key**: generate one at app.clippsapp.com → Settings → Developer, paste it into plugin settings.

## Sync

Open the command palette (`Cmd+P` / `Ctrl+P`) and run any of:

- `Clipps: Sync from Clipps` (full library)
- `Clipps: Sync a specific Brain`
- `Clipps: Sync a specific List`
- `Clipps: Sync by content type`
- `Clipps: Save this URL` (sends the URL on the active line to your Clipps library)
- `Clipps: Search library` (live search modal)
- `Clipps: Ask my brain...` (multi-turn brain chat with citations)

Or click the Clipps ribbon icon for the default full-library sync.

## What gets synced

Every save becomes one markdown file under your target folder:

```markdown
---
title: "15-Minute Crispy Chickpea Bowls"
source: https://www.tiktok.com/@anna/video/7299...
platform: tiktok
module: recipe
topics: [vegetarian, weeknight, chickpeas]
servings: 2
clipps_id: abc123
clipps_schema: 5
tags: [clipps, clipps/module/recipe, clipps/platform/tiktok, clipps/topic/vegetarian]
created: 2026-04-11T18:42:00Z
updated: 2026-04-22T09:15:00Z
---

# 15-Minute Crispy Chickpea Bowls

![cover|180](https://...thumb.jpg)

## Summary
Sheet pan chickpeas with smoked paprika, served over greens with a tahini lemon dressing.

## Ingredients
- 1 can chickpeas, drained
- 2 tbsp olive oil
- 1 tsp smoked paprika
...

## Source
- [Open on TikTok](https://...)
- [View in Clipps](https://app.clippsapp.com/v/abc123)
```

## Storage settings

All four storage toggles are off by default. Flip on what you want, with the size warnings in mind:

| Setting | What it does | Note |
| --- | --- | --- |
| Mirror thumbnails | Downloads each clip's thumbnail to `_attachments/thumbnails/` | Small, usually a few MB |
| Mirror private media | Downloads voice notes, PDFs, screenshots into `_attachments/private/` | Your only copy in Clipps, useful as backup |
| Mirror original video files | Downloads source mp4s into `_attachments/videos/` for videos you uploaded directly | Public-source videos (TikTok, YouTube, Instagram, Reddit, Twitter) are not retained after analysis, so this toggle skips them. Effective only for your own uploaded mp4s |
| Clean up orphaned attachments | Removes attachments after their video is deleted from Clipps | On by default |

Mobile defaults all mirrors off regardless.

## Development

```
npm install
npm run dev      # esbuild watch mode
npm run build    # production bundle
npm run typecheck
```

The bundle output `main.js` is committed for release. Manual installs read it directly.

## Changelog

See [GitHub Releases](https://github.com/Mkwell/obsidian-clipps/releases) for per-version notes.

## License

MIT
