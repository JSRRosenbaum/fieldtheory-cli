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
||||||| parent of 4498b85 (docs: refresh hn sync guidance)
- `ft hn sync --username <user>` always syncs favorites. HN favorites are public, so no cookie is required for that part.
- Upvoted stories require authentication. The CLI looks for the HN `user` cookie in Firefox first.
=======
>>>>>>> 4498b85 (docs: refresh hn sync guidance)
- If Firefox is not available or does not have a logged-in HN session, pass the cookie explicitly with `--cookie`.
- If no cookie is available, sync still succeeds but skips upvoted stories.

HN commands:

| Command | Description |
|---------|-------------|
| `ft hn sync [--username <user>]` | Sync HN favorites and, when authenticated, upvoted stories |
| `ft hn search <query>` | Full-text search synced HN stories |
| `ft hn list` | List synced HN stories |
| `ft hn stats` | Show HN story, author, host, and scoring stats |
| `ft hn classify` | Classify synced HN stories |
| `ft hn categories` | Show HN category distribution |
| `ft hn domains` | Show HN domain distribution |
| `ft hn md` | Export HN stories as markdown |
| `ft hn path` | Print the HN data directory |

### Reddit saved items

Use the `reddit` namespace to sync and query your Reddit saved posts/comments locally:

```bash
# Sync from your Firefox Reddit session (auto-detect tries standard Firefox roots first)
ft reddit sync

# If auto-detect picks the wrong Firefox profile, point to it explicitly
ft reddit sync --firefox-profile-dir ~/.config/mozilla/firefox/i1ucz7y0.default-release

# Or sync with an explicit cookie header
ft reddit sync --cookie 'token_v2=...; reddit_session=...; loid=...'

# Check local Reddit sync state
ft reddit status

# Search and explore your synced Reddit data
ft reddit search "distributed systems"
ft reddit list --limit 10
ft reddit stats
ft reddit classify
ft reddit categories
ft reddit domains
ft reddit md
ft reddit path
```

Reddit auth and storage notes:

- `ft reddit sync` fetches saved items from `https://old.reddit.com/user/me/saved/.json` and follows Reddit's redirect to `/user/<username>/saved/.json` automatically.
- By default, `ft reddit sync` reads cookies from Firefox. Auto-detect now checks the standard Firefox roots on Linux/macOS/Windows and prefers install-default/default-release profiles when available.
- If auto-detect still misses the right profile, pass `--firefox-profile-dir <path>` explicitly. On this machine, the practical Linux path is typically under `~/.config/mozilla/firefox/...`.
- Firefox cookie extraction looks for `token_v2`, `reddit_session`, `loid`, `session_tracker`, `csv`, and `over18`.
- The important auth nuance is that Reddit often needs `reddit_session` in addition to `token_v2`; a bare `token_v2` may be insufficient.
- `--cookie` accepts either a full cookie header or a raw `token_v2` value as shorthand, but the full cookie header is the safest choice.
- `ft reddit status` shows the Reddit data dir, cache/index/meta files, last sync if known, saved item counts if known, and the expected auth flow.
- Reddit data defaults to `FT_DATA_DIR/reddit`.
- Override just the Reddit location with `FT_REDDIT_DATA_DIR`, or with the legacy standalone override `FREDDIT_DATA_DIR`.

Reddit commands:

| Command | Description |
|---------|-------------|
| `ft reddit sync` | Sync Reddit saved posts/comments from Firefox or an explicit cookie header |
| `ft reddit status` | Show Reddit sync status, files, counts, and auth expectations |
| `ft reddit search <query>` | Full-text search Reddit saved items |
| `ft reddit list` | List saved items with optional filters |
| `ft reddit stats` | Show Reddit hosts, subreddits, score averages, and date range |
| `ft reddit classify` | Classify saved items by category and domain using LLM |
| `ft reddit categories` | Show Reddit category distribution |
| `ft reddit domains` | Show Reddit domain distribution |
| `ft reddit md` | Export Reddit saved items as markdown notes |
| `ft reddit path` | Print the Reddit data directory |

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
  reddit/                 # Reddit saved items data (ft reddit ...)
    saved-items.jsonl     # raw Reddit saved items cache
    saved-items.db        # SQLite index for Reddit saved items
    saved-items-meta.json # last Reddit sync metadata
    md/                   # markdown export for ft reddit md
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

Reddit data defaults to `FT_DATA_DIR/reddit`. Override just the Reddit location with `FT_REDDIT_DATA_DIR`, or with the legacy `FREDDIT_DATA_DIR` override:

```bash
export FT_REDDIT_DATA_DIR=/path/to/reddit-data
# legacy name still supported
export FREDDIT_DATA_DIR=/path/to/reddit-data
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
