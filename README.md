# Field Theory CLI

Sync and store locally all of your X/Twitter bookmarks. Search, classify, and make them available to Claude Code, Codex, or any agent with shell access.

Free and open source. Designed for Mac.

## Install

```bash
npm install -g fieldtheory
```

Requires Node.js 20+. Chrome recommended for session sync; OAuth available for all platforms.

## Quick start

```bash
# 1. Sync your bookmarks (needs Chrome logged into X)
ft sync

# 2. Search them
ft search "distributed systems"

# 3. Explore
ft viz
ft categories
ft stats
```

On first run, `ft sync` extracts your X session from Chrome and downloads your bookmarks into `~/.ft-bookmarks/`.

## Commands

### Sync

| Command | Description |
|---------|-------------|
| `ft sync` | Download and sync bookmarks (no API required) |
| `ft sync --rebuild` | Full re-crawl of all bookmarks |
| `ft sync --continue` | Resume an interrupted sync from the saved cursor |
| `ft sync --gaps` | Backfill quoted tweets, expand truncated articles, enrich linked article content |
| `ft sync --folders` | Also sync X bookmark folder tags (read-only mirror of X state) |
| `ft sync --folder <name>` | Sync a single folder by name (exact or unambiguous prefix) |
| `ft sync --classify` | Sync then classify new bookmarks with LLM |
| `ft sync --api` | Sync via OAuth API (cross-platform) |
| `ft auth` | Set up OAuth for API-based sync (optional) |

### Search and browse

| Command | Description |
|---------|-------------|
| `ft search <query>` | Full-text search with BM25 ranking |
| `ft list` | Filter by author, date, category, domain, or folder |
| `ft list --folder <name>` | Show bookmarks in an X bookmark folder |
| `ft show <id>` | Show one bookmark in detail |
| `ft sample <category>` | Random sample from a category |
| `ft stats` | Top authors, languages, date range |
| `ft viz` | Terminal dashboard with sparklines, categories, and domains |
| `ft categories` | Show category distribution |
| `ft domains` | Subject domain distribution |
| `ft folders` | Show X bookmark folder distribution (requires `ft sync --folders` first) |

### Classification

| Command | Description |
|---------|-------------|
| `ft classify` | Classify by category and domain using LLM |
| `ft classify --regex` | Classify by category using simple regex |
| `ft classify-domains` | Classify by subject domain only (LLM) |
| `ft model` | View or change the default LLM engine |

### Knowledge base

| Command | Description |
|---------|-------------|
| `ft md` | Export bookmarks as individual markdown files |
| `ft wiki` | Compile a Karpathy-style interlinked knowledge base |
| `ft ask <question>` | Ask questions against the knowledge base |
| `ft ask <question> --save` | Ask and save the answer as a concept page |
| `ft lint` | Health-check the wiki for broken links and missing pages |
| `ft lint --fix` | Auto-fix fixable wiki issues |

### Agent integration

| Command | Description |
|---------|-------------|
| `ft skill install` | Install `/fieldtheory` skill for Claude Code and Codex |
| `ft skill show` | Print skill content to stdout |
| `ft skill uninstall` | Remove installed skill files |

### Utilities

| Command | Description |
|---------|-------------|
| `ft index` | Rebuild search index from JSONL cache (preserves classifications) |
| `ft fetch-media` | Download media assets (static images only) |
| `ft status` | Show sync status and data location |
| `ft path` | Print data directory path |

### Hacker News (HN)

Use the `hn` namespace to sync and query your Hacker News activity locally:

```bash
# Sync public favorites, plus upvoted stories when auth is available
ft hn sync

# Or pass your HN username explicitly
ft hn sync --username <user>

# Search and explore your synced HN data
ft hn search "sqlite wasm"
ft hn list
ft hn stats
ft hn classify
ft hn categories
ft hn domains
ft hn md
ft hn path
```

Auth behavior:

- `ft hn sync` always syncs favorites. HN favorites are public, so no cookie is required for that part.
- If Firefox has an active HN session, the CLI infers your HN username from the HN `user` cookie and also uses that cookie for best-effort upvoted sync.
- `--username <user>` remains available as an explicit override.
<<<<<<< HEAD
- If Firefox uses a non-default profile, pass `--firefox-profile-dir <path>` so HN cookie lookup matches the rest of the app's browser-driven UX.
||||||| parent of 20c6e38 (docs: refresh hn sync guidance)
- `ft hn sync --username <user>` always syncs favorites. HN favorites are public, so no cookie is required for that part.
- Upvoted stories require authentication. The CLI looks for the HN `user` cookie in Firefox first.
=======
>>>>>>> 20c6e38 (docs: refresh hn sync guidance)
- If Firefox is not available or does not have a logged-in HN session, pass the cookie explicitly with `--cookie`.
- If no cookie is available, sync still succeeds but skips upvoted stories.

HN commands:

| Command | Description |
|---------|-------------|
| `ft hn sync [--username <user>]` | Sync HN favorites and, when authenticated, upvoted stories |
<<<<<<< HEAD
| `ft hn status` | Show HN sync status, data files, counts, and auth caveats |
||||||| parent of 20c6e38 (docs: refresh hn sync guidance)
| `ft hn sync --username <user>` | Sync HN favorites and, when authenticated, upvoted stories |
=======
>>>>>>> 20c6e38 (docs: refresh hn sync guidance)
| `ft hn search <query>` | Full-text search synced HN stories |
| `ft hn list` | List synced HN stories |
| `ft hn stats` | Show HN story, author, host, and scoring stats |
| `ft hn classify` | Classify synced HN stories |
| `ft hn categories` | Show HN category distribution |
| `ft hn domains` | Show HN domain distribution |
| `ft hn md` | Export HN stories as markdown |
| `ft hn path` | Print the HN data directory |

### GitHub Stars

Use the `gh-stars` namespace to sync and query your GitHub stars locally:

```bash
# Sync your starred repos (requires `gh auth`)
ft gh-stars sync

# Enrich with README text and language data
ft gh-stars fetch-readmes

# Search and explore
ft gh-stars search "terminal ui"
ft gh-stars list
ft gh-stars show owner/repo
ft gh-stars stats
ft gh-stars classify
ft gh-stars categories
ft gh-stars domains
ft gh-stars md
ft gh-stars path
ft gh-stars status
```

Stars requirements and behavior:

- `gh` must be installed and authenticated (`gh auth status`). `ft gh-stars status` reports whether `gh` is authenticated, unauthenticated, or missing.
- `ft gh-stars sync` uses `gh api user/starred --paginate` to mirror your current GitHub stars into a local cache (`stars.jsonl`) and search index (`stars.db`).
- `ft gh-stars fetch-readmes` uses `gh api` to fetch each repo README plus GitHub language data.
- `ft gh-stars classify` uses the same local LLM CLI flow as bookmarks/HN classification (`claude` or `codex`).

Stars commands:

| Command | Description |
|---------|-------------|
| `ft gh-stars sync` | Sync your GitHub stars into the local Stars cache and index |
| `ft gh-stars fetch-readmes` | Fetch README text and language data for synced stars |
| `ft gh-stars classify` | Classify starred repos by category and domain |
| `ft gh-stars search <query>` | Full-text search starred repos |
| `ft gh-stars list` | List starred repos with filters |
| `ft gh-stars show <repo>` | Show one starred repo in detail |
| `ft gh-stars stats` | Show aggregate repo, language, topic, and classification stats |
| `ft gh-stars categories` | Show Stars category distribution |
| `ft gh-stars domains` | Show Stars domain distribution |
| `ft gh-stars md` | Export starred repos as markdown notes |
| `ft gh-stars path` | Print the Stars data directory |
| `ft gh-stars status` | Show Stars data, cache/index paths, sync totals, and `gh` auth state |

### Browser bookmarks (`ft web`)

Use the `web` namespace to mirror local browser bookmarks into a separate Web cache and search index:

```bash
# Sync Chrome-family + Firefox bookmarks into the Web namespace
ft web sync

# Search and explore
ft web search "distributed systems"
ft web list --limit 20
ft web show <id>
ft web stats
ft web categories
ft web domains
ft web classify
ft web md
ft web path
ft web status
```

Advanced workflow:

```bash
# Fetch page text for synced bookmarks (requires lightpanda on PATH)
ft web fetch-pages --limit 10

# Try Wayback recovery for bookmarks whose live fetch failed
ft web fetch-wayback --limit 10

# Mark low-value bookmarks, inspect cleanup suggestions, export reorganized HTML
ft web prune
ft web simplify
ft web export --output /tmp/bookmarks-reorganized.html
```

Web requirements and behavior:

- `ft web sync` reads local Chrome-family `Bookmarks` JSON plus Firefox `places.sqlite`, deduplicates by canonical URL, and writes a separate cache (`bookmarks.jsonl`) and search index (`bookmarks.db`) under `FT_DATA_DIR/web`.
- `ft web classify` and `ft web classify-domains` reuse the same local LLM CLI flow as bookmarks/HN/Stars (`claude` or `codex`).
- `ft web fetch-pages` and `ft web fetch-wayback` require the `lightpanda` binary as an optional runtime dependency. Install it separately and ensure it is on `PATH`, or point `FT_WEB_LIGHTPANDA_BIN` (legacy `FB_LIGHTPANDA_BIN`) at the binary. `ft web status` reports whether Lightpanda is available.
- `ft web fetch-wayback` is best-effort: it only recovers bookmarks when the Wayback Machine has a usable snapshot.

Web commands:

| Command | Description |
|---------|-------------|
| `ft web sync` | Sync browser bookmarks into the local Web cache and index |
| `ft web search <query>` | Full-text search synced browser bookmarks |
| `ft web list` | List browser bookmarks with filters |
| `ft web show <id>` | Show one browser bookmark in detail |
| `ft web stats` | Show aggregate browser bookmark stats |
| `ft web categories` | Show Web category distribution |
| `ft web domains` | Show Web domain distribution |
| `ft web sample <category>` | Sample browser bookmarks from a category |
| `ft web classify` | Classify browser bookmarks by category and domain |
| `ft web classify-domains` | Classify browser bookmarks by subject domain only |
| `ft web md` | Export browser bookmarks as markdown notes |
| `ft web fetch-pages` | Fetch bookmark page content with Lightpanda |
| `ft web fetch-wayback` | Recover failed bookmarks from the Wayback Machine |
| `ft web prune` | Mark low-value browser bookmarks |
| `ft web simplify` | Analyze duplicates, dead links, low-value items, and taxonomy ideas |
| `ft web export` | Export reorganized browser bookmarks as Netscape HTML |
| `ft web path` | Print the Web data directory |
| `ft web status` | Show Web data, cache/index paths, sync totals, and Lightpanda availability |

## Agent integration

Install the `/fieldtheory` skill so your agent automatically searches your bookmarks when relevant:

```bash
ft skill install     # Auto-detects Claude Code and Codex
```

Then ask your agent:

> "What have I bookmarked about cancer research in the last three years and how has it progressed?"

> "I bookmarked a number of new open source AI memory tools. Pick the best one and figure out how to incorporate it in this repo."

> "Every day please sync any new X bookmarks using the Field Theory CLI."

Works with Claude Code, Codex, or any agent with shell access.

## Scheduling

```bash
# Sync every morning at 7am
0 7 * * * ft sync

# Sync and classify every morning
0 7 * * * ft sync --classify
```

## Data

All data is stored locally at `~/.ft-bookmarks/`:

```
~/.ft-bookmarks/
  bookmarks.jsonl         # raw bookmark cache (one per line)
  bookmarks.db            # SQLite FTS5 search index
  bookmarks-meta.json     # sync metadata
  oauth-token.json        # OAuth token (if using API mode, chmod 600)
  md/                     # markdown knowledge base (ft wiki / ft md)
  hn/                     # Hacker News data (ft hn ...)
    stories.jsonl         # raw HN story cache
    stories.db            # SQLite index for HN stories
    md/                   # markdown export for ft hn md
  stars/                  # GitHub Stars data (ft gh-stars ...)
    stars.jsonl           # raw GitHub stars cache file
    stars.db              # SQLite search index for starred repos
    stars-meta.json       # last sync metadata
    md/                   # markdown export for ft gh-stars md
  web/                    # Browser bookmark data (ft web ...)
    bookmarks.jsonl       # raw browser bookmark cache file
    bookmarks.db          # SQLite search index for browser bookmarks
    bookmarks-meta.json   # last web sync metadata
    md/                   # markdown export for ft web md
```

Override the location with `FT_DATA_DIR`:

```bash
export FT_DATA_DIR=/path/to/custom/dir
```

HN data defaults to `FT_DATA_DIR/hn`. Override just the HN location with `FT_HN_DATA_DIR`, or with the legacy `FHN_DATA_DIR` override:

```bash
export FT_HN_DATA_DIR=/path/to/hn-data
# legacy name still supported
export FHN_DATA_DIR=/path/to/hn-data
```

Stars data defaults to `FT_DATA_DIR/stars`. Override just the Stars location with `FT_STARS_DATA_DIR`, or with the legacy `FSTAR_DATA_DIR` override:

```bash
export FT_STARS_DATA_DIR=/path/to/stars-data
# legacy name still supported
export FSTAR_DATA_DIR=/path/to/stars-data
```

Web data defaults to `FT_DATA_DIR/web`. Override just the Web location with `FT_WEB_DATA_DIR`, or with the legacy `FB_DATA_DIR` override:

```bash
export FT_WEB_DATA_DIR=/path/to/web-data
# legacy name still supported
export FB_DATA_DIR=/path/to/web-data
```

To remove all data: `rm -rf ~/.ft-bookmarks`

## Categories

| Category | What it catches |
|----------|----------------|
| **tool** | GitHub repos, CLI tools, npm packages, open-source projects |
| **security** | CVEs, vulnerabilities, exploits, supply chain |
| **technique** | Tutorials, demos, code patterns, "how I built X" |
| **launch** | Product launches, announcements, "just shipped" |
| **research** | ArXiv papers, studies, academic findings |
| **opinion** | Takes, analysis, commentary, threads |
| **commerce** | Products, shopping, physical goods |

Use `ft classify` for LLM-powered classification that catches what regex misses.

## Platform support

| Feature | macOS | Linux | Windows |
|---------|-------|-------|---------|
| Session sync (`ft sync`) | Chrome, Chromium, Brave, Helium, Comet, Firefox | Chrome, Chromium, Brave, Firefox | Chrome, Chromium, Brave, Firefox |
| OAuth API sync (`ft sync --api`) | Yes | Yes | Yes |
| Search, list, classify, viz, wiki | Yes | Yes | Yes |

Session sync extracts cookies from your browser's local database. Use `ft sync --browser <name>` to pick a browser. On Windows, Firefox requires Node.js 22.5+ or `sqlite3` on PATH. For unsupported browsers or platforms, use `ft auth` + `ft sync --api`.

## Security

**Your data stays local.** No telemetry, no analytics, nothing phoned home. The CLI only makes network requests to X's API during sync.

**Chrome session sync** reads cookies from Chrome's local database, uses them for the sync request, and discards them. Cookies are never stored separately.

**OAuth tokens** are stored with `chmod 600` (owner-only). Treat `~/.ft-bookmarks/oauth-token.json` like a password.

**The default sync uses X's internal GraphQL API**, the same API that x.com uses in your browser. For the official v2 API, use `ft auth` + `ft sync --api`.

## License

MIT — [fieldtheory.dev/cli](https://fieldtheory.dev/cli)

## Star History

<a href="https://www.star-history.com/?repos=afar1%2Ffieldtheory-cli&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=afar1/fieldtheory-cli&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=afar1/fieldtheory-cli&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=afar1/fieldtheory-cli&type=date&legend=top-left" />
 </picture>
</a>
