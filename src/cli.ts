#!/usr/bin/env node
import { Command, Option } from 'commander';
import { syncTwitterBookmarks } from './bookmarks.js';
import { getBookmarkStatusView, formatBookmarkStatus } from './bookmarks-service.js';
import { runTwitterOAuthFlow } from './xauth.js';
import { syncBookmarksGraphQL, syncGaps, syncBookmarkFolders } from './graphql-bookmarks.js';
import type { SyncProgress, GapFillProgress, FolderSyncProgress } from './graphql-bookmarks.js';
import type { BookmarkFolder } from './types.js';
import { fetchBookmarkMediaBatch } from './bookmark-media.js';
import {
  buildIndex,
  searchBookmarks,
  formatSearchResults,
  getStats,
  classifyAndRebuild,
  getCategoryCounts,
  sampleByCategory,
  getDomainCounts,
  getFolderCounts,
  listBookmarks,
  getBookmarkById,
} from './bookmarks-db.js';
import { formatClassificationSummary } from './bookmark-classify.js';
import { classifyWithLlm, classifyDomainsWithLlm } from './bookmark-classify-llm.js';
import { resolveEngine, detectAvailableEngines, hasCommandOnPath } from './engine.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { compileMd } from './md.js';
import { cleanWikiFences } from './md-fence.js';
import { askMd } from './md-ask.js';
import { lintMd, fixLintIssues } from './md-lint.js';
import { exportBookmarks } from './md-export.js';
import { renderViz } from './bookmarks-viz.js';
import { listBrowserIds } from './browsers.js';
import { dataDir, ensureDataDir, isFirstRun, twitterBookmarksIndexPath, twitterBackfillStatePath, mdDir } from './paths.js';
import { PromptCancelledError, promptText } from './prompt.js';
import { skillWithFrontmatter, installSkill, uninstallSkill } from './skill.js';
import { syncHn } from './hn-sync.js';
import {
  getHnStats,
  searchHnStories,
  listHnStories,
  getHnCategoryCounts,
  getHnDomainCounts,
} from './hn-db.js';
import { exportHnMd } from './hn-md-export.js';
import { hnDataDir, storiesIndexPath } from './hn-paths.js';
import { classifyHnCategoriesWithLlm, classifyHnDomainsWithLlm } from './hn-classify-llm.js';
import { getHnStatusView, formatHnStatus } from './hn-status.js';
import { syncStars } from './stars-sync.js';
import { fetchStarsReadmes } from './stars-fetch-readmes.js';
import { classifyStarsCategoriesWithLlm, classifyStarsDomainsWithLlm } from './stars-classify-llm.js';
import {
  buildStarsIndex,
  searchStars,
  listStars,
  getStarById,
  getStarsStats,
  getStarsCategoryCounts,
  getStarsDomainCounts,
} from './stars-db.js';
import { exportStarsMd } from './stars-md-export.js';
import { starsDataDir, starsCachePath, starsIndexPath, starsMetaPath, starsMdDir } from './stars-paths.js';
import { webDataDir, bookmarksCachePath, bookmarksIndexPath, bookmarksMetaPath, webMdDir } from './web-paths.js';
import { syncWebBookmarks } from './web-sync.js';
import {
  buildWebIndex,
  searchWebBookmarks,
  listWebBookmarks,
  getWebBookmarkById,
  getWebStats,
  getWebCategoryCounts,
  getWebDomainCounts,
  sampleWebByCategory,
  countWebBookmarks,
  pruneLowValueWebBookmarks,
} from './web-db.js';
import { classifyWebCategoriesWithLlm, classifyWebDomainsWithLlm } from './web-classify-llm.js';
import { exportWebMd } from './web-md-export.js';
import { fetchWebPages } from './web-fetch-pages.js';
import { fetchWebWayback } from './web-fetch-wayback.js';
import { analyzeWebBookmarks, formatWebSimplifyReportForTest } from './web-simplify.js';
import { exportWebHtml } from './web-export-html.js';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync as execFileSyncChild } from 'node:child_process';
import { createRequire } from 'node:module';

// ── Helpers ─────────────────────────────────────────────────────────────────

const SPINNER = ['\u280b', '\u2819', '\u2839', '\u2838', '\u283c', '\u2834', '\u2826', '\u2827', '\u2807', '\u280f'];
let spinnerIdx = 0;

/** Creates a spinner that animates independently of data callbacks. */
function createSpinner(renderLine: () => string): { update: () => void; stop: () => void } {
  let line = '';
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const spin = SPINNER[spinnerIdx++ % SPINNER.length];
    process.stderr.write(`\r\x1b[K  ${spin} ${line}`);
  };
  const interval = setInterval(tick, 80);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(interval);
    process.stderr.write('\n');
  };

  // Graceful interrupt: stop the spinner and print a friendly resume hint.
  const onSigint = () => {
    stop();
    console.log('\n  Interrupted. Your data is safe \u2014 progress has been saved.');
    console.log('  Run the same command again to pick up where you left off.\n');
    process.exit(0);
  };
  process.once('SIGINT', onSigint);

  return {
    update: () => { line = renderLine(); },
    stop: () => { process.removeListener('SIGINT', onSigint); stop(); },
  };
}

export async function runWithSpinner<T>(
  spinner: { stop: () => void },
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } finally {
    spinner.stop();
  }
}

const FRIENDLY_STOP_REASONS: Record<string, string> = {
  'caught up to newest stored bookmark': 'All caught up \u2014 no new bookmarks since last sync.',
  'no new bookmarks (stale)': 'Sync complete \u2014 reached the end of new bookmarks.',
  'end of bookmarks': 'Sync complete \u2014 all bookmarks fetched.',
  'max runtime reached': 'Paused after 30 minutes. Run again to continue.',
  'max pages reached': 'Paused after reaching page limit. Run again to continue.',
  'target additions reached': 'Reached target bookmark count.',
};

function friendlyStopReason(raw?: string): string {
  if (!raw) return 'Sync complete.';
  return FRIENDLY_STOP_REASONS[raw] ?? `Sync complete \u2014 ${raw}`;
}

function warnIfEmpty(totalBookmarks: number): void {
  if (totalBookmarks > 0) return;
  console.log(`  \u26a0 No bookmarks were found. This usually means:`);
  console.log(`    \u2022 The browser needs to be fully quit first (Cmd+Q / close all windows)`);
  console.log(`    \u2022 Keychain/keyring access was denied`);
  console.log(`    \u2022 You may be logged into a different profile than the one with X/Twitter`);
  console.log(`    \u2022 Try: ft sync --cookies <ct0> <auth_token>  (paste from DevTools)\n`);
}

// ── Update checker ────────────────────────────────────────────────────────

const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 1 day

function getLocalVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require('../package.json');
    return pkg.version;
  } catch {
    return '0.0.0';
  }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

async function checkForUpdate(): Promise<void> {
  try {
    const cacheFile = path.join(dataDir(), '.update-check');
    // Re-fetch from npm if cache is stale (>24hr)
    let needsFetch = true;
    try {
      const stat = fs.statSync(cacheFile);
      if (Date.now() - stat.mtimeMs < UPDATE_CHECK_INTERVAL_MS) needsFetch = false;
    } catch { /* file doesn't exist, fetch */ }

    if (needsFetch) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://registry.npmjs.org/fieldtheory/latest', {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      clearTimeout(timeout);

      if (res.ok) {
        const data = await res.json() as any;
        if (data?.version) fs.writeFileSync(cacheFile, data.version);
      }
    }

    // Always show notice from cache
    showCachedUpdateNotice();
  } catch { /* network error, offline, etc — silently skip */ }
}

/** Sync version — reads cached check result. Used after help output where we can't await. */
function showCachedUpdateNotice(): void {
  try {
    const cacheFile = path.join(dataDir(), '.update-check');
    const latest = fs.readFileSync(cacheFile, 'utf-8').trim();
    const local = getLocalVersion();
    if (latest && compareVersions(latest, local) > 0) {
      console.log(`\n  \u2728 Update available: ${local} \u2192 ${latest}  \u2014  npm update -g fieldtheory`);
    }
  } catch { /* no cache yet, skip */ }
}

// ── What's new ────────────────────────────────────────────────────────────

const WHATS_NEW: Record<string, string[]> = {
  '1.3.9': [
    'ft sync now captures full long-form note_tweets (Karpathy-style threads) instead of 275-char previews',
    'ft sync --gaps backfills existing truncated note_tweets via an authenticated GraphQL path',
    'ft sync --gaps is now idempotent \u2014 second runs print "No gaps found" instead of re-fetching forever',
  ],
  '1.3.5': [
    'ft sync --folders \u2014 sync X bookmark folder tags (read-only mirror)',
    'ft sync --folder <name> \u2014 sync a single folder by name',
    'ft list --folder <name> \u2014 filter bookmarks by folder',
    'ft folders \u2014 show folder distribution',
    'Security: SSRF fix in article enrichment (redirect chains now validated per hop)',
    'Durability: writes are now crash-safe against power loss (fsync)',
    'ft search handles punctuation like foo(bar) without FTS errors',
  ],
  '1.2.2': [
    'ft sync --gaps \u2014 backfill missing quoted tweets and expand truncated articles',
    'Quoted tweet content and full article text now captured automatically during sync',
    'Bookmark date (when you bookmarked, not just when it was posted) now tracked',
    'ft sync --rebuild replaces --full',
    'Update notifications when a new version is available',
  ],
};

function showWhatsNew(): void {
  const version = getLocalVersion();
  const versionFile = path.join(dataDir(), '.last-version');

  let lastSeen: string | undefined;
  try { lastSeen = fs.readFileSync(versionFile, 'utf-8').trim(); } catch { /* first run */ }

  // Update the stored version
  try { fs.writeFileSync(versionFile, version); } catch { /* read-only, etc */ }

  if (!lastSeen || lastSeen === version) return;

  // Collect features from all versions newer than lastSeen
  const newFeatures: string[] = [];
  for (const [v, features] of Object.entries(WHATS_NEW)) {
    if (compareVersions(v, lastSeen) > 0 && compareVersions(v, version) <= 0) {
      newFeatures.push(...features);
    }
  }

  if (newFeatures.length === 0) return;

  console.log(`\n  \x1b[1mWhat's new in v${version}:\x1b[0m`);
  for (const feature of newFeatures) {
    console.log(`    \u2022 ${feature}`);
  }
  console.log();
}

function logo(): string {
  const v = getLocalVersion();
  const vLabel = `v${v}`;
  const innerW = 33;
  const line1 = 'F i e l d   T h e o r y';
  const line2 = 'fieldtheory.dev/cli';
  const pad1 = innerW - line1.length - 3;
  const pad2 = innerW - line2.length - vLabel.length - 4;
  return `
     \x1b[2m\u250c${'\u2500'.repeat(innerW)}\u2510\x1b[0m
     \x1b[2m\u2502\x1b[0m  \x1b[1m${line1}\x1b[0m${' '.repeat(pad1)} \x1b[2m\u2502\x1b[0m
     \x1b[2m\u2502\x1b[0m  \x1b[2m${line2}\x1b[0m${' '.repeat(Math.max(pad2, 1))}\x1b[2m${vLabel}\x1b[0m  \x1b[2m\u2502\x1b[0m
     \x1b[2m\u2514${'\u2500'.repeat(innerW)}\u2518\x1b[0m`;
}

export function showWelcome(): void {
  console.log(logo());
  console.log(`
  Save a local copy of your X/Twitter bookmarks. Search them,
  classify them, and make them available to any AI agent.
  Your data never leaves your machine.

  Get started:

    1. Open your browser and log into x.com
    2. Run: ft sync

  Works with Chrome, Brave, Chromium, and Firefox on macOS/Linux.
  Data will be stored at: ${dataDir()}
`);
}

export async function showDashboard(): Promise<void> {
  console.log(logo());
  try {
    const view = await getBookmarkStatusView();
    const ago = view.lastUpdated ? timeAgo(view.lastUpdated) : 'never';
    console.log(`
  \x1b[1m${view.bookmarkCount.toLocaleString()}\x1b[0m bookmarks  \x1b[2m\u2502\x1b[0m  last synced \x1b[1m${ago}\x1b[0m  \x1b[2m\u2502\x1b[0m  ${dataDir()}
`);

    if (fs.existsSync(twitterBookmarksIndexPath())) {
      const counts = await getCategoryCounts();
      const cats = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 7);
      if (cats.length > 0) {
        const catLine = cats.map(([c, n]) => `${c} (${n})`).join(' \u00b7 ');
        console.log(`  \x1b[2m${catLine}\x1b[0m`);
      }
    }

    console.log(`
  \x1b[2mSync now:\x1b[0m     ft sync
  \x1b[2mSearch:\x1b[0m       ft search "query"
  \x1b[2mExplore:\x1b[0m      ft viz
  \x1b[2mAll commands:\x1b[0m  ft --help
`);
  } catch {
    console.log(`
  Data: ${dataDir()}

  Run: ft sync
`);
  }

  // The no-args path bypasses Commander, so the postAction update-check
  // hook never fires here. Call it directly — same 5s network timeout,
  // 24h cache debounce, and outer try/catch that the subcommand path
  // already tolerates, so brittleness is bounded to existing behavior.
  await checkForUpdate();
}

function timeAgo(dateStr: string): string {
  const ms = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

function showSyncWelcome(): void {
  const browsers = listBrowserIds().join(', ');
  console.log(`
  Make sure your browser is open and logged into x.com.
  Your browser session is used to authenticate \u2014 no passwords
  are stored or transmitted.

  Browser ids: ${browsers}
  Use --browser <name> to choose.
  Default auto-detect prefers installed Chrome-family browsers.
  Firefox on Windows requires Node.js 22.5+ or sqlite3 on PATH.
`);
}

/** Check that bookmarks have been synced. Returns true if data exists. */
function requireData(): boolean {
  if (isFirstRun()) {
    console.log(`
  No bookmarks synced yet.

  Get started:

    1. Open your browser and log into x.com
    2. Run: ft sync
`);
    process.exitCode = 1;
    return false;
  }
  return true;
}

/** Check that the search index exists. Returns true if it does. */
function requireIndex(): boolean {
  if (!requireData()) return false;
  if (!fs.existsSync(twitterBookmarksIndexPath())) {
    console.log(`
  Search index not built yet.

  Run: ft index
`);
    process.exitCode = 1;
    return false;
  }
  return true;
}

/**
 * Strip control characters and ANSI escape sequences from user-controlled
 * strings before printing them. Folder names come from X — in principle
 * the user controls them, but if their account is compromised an attacker
 * could set a folder name that wipes the terminal or injects escape codes.
 * Replacement character keeps lengths roughly stable for padding.
 */
export function sanitizeForDisplay(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
}

export function formatFolderMirrorStats(stats: { added: number; tagged: number; untagged: number; unchanged: number }): string {
  const parts: string[] = [];
  if (stats.added > 0) parts.push(`${stats.added} new`);
  if (stats.tagged > 0) parts.push(`${stats.tagged} tagged`);
  if (stats.untagged > 0) parts.push(`${stats.untagged} removed`);
  if (stats.unchanged > 0) parts.push(`${stats.unchanged} unchanged`);
  return parts.length > 0 ? parts.join(', ') : 'no changes';
}

/**
 * Resolve a folder query to a specific folder, case-insensitive.
 * Priority: exact match > unambiguous prefix. Ambiguity/no-match throws.
 * Trims whitespace on both sides so `"  Coding  "` matches `"Coding"`.
 */
export function resolveFolder(folders: BookmarkFolder[], query: string): BookmarkFolder {
  const lower = query.trim().toLowerCase();
  const exact = folders.find((f) => f.name.trim().toLowerCase() === lower);
  if (exact) return exact;
  const prefix = folders.filter((f) => f.name.trim().toLowerCase().startsWith(lower));
  if (prefix.length === 1) return prefix[0];
  if (prefix.length > 1) {
    throw new Error(
      `Multiple folders match "${query}": ${prefix.map((f) => f.name).join(', ')}. Be more specific.`
    );
  }
  const available = folders.map((f) => f.name).join(', ') || '(none)';
  throw new Error(`No folder matches "${query}". Available: ${available}`);
}

/** Per-invocation LLM engine override (bypasses saved default, fails fast). */
export function engineOption(): Option {
  return new Option('--engine <name>', 'Override the LLM engine for this run (e.g. claude, codex)');
}

/** Wrap an async action with graceful error handling. */
function safe(fn: (...args: any[]) => Promise<void>): (...args: any[]) => Promise<void> {
  return async (...args: any[]) => {
    try {
      await fn(...args);
    } catch (err) {
      if (err instanceof PromptCancelledError) {
        console.log(`\n  ${err.message}\n`);
        process.exitCode = err.exitCode;
        return;
      }
      const msg = (err as Error).message;
      console.error(`\n  Error: ${msg}\n`);
      process.exitCode = 1;
    }
  };
}

function printHnDistribution(counts: Record<string, number>): void {
  const entries = Object.entries(counts);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) {
    console.log('  (no data)');
    return;
  }

  const max = Math.max(...entries.map(([, count]) => count));
  const width = Math.max(...entries.map(([label]) => label.length));
  for (const [label, count] of entries) {
    const pct = ((count / total) * 100).toFixed(1).padStart(4);
    const bar = '█'.repeat(Math.max(1, Math.round((count / max) * 25)));
    console.log(`  ${label.padEnd(width)}  ${String(count).padStart(4)}  ${pct}%  ${bar}`);
  }
}

function registerPathCommand(namespace: Command, description: string, getPath: () => string): void {
  namespace
    .command('path')
    .description(description)
    .action(() => {
      console.log(getPath());
    });
}

function registerDistributionCommand(
  namespace: Command,
  name: 'categories' | 'domains',
  description: string,
  requireData: () => boolean,
  loadCounts: () => Promise<Record<string, number>>,
  printCounts: (counts: Record<string, number>) => void,
): void {
  namespace
    .command(name)
    .description(description)
    .action(safe(async () => {
      if (!requireData()) return;
      printCounts(await loadCounts());
    }));
}

function printDistribution(counts: Record<string, number>): void {
  const entries = Object.entries(counts);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) {
    console.log('  (no data)');
    return;
  }

  const max = Math.max(...entries.map(([, count]) => count));
  const width = Math.max(...entries.map(([label]) => label.length));
  for (const [label, count] of entries) {
    const pct = ((count / total) * 100).toFixed(1).padStart(4);
    const bar = '█'.repeat(Math.max(1, Math.round((count / max) * 25)));
    console.log(`  ${label.padEnd(width)}  ${String(count).padStart(4)}  ${pct}%  ${bar}`);
  }
}

function requireHnData(): boolean {
  if (!fs.existsSync(storiesIndexPath())) {
    console.log(`
  No Hacker News stories synced yet.

  Run:
    ft hn sync

  Or, if Firefox cannot infer it:
    ft hn sync --username <your-hn-username>
`);
    return false;
  }

  return true;
}

function requireStarsData(): boolean {
  if (!fs.existsSync(starsIndexPath()) && !fs.existsSync(starsCachePath())) {
    console.log(`
  No GitHub stars synced yet.

  Run:
    ft gh-stars sync
`);
    return false;
  }

  return true;
}

function requireWebData(): boolean {
  if (!fs.existsSync(bookmarksIndexPath()) && !fs.existsSync(bookmarksCachePath())) {
    console.log(`
  No browser bookmarks synced yet.

  Run:
    ft web sync
`);
    return false;
  }

  return true;
}

function printStarsDistribution(counts: Record<string, number>): void {
  printDistribution(counts);
}

function printWebDistribution(counts: Record<string, number>): void {
  const entries = Object.entries(counts);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) {
    console.log('  (no data)');
    return;
  }

  const max = Math.max(...entries.map(([, count]) => count));
  const width = Math.max(...entries.map(([label]) => label.length));
  for (const [label, count] of entries) {
    const pct = ((count / total) * 100).toFixed(1).padStart(4);
    const bar = '█'.repeat(Math.max(1, Math.round((count / max) * 25)));
    console.log(`  ${label.padEnd(width)}  ${String(count).padStart(4)}  ${pct}%  ${bar}`);
  }
}

function readWebMeta(): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(bookmarksMetaPath(), 'utf8')) as Record<string, any>;
  } catch {
    return null;
  }
}

function lightpandaSummary(): string {
  return hasCommandOnPath(process.env.FT_WEB_LIGHTPANDA_BIN ?? process.env.FB_LIGHTPANDA_BIN ?? 'lightpanda')
    ? 'installed'
    : 'optional, not installed';
}

function formatStarsDate(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : '—';
}

function formatStarsNumber(value: number): string {
  return value.toLocaleString();
}

function summarizeTopics(value: string | null | undefined, limit = 5): string {
  if (!value) return '';
  const topics = value.split(',').map((topic) => topic.trim()).filter(Boolean);
  if (topics.length === 0) return '';
  return topics.slice(0, limit).join(', ');
}

function readStarsMeta(): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(starsMetaPath(), 'utf8')) as Record<string, any>;
  } catch {
    return null;
  }
}

function ghAuthSummary(): string {
  try {
    execFileSyncChild('gh', ['auth', 'status'], {
      stdio: 'ignore',
      timeout: 5_000,
    });
    return 'authenticated';
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? 'not installed'
      : 'not authenticated';
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────

export function buildCli() {
  const program = new Command();

  async function rebuildIndex(): Promise<number> {
    process.stderr.write('  Building search index...\n');
    const idx = await buildIndex();
    process.stderr.write(`  \u2713 ${idx.recordCount} bookmarks indexed (${idx.newRecords} new)\n`);
    return idx.newRecords;
  }

  async function classifyNew(override?: string): Promise<void> {
    const engine = await resolveEngine({ override });

    const start = Date.now();
    process.stderr.write('  Classifying new bookmarks (categories)...\n');
    const catResult = await classifyWithLlm({
      engine,
      onBatch: (done: number, total: number) => {
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        const elapsed = Math.round((Date.now() - start) / 1000);
        process.stderr.write(`  Categories: ${done}/${total} (${pct}%) \u2502 ${elapsed}s elapsed\n`);
      },
    });
    if (catResult.classified > 0) {
      process.stderr.write(`  \u2713 ${catResult.classified} categorized\n`);
    }

    const domStart = Date.now();
    process.stderr.write('  Classifying new bookmarks (domains)...\n');
    const domResult = await classifyDomainsWithLlm({
      engine,
      all: false,
      onBatch: (done: number, total: number) => {
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        const elapsed = Math.round((Date.now() - domStart) / 1000);
        process.stderr.write(`  Domains: ${done}/${total} (${pct}%) \u2502 ${elapsed}s elapsed\n`);
      },
    });
    if (domResult.classified > 0) {
      process.stderr.write(`  \u2713 ${domResult.classified} domains assigned\n`);
    }
  }

  program
    .name('ft')
    .description('Self-custody for your X/Twitter bookmarks. Sync, search, classify, and explore locally.')
    .version(getLocalVersion())
    .showHelpAfterError()
    .hook('preAction', () => {
      console.log(logo());
      showWhatsNew();
    });

  // ── sync ────────────────────────────────────────────────────────────────

  program
    .command('sync')
    .description('Sync bookmarks from X into your local database')
    .option('--api', 'Use OAuth v2 API instead of Chrome session', false)
    .option('--rebuild', 'Full re-crawl of all bookmarks', false)
    .option('--continue', 'Resume a previous sync that was interrupted or hit the page limit', false)
    .option('--gaps', 'Backfill missing data (quoted tweets, truncated articles, linked article content)', false)
    .option('--yes', 'Skip confirmation prompts', false)
    .option('--classify', 'Classify new bookmarks with LLM after syncing', false)
    .option('--max-pages <n>', 'Max pages to fetch (default: unlimited)', (v: string) => Number(v))
    .option('--target-adds <n>', 'Stop after N new bookmarks', (v: string) => Number(v))
    .option('--delay-ms <n>', 'Delay between requests in ms', (v: string) => Number(v), 600)
    .option('--max-minutes <n>', 'Max runtime in minutes', (v: string) => Number(v), 30)
    .option('--browser <name>', 'Browser to read session from (chrome, chromium, brave, firefox, ...)')
    .option('--cookies <values...>', 'Pass ct0 and auth_token directly (skips browser extraction)')
    .option('--chrome-user-data-dir <path>', 'Chrome-family user-data directory')
    .option('--chrome-profile-directory <name>', 'Chrome-family profile name')
    .option('--firefox-profile-dir <path>', 'Firefox profile directory')
    .option('--folders', 'Also sync bookmark folder tags (mirrors X\u2019s current folder state)', false)
    .option('--folder <name>', 'Sync only this folder (case-insensitive, supports unambiguous prefix)')
    .addOption(engineOption())
    .action(async (options) => {
      const firstRun = isFirstRun();
      if (firstRun) showSyncWelcome();
      ensureDataDir();

      try {
        const engineOverride = options.engine ? String(options.engine) : undefined;
        if (options.classify && engineOverride) {
          await resolveEngine({ override: engineOverride });
        }

        const mutuallyExclusive = [options.rebuild, options.continue, options.gaps].filter(Boolean).length;
        if (mutuallyExclusive > 1) {
          console.error('  Error: --rebuild, --continue, and --gaps cannot be used together.');
          process.exitCode = 1;
          return;
        }

        // Folder flags: --folders (all) and --folder <name> (one) are mutually exclusive.
        const folderAll = Boolean(options.folders);
        const folderName = options.folder ? String(options.folder) : undefined;
        if (folderAll && folderName) {
          console.error('  Error: --folders and --folder cannot be used together. Pick one.');
          process.exitCode = 1;
          return;
        }
        const folderMode: 'off' | 'all' | 'one' = folderName ? 'one' : folderAll ? 'all' : 'off';
        if (folderMode !== 'off' && options.api) {
          console.error('  Error: Folder sync requires browser session (GraphQL). Remove --api.');
          process.exitCode = 1;
          return;
        }
        if (folderMode !== 'off' && options.gaps) {
          console.error('  Error: --folders/--folder cannot be combined with --gaps. Run them separately.');
          process.exitCode = 1;
          return;
        }

        // ── gaps mode: backfill missing data for existing bookmarks ──
        if (options.gaps) {
          const startTime = Date.now();
          process.stderr.write('  Filling gaps (quoted tweets, truncated text, articles)...\n');
          let lastProgress: GapFillProgress = { done: 0, total: 0, quotedFetched: 0, textExpanded: 0, articlesEnriched: 0, failed: 0 };
          const spinner = createSpinner(() => {
            const p = lastProgress;
            const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
            const elapsed = Math.round((Date.now() - startTime) / 1000);
            const parts = [`${p.done}/${p.total} (${pct}%)`];
            if (p.quotedFetched) parts.push(`${p.quotedFetched} quoted`);
            if (p.textExpanded) parts.push(`${p.textExpanded} expanded`);
            if (p.articlesEnriched) parts.push(`${p.articlesEnriched} articles`);
            if (p.failed) parts.push(`${p.failed} failed`);
            parts.push(`${elapsed}s`);
            return parts.join(' \u2502 ');
          });
          // Parse --cookies <ct0> [auth_token] — variadic, gives us an array
          let gapCsrfToken: string | undefined;
          let gapCookieHeader: string | undefined;
          if (options.cookies && Array.isArray(options.cookies) && options.cookies.length > 0) {
            gapCsrfToken = String(options.cookies[0]);
            const authToken = options.cookies.length > 1 ? String(options.cookies[1]) : undefined;
            const parts = [`ct0=${gapCsrfToken}`];
            if (authToken) parts.push(`auth_token=${authToken}`);
            gapCookieHeader = parts.join('; ');
          }
          const result = await runWithSpinner(spinner, () => syncGaps({
            delayMs: Number(options.delayMs) || 300,
            browser: options.browser ? String(options.browser) : undefined,
            chromeUserDataDir: options.chromeUserDataDir ? String(options.chromeUserDataDir) : undefined,
            chromeProfileDirectory: options.chromeProfileDirectory ? String(options.chromeProfileDirectory) : undefined,
            firefoxProfileDir: options.firefoxProfileDir ? String(options.firefoxProfileDir) : undefined,
            csrfToken: gapCsrfToken,
            cookieHeader: gapCookieHeader,
            onProgress: (progress: GapFillProgress) => {
              lastProgress = progress;
              spinner.update();
            },
          }));
          if (result.total === 0 && result.bookmarkedAtRepaired === 0) {
            console.log('  No gaps found \u2014 all bookmarks are fully enriched.');
          } else {
            if (result.quotedTweetsFilled > 0) console.log(`  \u2713 ${result.quotedTweetsFilled} quoted tweets filled`);
            if (result.textExpanded > 0) console.log(`  \u2713 ${result.textExpanded} truncated texts expanded`);
            if (result.articlesEnriched > 0) console.log(`  \u2713 ${result.articlesEnriched} linked articles enriched`);
            if (result.bookmarkedAtRepaired > 0) {
              console.log(`  \u2713 ${result.bookmarkedAtRepaired} invalid bookmark dates cleared`);
              await rebuildIndex();
            }
            if (result.failed > 0) {
              // Write failure log
              const logPath = path.join(dataDir(), 'gaps-failures.json');
              const byReason: Record<string, number> = {};
              for (const f of result.failures) {
                byReason[f.reason] = (byReason[f.reason] ?? 0) + 1;
              }
              fs.writeFileSync(logPath, JSON.stringify({ failures: result.failures, summary: byReason }, null, 2), { mode: 0o600 });

              console.log(`  ${result.failed} unavailable:`);
              for (const [reason, count] of Object.entries(byReason)) {
                console.log(`    \u2022 ${count} ${reason}`);
              }
              console.log(`  Details: ${logPath}`);
            }
            if (result.bookmarkedAtMissing > 0) {
              console.log(`  ${result.bookmarkedAtMissing} bookmarks missing a reliable bookmark date`);
            }
          }
          return;
        }

        // ── rebuild confirmation ──
        if (options.rebuild) {
          const dir = dataDir();
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          const backupDir = `${dir}-backup-${timestamp}`;

          console.log(`  \u26a0 Rebuild will re-crawl all bookmarks from X.`);
          console.log(`  Your existing data will be merged (not deleted), but`);
          console.log(`  this is a full re-sync and may take a while.\n`);
          console.log(`  To back up first, run:`);
          console.log(`    cp -r ${dir} ${backupDir}\n`);

          // Allow --yes to skip confirmation
          if (!options.yes) {
            const answer = await promptText('  Continue? (y/N) ', { output: process.stdout });
            if (answer.kind === 'interrupt') {
              throw new PromptCancelledError('Cancelled. Rebuild aborted.', 130);
            }
            if (answer.kind !== 'answer' || answer.value.toLowerCase() !== 'y') {
              console.log('  Aborted.');
              return;
            }
          }
        }

        const useApi = Boolean(options.api);
        const mode = Boolean(options.rebuild) ? 'full' : 'incremental';

        if (useApi) {
          const result = await syncTwitterBookmarks(mode, {
            targetAdds: typeof options.targetAdds === 'number' && !Number.isNaN(options.targetAdds) ? options.targetAdds : undefined,
          });
          console.log(`\n  \u2713 ${result.added} new bookmarks synced (${result.totalBookmarks} total)`);
          console.log(`  \u2713 Data: ${dataDir()}\n`);
          warnIfEmpty(result.totalBookmarks);
          const newCount = await rebuildIndex();
          if (options.classify && newCount > 0) {
            await classifyNew(engineOverride);
          }
        } else {
          const startTime = Date.now();
          let lastSync: SyncProgress = { page: 0, totalFetched: 0, newAdded: 0, running: true, done: false };
          const spinner = createSpinner(() => {
            const elapsed = Math.round((Date.now() - startTime) / 1000);
            if (lastSync.stopReason && lastSync.running) {
              return `${lastSync.stopReason}  \u2502  ${lastSync.newAdded} new  \u2502  ${elapsed}s`;
            }
            return `Syncing bookmarks...  ${lastSync.newAdded} new  \u2502  page ${lastSync.page}  \u2502  ${elapsed}s`;
          });
          // Parse --cookies <ct0> [auth_token] — variadic, gives us an array
          let csrfToken: string | undefined;
          let cookieHeader: string | undefined;
          if (options.cookies && Array.isArray(options.cookies) && options.cookies.length > 0) {
            csrfToken = String(options.cookies[0]);
            const authToken = options.cookies.length > 1 ? String(options.cookies[1]) : undefined;
            const parts = [`ct0=${csrfToken}`];
            if (authToken) parts.push(`auth_token=${authToken}`);
            cookieHeader = parts.join('; ');
          }

          // Load saved cursor for --continue mode
          let resumeCursor: string | undefined;
          if (options.continue) {
            try {
              const statePath = twitterBackfillStatePath();
              const state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
              resumeCursor = state?.lastCursor;
            } catch { /* no state file yet */ }
            if (resumeCursor) {
              console.log('  Resuming from saved position...\n');
            } else {
              console.log('  No saved cursor — scanning past existing bookmarks to find new ones...\n');
            }
          }

          // When continuing without a cursor, disable stale page limit so we can
          // page through all existing bookmarks to reach the ones beyond the old cap.
          // With a saved cursor we skip straight to where we left off, so the normal
          // stale limit is fine.
          const continueWithoutCursor = Boolean(options.continue) && !resumeCursor;

          const result = await runWithSpinner(spinner, () => syncBookmarksGraphQL({
            incremental: !Boolean(options.rebuild) && !Boolean(options.continue),
            resumeCursor,
            stalePageLimit: continueWithoutCursor ? Infinity : undefined,
            maxPages: options.maxPages != null ? Number(options.maxPages) : undefined,
            targetAdds: typeof options.targetAdds === 'number' && !Number.isNaN(options.targetAdds) ? options.targetAdds : undefined,
            delayMs: Number(options.delayMs) || 600,
            maxMinutes: Number(options.maxMinutes) || 30,
            browser: options.browser ? String(options.browser) : undefined,
            csrfToken,
            cookieHeader,
            chromeUserDataDir: options.chromeUserDataDir ? String(options.chromeUserDataDir) : undefined,
            chromeProfileDirectory: options.chromeProfileDirectory ? String(options.chromeProfileDirectory) : undefined,
            firefoxProfileDir: options.firefoxProfileDir ? String(options.firefoxProfileDir) : undefined,
            onProgress: (status: SyncProgress) => {
              lastSync = status;
              spinner.update();
            },
          }));

          console.log(`\n  \u2713 ${result.added} new bookmarks synced (${result.totalBookmarks} total)`);
          console.log(`  ${friendlyStopReason(result.stopReason)}`);
          if (result.bookmarkedAtRepaired > 0) {
            console.log(`  \u2713 ${result.bookmarkedAtRepaired} invalid bookmark dates cleared`);
          }
          if (result.bookmarkedAtMissing > 0) {
            console.log(`  ${result.bookmarkedAtMissing} bookmarks missing a reliable bookmark date`);
          }
          console.log(`  \u2713 Data: ${dataDir()}\n`);

          warnIfEmpty(result.totalBookmarks);

          // ── Folder sync (runs after main timeline when --folders is passed) ──
          if (folderMode !== 'off') {
            try {
              process.stderr.write(`\n  Syncing bookmark folders...\n`);
              const folderResult = await syncBookmarkFolders({
                csrfToken,
                cookieHeader,
                browser: options.browser ? String(options.browser) : undefined,
                chromeUserDataDir: options.chromeUserDataDir ? String(options.chromeUserDataDir) : undefined,
                chromeProfileDirectory: options.chromeProfileDirectory ? String(options.chromeProfileDirectory) : undefined,
                firefoxProfileDir: options.firefoxProfileDir ? String(options.firefoxProfileDir) : undefined,
                delayMs: Number(options.delayMs) || 600,
                onlyFolderName: folderMode === 'one' ? folderName : undefined,
                onProgress: (status: FolderSyncProgress) => {
                  if (status.phase === 'walking' && status.folder) {
                    process.stderr.write(`  \u2192 ${sanitizeForDisplay(status.folder.name)}...\n`);
                  }
                },
              });

              // Summary output — one line per folder that we actually walked
              const synced = folderResult.perFolder.filter((f) => f.stats);
              if (synced.length > 0) {
                console.log('');
                for (const { folder, stats } of synced) {
                  if (!stats) continue;
                  const safeName = sanitizeForDisplay(folder.name);
                  console.log(`  \u2713 ${safeName.padEnd(24)}  ${formatFolderMirrorStats(stats)}`);
                }
              }

              if (folderResult.skippedFolders.length > 0) {
                console.log('');
                for (const { folder, reason } of folderResult.skippedFolders) {
                  console.log(`  \u26a0 Skipped ${sanitizeForDisplay(folder.name)}: ${reason}`);
                }
                const retryCmd = folderMode === 'one' ? `ft sync --folder "${folderName}"` : `ft sync --folders`;
                console.log(`  Re-run \`${retryCmd}\` to retry.`);
              }

              if (folderResult.orphanFoldersCleared.length > 0) {
                const total = folderResult.orphanFoldersCleared.reduce((a, b) => a + b.recordsAffected, 0);
                console.log(`\n  \u2713 Cleaned up ${total} tags from ${folderResult.orphanFoldersCleared.length} deleted folder(s).`);
              }

              console.log('');
            } catch (err) {
              console.error(`\n  Folder sync error: ${(err as Error).message}\n`);
              // Continue — main sync already succeeded, folders are bonus
            }
          }

          const newCount = await rebuildIndex();
          if (options.classify && newCount > 0) {
            await classifyNew(engineOverride);
          }
        }

        // Opportunistic wiki hygiene: if previous `ft wiki` runs left fenced
        // pages on disk, quietly fix them. Silent when clean; one-line summary
        // when it repaired something.
        try {
          const fence = await cleanWikiFences();
          if (fence.fixed > 0) {
            console.log(`  ✓ Tidied ${fence.fixed} wiki page${fence.fixed === 1 ? '' : 's'} with leftover code fences`);
          }
        } catch { /* best effort — never fail sync on hygiene */ }

        if (firstRun) {
          console.log(`\n  Next steps:`);
          console.log(`        ft classify              Classify by category and domain (LLM)`);
          console.log(`        ft classify --regex      Classify by category (simple)`);
          console.log(`\n  Explore:`);
          console.log(`        ft search "machine learning"`);
          console.log(`        ft viz`);
          console.log(`        ft categories`);
          console.log(`\n  You can also just tell Claude to use the ft CLI to search and`);
          console.log(`  explore your bookmarks. It already knows how.\n`);
        }

      } catch (err) {
        const msg = (err as Error).message;
        if (firstRun && (msg.includes('cookie') || msg.includes('Cookie') || msg.includes('Keychain') || msg.includes('Safe Storage'))) {
          console.log(`
  Couldn't connect to your browser session.

  To sync your bookmarks:

    1. Open your browser and log into x.com
    2. Run: ft sync

  Options:
    ft sync --browser brave           Use a specific browser
    ft sync --browser firefox          Use Firefox
    ft sync --cookies <ct0> <auth>     Pass cookies directly
    ft sync --chrome-profile-directory "Profile 1"
`);
        } else {
          console.error(`\n  Error: ${msg}\n`);
        }
        process.exitCode = 1;
      }
    });

  // ── search ──────────────────────────────────────────────────────────────

  program
    .command('search')
    .description('Full-text search across bookmarks')
    .argument('<query>', 'Search query (supports FTS5 syntax: AND, OR, NOT, "exact phrase")')
    .option('--author <handle>', 'Filter by author handle')
    .option('--after <date>', 'Bookmarks posted after this date (YYYY-MM-DD)')
    .option('--before <date>', 'Bookmarks posted before this date (YYYY-MM-DD)')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 20)
    .action(safe(async (query: string, options) => {
      if (!requireIndex()) return;
      const results = await searchBookmarks({
        query,
        author: options.author ? String(options.author) : undefined,
        after: options.after ? String(options.after) : undefined,
        before: options.before ? String(options.before) : undefined,
        limit: Number(options.limit) || 20,
      });
      console.log(formatSearchResults(results));
    }));

  // ── list ────────────────────────────────────────────────────────────────

  program
    .command('list')
    .description('List bookmarks with filters')
    .option('--query <query>', 'Text query (FTS5 syntax)')
    .option('--author <handle>', 'Filter by author handle')
    .option('--after <date>', 'Posted after (YYYY-MM-DD)')
    .option('--before <date>', 'Posted before (YYYY-MM-DD)')
    .option('--category <category>', 'Filter by category')
    .option('--domain <domain>', 'Filter by domain')
    .option('--folder <name>', 'Filter by X bookmark folder name (exact or unambiguous prefix)')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 30)
    .option('--offset <n>', 'Offset into results', (v: string) => Number(v), 0)
    .option('--json', 'JSON output')
    .action(safe(async (options) => {
      if (!requireIndex()) return;

      // Resolve --folder to an exact name via the same exact-then-prefix rules
      // that `ft sync --folder` uses, so both flags behave identically.
      let resolvedFolder: string | undefined;
      if (options.folder) {
        const { counts } = await getFolderCounts();
        const names = Object.keys(counts);
        if (names.length === 0) {
          console.error(`  No folder data in local cache. Run: ft sync --folders`);
          process.exitCode = 1;
          return;
        }
        const stubFolders: BookmarkFolder[] = names.map((name) => ({ id: name, name }));
        resolvedFolder = resolveFolder(stubFolders, String(options.folder)).name;
      }

      const items = await listBookmarks({
        query: options.query ? String(options.query) : undefined,
        author: options.author ? String(options.author) : undefined,
        after: options.after ? String(options.after) : undefined,
        before: options.before ? String(options.before) : undefined,
        category: options.category ? String(options.category) : undefined,
        domain: options.domain ? String(options.domain) : undefined,
        folder: resolvedFolder,
        limit: Number(options.limit) || 30,
        offset: Number(options.offset) || 0,
      });
      if (options.json) {
        console.log(JSON.stringify(items, null, 2));
        return;
      }
      for (const item of items) {
        const tags = [item.primaryCategory, item.primaryDomain].filter(Boolean).join(' \u00b7 ');
        const summary = item.text.length > 120 ? `${item.text.slice(0, 117)}...` : item.text;
        console.log(`${item.id}  ${item.authorHandle ? `@${item.authorHandle}` : '@?'}  ${item.postedAt?.slice(0, 10) ?? '?'}${tags ? `  ${tags}` : ''}`);
        console.log(`  ${summary}`);
        console.log(`  ${item.url}`);
        console.log();
      }
    }));

  // ── show ─────────────────────────────────────────────────────────────────

  program
    .command('show')
    .description('Show one bookmark in detail')
    .argument('<id>', 'Bookmark id')
    .option('--json', 'JSON output')
    .action(safe(async (id: string, options) => {
      if (!requireIndex()) return;
      const item = await getBookmarkById(String(id));
      if (!item) {
        console.log(`  Bookmark not found: ${String(id)}`);
        process.exitCode = 1;
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(item, null, 2));
        return;
      }
      console.log(`${item.id} \u00b7 ${item.authorHandle ? `@${item.authorHandle}` : '@?'}`);
      console.log(item.url);
      console.log(item.text);
      if (item.links.length) console.log(`links: ${item.links.join(', ')}`);
      if (item.categories) console.log(`categories: ${item.categories}`);
      if (item.domains) console.log(`domains: ${item.domains}`);
    }));

  // ── stats ───────────────────────────────────────────────────────────────

  program
    .command('stats')
    .description('Aggregate statistics from your bookmarks')
    .action(safe(async () => {
      if (!requireIndex()) return;
      const stats = await getStats();
      console.log(`Bookmarks: ${stats.totalBookmarks}`);
      console.log(`Unique authors: ${stats.uniqueAuthors}`);
      console.log(`Date range: ${stats.dateRange.earliest?.slice(0, 10) ?? '?'} to ${stats.dateRange.latest?.slice(0, 10) ?? '?'}`);
      console.log(`\nTop authors:`);
      for (const a of stats.topAuthors) console.log(`  @${a.handle}: ${a.count}`);
      console.log(`\nLanguages:`);
      for (const l of stats.languageBreakdown) console.log(`  ${l.language}: ${l.count}`);
    }));

  // ── viz ─────────────────────────────────────────────────────────────────

  program
    .command('viz')
    .description('Visual dashboard of your bookmarking patterns')
    .action(safe(async () => {
      if (!requireIndex()) return;
      console.log(await renderViz());
    }));

  // ── classify ────────────────────────────────────────────────────────────

  program
    .command('classify')
    .description('Classify bookmarks by category and domain using LLM (requires claude or codex CLI)')
    .option('--regex', 'Use simple regex classification instead of LLM')
    .option('--limit <n>', 'Only classify up to N bookmarks (useful for testing)', (v: string) => Number(v))
    .addOption(engineOption())
    .action(safe(async (options) => {
      if (!requireData()) return;
      if (options.regex) {
        process.stderr.write('Classifying bookmarks (regex)...\n');
        const result = await classifyAndRebuild();
        console.log(`Indexed ${result.recordCount} bookmarks → ${result.dbPath}`);
        console.log(formatClassificationSummary(result.summary));
      } else {
        const engine = await resolveEngine({ override: options.engine ? String(options.engine) : undefined });
        const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

        let catStart = Date.now();
        process.stderr.write('Classifying categories with LLM (batches of 50, ~2 min per batch)...\n');
        const catResult = await classifyWithLlm({
          engine,
          limit,
          onBatch: (done: number, total: number) => {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const elapsed = Math.round((Date.now() - catStart) / 1000);
            process.stderr.write(`  Categories: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
          },
        });
        console.log(`\nEngine: ${catResult.engine}`);
        console.log(`Categories: ${catResult.classified}/${catResult.totalUnclassified} classified`);

        let domStart = Date.now();
        process.stderr.write('\nClassifying domains with LLM (batches of 50, ~2 min per batch)...\n');
        const domResult = await classifyDomainsWithLlm({
          engine,
          all: false,
          limit,
          onBatch: (done: number, total: number) => {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const elapsed = Math.round((Date.now() - domStart) / 1000);
            process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
          },
        });
        console.log(`\nDomains: ${domResult.classified}/${domResult.totalUnclassified} classified`);
      }
    }));

  // ── classify-domains ────────────────────────────────────────────────────

  program
    .command('classify-domains')
    .description('Classify bookmarks by subject domain using LLM (ai, finance, etc.)')
    .option('--all', 'Re-classify all bookmarks, not just missing')
    .option('--limit <n>', 'Only classify up to N bookmarks (useful for testing)', (v: string) => Number(v))
    .addOption(engineOption())
    .action(safe(async (options) => {
      if (!requireData()) return;
      const engine = await resolveEngine({ override: options.engine ? String(options.engine) : undefined });
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;
      const start = Date.now();
      process.stderr.write('Classifying bookmark domains with LLM (batches of 50, ~2 min per batch)...\n');
      const result = await classifyDomainsWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - start) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nDomains: ${result.classified}/${result.totalUnclassified} classified`);
    }));

  // ── model ───────────────────────────────────────────────────────────────

  program
    .command('model')
    .description('View or change the default LLM engine for classification')
    .argument('[engine]', 'Set default engine directly (e.g. claude, codex)')
    .action(safe(async (engineArg?: string) => {
      const available = detectAvailableEngines();
      const prefs = loadPreferences();

      if (available.length === 0) {
        console.log('  No LLM engines found on PATH.');
        console.log('  Install one of:');
        console.log('    - Claude Code: https://docs.anthropic.com/en/docs/claude-code');
        console.log('    - Codex CLI:   https://github.com/openai/codex');
        return;
      }

      // Direct set: ft model claude
      if (engineArg) {
        if (!available.includes(engineArg)) {
          console.log(`  "${engineArg}" is not available. Found: ${available.join(', ')}`);
          process.exitCode = 1;
          return;
        }
        savePreferences({ ...prefs, defaultEngine: engineArg });
        console.log(`  \u2713 Default model set to ${engineArg}`);
        return;
      }

      // Interactive picker
      console.log('  Available engines:\n');
      for (const name of available) {
        const marker = name === prefs.defaultEngine ? ' (default)' : '';
        console.log(`    ${name}${marker}`);
      }
      console.log();

      if (!process.stdin.isTTY) {
        if (prefs.defaultEngine) console.log(`  Current default: ${prefs.defaultEngine}`);
        console.log('  Set with: ft model <engine>');
        return;
      }

      const answer = await promptText('  Select default: ');
      if (answer.kind === 'interrupt') {
        throw new PromptCancelledError('Cancelled. No default model saved.', 130);
      }
      if (answer.kind === 'close' || !answer.value) {
        console.log('  No default model saved.');
        return;
      }

      if (available.includes(answer.value)) {
        savePreferences({ ...prefs, defaultEngine: answer.value });
        console.log(`  \u2713 Default model set to ${answer.value}`);
      } else {
        console.log(`  "${answer.value}" is not available. Found: ${available.join(', ')}`);
        process.exitCode = 1;
      }
    }));

  // ── categories ──────────────────────────────────────────────────────────

  program
    .command('categories')
    .description('Show category distribution')
    .action(safe(async () => {
      if (!requireIndex()) return;
      const counts = await getCategoryCounts();
      if (Object.keys(counts).length === 0) {
        console.log('  No categories found. Run: ft classify');
        return;
      }
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      for (const [cat, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
        const pct = ((count / total) * 100).toFixed(1);
        console.log(`  ${cat.padEnd(14)} ${String(count).padStart(5)}  (${pct}%)`);
      }
    }));

  // ── domains ─────────────────────────────────────────────────────────────

  program
    .command('domains')
    .description('Show domain distribution')
    .action(safe(async () => {
      if (!requireIndex()) return;
      const counts = await getDomainCounts();
      if (Object.keys(counts).length === 0) {
        console.log('  No domains found. Run: ft classify-domains');
        return;
      }
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      for (const [dom, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
        const pct = ((count / total) * 100).toFixed(1);
        console.log(`  ${dom.padEnd(20)} ${String(count).padStart(5)}  (${pct}%)`);
      }
    }));

  // ── folders ─────────────────────────────────────────────────────────────

  program
    .command('folders')
    .description('Show X bookmark folder distribution (local counts)')
    .action(safe(async () => {
      if (!requireIndex()) return;
      const { counts, untagged } = await getFolderCounts();
      if (Object.keys(counts).length === 0) {
        console.log('  No folder data. Run: ft sync --folders');
        return;
      }
      const tagged = Object.values(counts).reduce((a, b) => a + b, 0);
      const total = tagged + untagged;
      const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      for (const [name, count] of sorted) {
        const pct = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0';
        console.log(`  ${sanitizeForDisplay(name).padEnd(24)} ${String(count).padStart(5)}  (${pct}%)`);
      }
      if (untagged > 0) {
        const pct = total > 0 ? ((untagged / total) * 100).toFixed(1) : '0.0';
        console.log(`  ${'(untagged)'.padEnd(24)} ${String(untagged).padStart(5)}  (${pct}%)`);
      }
      console.log(`\n  Total: ${total} bookmarks, ${Object.keys(counts).length} folder(s)`);
    }));

  // ── index ───────────────────────────────────────────────────────────────

  program
    .command('index')
    .description('Rebuild the SQLite search index from the JSONL cache')
    .option('--force', 'Drop and rebuild from scratch (loses classifications)')
    .action(safe(async (options) => {
      if (!requireData()) return;
      process.stderr.write('Building search index...\n');
      const result = await buildIndex({ force: Boolean(options.force) });
      console.log(`Indexed ${result.recordCount} bookmarks (${result.newRecords} new) \u2192 ${result.dbPath}`);
    }));

  // ── auth ────────────────────────────────────────────────────────────────

  program
    .command('auth')
    .description('Set up OAuth for API-based sync (optional, needed for ft sync --api)')
    .action(safe(async () => {
      const result = await runTwitterOAuthFlow();
      console.log(`Saved token to ${result.tokenPath}`);
      if (result.scope) console.log(`Scope: ${result.scope}`);
    }));

  // ── status ──────────────────────────────────────────────────────────────

  program
    .command('status')
    .description('Show sync status and data location')
    .action(safe(async () => {
      if (!requireData()) return;
      const view = await getBookmarkStatusView();
      console.log(formatBookmarkStatus(view));
    }));

  // ── path ────────────────────────────────────────────────────────────────

  program
    .command('path')
    .description('Print the data directory path')
    .action(() => { console.log(dataDir()); });

  // ── sample ──────────────────────────────────────────────────────────────

  program
    .command('sample')
    .description('Sample bookmarks by category')
    .argument('<category>', 'Category: tool, security, technique, launch, research, opinion, commerce')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 10)
    .action(safe(async (category: string, options) => {
      if (!requireIndex()) return;
      const results = await sampleByCategory(category, Number(options.limit) || 10);
      if (results.length === 0) {
        console.log(`  No bookmarks found with category "${category}". Run: ft classify`);
        return;
      }
      for (const r of results) {
        const text = r.text.length > 120 ? r.text.slice(0, 120) + '...' : r.text;
        console.log(`[@${r.authorHandle ?? '?'}] ${text}`);
        console.log(`  ${r.url}  [${r.categories}]`);
        if (r.githubUrls) console.log(`  github: ${r.githubUrls}`);
        console.log();
      }
    }));

  // ── fetch-media ─────────────────────────────────────────────────────────

  program
    .command('fetch-media')
    .description('Download media assets for bookmarks (static images only)')
    .option('--limit <n>', 'Max bookmarks to process', (v: string) => Number(v), 100)
    .option('--max-bytes <n>', 'Per-asset byte limit', (v: string) => Number(v), 50 * 1024 * 1024)
    .action(safe(async (options) => {
      if (!requireData()) return;
      const result = await fetchBookmarkMediaBatch({
        limit: Number(options.limit) || 100,
        maxBytes: Number(options.maxBytes) || 50 * 1024 * 1024,
      });
      console.log(JSON.stringify(result, null, 2));
    }));

  // ── md ── Export bookmarks as markdown files ────────────────────────────

  program
    .command('md')
    .description('Export bookmarks as individual markdown files')
    .option('--force', 'Re-export all bookmarks (overwrite existing files)')
    .action(safe(async (options) => {
      if (!requireIndex()) return;
      let lastLine = '';
      const spinner = createSpinner(() => lastLine);
      const result = await exportBookmarks({
        force: options.force,
        onProgress: (s) => {
          lastLine = s;
          spinner.update();
        },
      });
      spinner.stop();
      const skippedNote = result.skipped > 0 ? ` (${result.skipped} already existed)` : '';
      console.log(`Exported ${result.exported}/${result.total} bookmarks${skippedNote}`);
      console.log(`  ${result.elapsed}s elapsed`);
      console.log(`\n  Open in your markdown viewer:\n  ${mdDir()}`);
    }));

  // ── wiki ── Compile Karpathy-style knowledge base ───────────────────────

  program
    .command('wiki')
    .description('Compile Karpathy-style markdown wiki from bookmarks (requires claude or codex CLI on PATH)')
    .option('--full', 'Recompile all pages (ignore incremental cache)')
    .option('--clean', 'Strip leftover LLM code fences from existing wiki pages (no compile)')
    .addOption(engineOption())
    .action(safe(async (options) => {
      if (!requireIndex()) return;

      if (options.clean) {
        const fence = await cleanWikiFences({ backup: true });
        if (fence.fixed === 0) {
          console.log(`  ✓ All ${fence.scanned} wiki pages are clean. Nothing to fix.`);
          return;
        }
        console.log(`  ✓ Tidied ${fence.fixed} of ${fence.scanned} wiki pages`);
        if (fence.backupDir) {
          console.log(`  Backups: ${fence.backupDir}`);
        }
        console.log('  Fixed files:');
        for (const f of fence.fixedFiles) console.log(`    ${f}`);
        return;
      }

      const start = Date.now();
      const onSigint = () => {
        console.log('\n  Interrupted. Your data is safe — progress has been saved.');
        console.log('  Run the same command again to pick up where you left off.\n');
        process.exit(0);
      };
      process.once('SIGINT', onSigint);
      try {
        const result = await compileMd({
          full: options.full,
          engineOverride: options.engine ? String(options.engine) : undefined,
          onProgress: (s) => process.stderr.write(s + '\n'),
        });
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        const failed = result.pagesFailed > 0 ? ` failed=${result.pagesFailed}` : '';
        if (result.aborted) {
          console.log(`Aborted (${elapsed}s) — engine=${result.engine} created=${result.pagesCreated} updated=${result.pagesUpdated}${failed}`);
          console.log(`\n  Too many consecutive failures. Check that \`${result.engine}\` is authenticated and not rate-limited, then rerun \`ft wiki\`.`);
          process.exitCode = 1;
        } else {
          console.log(`Done (${elapsed}s) — engine=${result.engine} created=${result.pagesCreated} updated=${result.pagesUpdated} skipped=${result.pagesSkipped}${failed} total=${result.totalPages}`);
          if (result.pagesFailed > 0) {
            console.log(`\n  ${result.pagesFailed} page(s) failed — re-run ft wiki to retry them.`);
          }
        }
        console.log(`\n  Open in your markdown viewer:\n  ${mdDir()}`);
      } finally {
        process.removeListener('SIGINT', onSigint);
      }
    }));

  // ── ask ── Q&A against the knowledge base ───────────────────────────────

  program
    .command('ask')
    .description('Ask a question against the markdown knowledge base')
    .argument('<question>', 'The question to answer')
    .option('--save', 'Save the answer as a concept page')
    .option('--json', 'Output JSON instead of text')
    .action(safe(async (question, options) => {
      if (!requireIndex()) return;
      let lastLine = '';
      const spinner = createSpinner(() => lastLine);
      const result = await askMd(question, {
        save: options.save,
        onProgress: (s) => {
          lastLine = s;
          spinner.update();
        },
      });
      spinner.stop();

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`\n${result.answer}`);
        if (result.pagesRead.length > 0) {
          console.log(`\nSources: ${result.pagesRead.join(', ')}`);
        }
        if (result.wikiUpdates.length > 0) {
          console.log('\nSuggested updates:');
          for (const u of result.wikiUpdates) console.log(`  - ${u}`);
        }
        if (result.savedAs) {
          console.log(`\nSaved to: ${result.savedAs}`);
        }
      }
    }));

  // ── lint ── Health-check the markdown wiki ──────────────────────────────

  program
    .command('lint')
    .description('Health-check the markdown knowledge base')
    .option('--fix', 'Auto-fix fixable issues with targeted recompile')
    .option('--json', 'Output JSON instead of text')
    .action(safe(async (options) => {
      if (!requireIndex()) return;
      const result = await lintMd();

      if (options.fix && result.issues.some((i) => i.fixable)) {
        console.log('Fixing issues...');
        const fixed = await fixLintIssues(result.issues);
        console.log(`Fixed ${fixed} pages.`);
        return;
      }

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      console.log(`Pages: ${result.stats.totalPages}  Links: ${result.stats.totalLinks}  Health: ${result.stats.healthScore}%`);
      if (result.issues.length === 0) {
        console.log('No issues found.');
      } else {
        for (const issue of result.issues) {
          const page = issue.page ? ` ${issue.page}` : '';
          const fix = issue.fixable ? ' (fixable)' : '';
          console.log(`  [${issue.type}]${page}: ${issue.detail}${fix}`);
        }
      }
    }));

  // ── skill ──────────────────────────────────────────────────────────────

  const skill = program
    .command('skill')
    .description('Install the /fieldtheory skill for AI coding agents');

  skill
    .command('install')
    .description('Install skill for detected agents (Claude Code, Codex)')
    .action(safe(async () => {
      const results = await installSkill();
      if (results.length === 0) {
        console.log('  No agents detected. Use `ft skill show` to copy manually.');
        return;
      }
      const labels: Record<string, string> = {
        installed: 'Installed',
        updated: 'Updated',
        'up-to-date': 'Already up to date',
      };
      for (const r of results) {
        console.log(`  ${labels[r.action] ?? r.action} for ${r.agent}: ${r.path}`);
      }
      if (results.some((r) => r.action === 'installed' || r.action === 'updated')) {
        console.log(`\n  Try: /fieldtheory in Claude Code, or ask about your bookmarks in Codex.`);
      }
    }));

  skill
    .command('show')
    .description('Print skill content to stdout')
    .action(() => {
      process.stdout.write(skillWithFrontmatter());
    });

  skill
    .command('uninstall')
    .description('Remove installed skill files')
    .action(safe(async () => {
      const results = uninstallSkill();
      if (results.length === 0) {
        console.log('  No installed skills found.');
        return;
      }
      for (const r of results) {
        console.log(`  Removed from ${r.agent}: ${r.path}`);
      }
    }));

  // ── hn ───────────────────────────────────────────────────────────────────

  const hn = program
    .command('hn')
    .description('Hacker News commands');

  hn
    .command('sync')
    .description('Sync Hacker News favorites and, when auth is available, upvoted stories')
    .option('-u, --username <id>', 'Your HN username (optional when Firefox HN session can be inferred)')
    .option('--cookie <value>', 'HN user cookie for authenticated upvoted sync (favorites are public)')
    .option('--firefox-profile-dir <path>', 'Firefox profile directory to read the HN cookie from')
    .option('--no-upvoted', 'Skip upvoted stories (best-effort by default)')
    .option('--no-favorites', 'Skip favorites (favorites are public)')
    .addHelpText('after', `

Auth:
  Favorites are public and always sync without a cookie.
  Upvoted stories are best-effort: ft first checks Firefox for the HN user cookie,
  or you can pass it directly with --cookie.
  If Firefox uses a non-default profile, pass --firefox-profile-dir.
  If no cookie is available, sync still succeeds and skips upvoted stories.
`)
    .action(safe(async (options) => {
      const result = await syncHn({
        username: options.username,
        cookie: options.cookie,
        firefoxProfileDir: options.firefoxProfileDir,
        skipUpvoted: options.upvoted === false,
        skipFavorites: options.favorites === false,
        onProgress: (msg) => process.stderr.write(`  ${msg}\n`),
      });

      console.log('');
      console.log(`  Favorites:  ${result.favoritesCount}`);
      console.log(`  Upvoted:    ${result.upvotedCount}`);
      console.log(`  Total:      ${result.totalStories} unique stories`);
      console.log(`  Enriched:   ${result.enriched} (${result.failed} failed)`);
      console.log(`  Took:       ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  hn
    .command('status')
    .description('Show Hacker News sync status and data location')
    .action(safe(async () => {
      const view = await getHnStatusView();
      console.log(formatHnStatus(view));
    }));

  hn
    .command('stats')
    .description('Show Hacker News story stats')
    .action(safe(async () => {
      if (!requireHnData()) return;
      const stats = await getHnStats();
      console.log(`\n  Total: ${stats.total}  Classified: ${stats.classified}  Avg score: ${stats.avgScore}`);
      console.log(`  Range: ${stats.oldest?.slice(0, 10) ?? '?'} → ${stats.newest?.slice(0, 10) ?? '?'}`);
      console.log('\n  Top hosts:');
      for (const host of stats.topHosts) console.log(`    ${host.host.padEnd(35)} ${host.count}`);
      console.log('\n  Top submitters you upvoted:');
      for (const author of stats.topAuthors) console.log(`    ${author.author.padEnd(25)} ${author.count}`);
    }));

  hn
    .command('search <query...>')
    .description('Full-text search Hacker News stories')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 25)
    .action(safe(async (parts: string[], options) => {
      if (!requireHnData()) return;
      const results = await searchHnStories(parts.join(' '), options.limit);
      console.log(`\n  ${results.length} results\n`);
      for (const result of results) {
        console.log(`  ▲${result.score} ${result.title}`);
        console.log(`    ${result.url || result.hn_url}  [${result.host}] ${result.author ?? ''}`);
        if (result.primary_category || result.primary_domain) {
          console.log(`    ${result.primary_category ?? '—'} · ${result.primary_domain ?? '—'}`);
        }
        if (result.snip) console.log(`    ${result.snip}`);
        console.log('');
      }
    }));

  hn
    .command('list')
    .description('List Hacker News stories')
    .option('--host <h>', 'Filter by host')
    .option('--category <c>', 'Filter by primary category')
    .option('--domain <d>', 'Filter by primary domain')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 50)
    .action(safe(async (options) => {
      if (!requireHnData()) return;
      const items = await listHnStories(options);
      console.log(`\n  ${items.length} stories\n`);
      for (const item of items) {
        console.log(`  ▲${item.score} ${item.title}  [${item.host}]`);
        console.log(`    ${item.url || item.hn_url}`);
        if (item.primary_category || item.primary_domain) {
          console.log(`    ${item.primary_category ?? '—'} · ${item.primary_domain ?? '—'}`);
        }
        console.log('');
      }
    }));

  hn
    .command('classify')
    .description('Classify Hacker News stories by category and domain using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify N stories', (v: string) => Number(v))
    .option('--all', 'Re-classify everything', false)
    .action(safe(async (options) => {
      if (!requireHnData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

      const catStart = Date.now();
      process.stderr.write('Classifying HN categories with LLM (batches of 30)...\n');
      const catResult = await classifyHnCategoriesWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - catStart) / 1000);
          process.stderr.write(`  Categories: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nEngine: ${catResult.engine}`);
      console.log(`Categories: ${catResult.classified}/${catResult.total} classified${catResult.failed ? ` (${catResult.failed} failed)` : ''}`);

      const domStart = Date.now();
      process.stderr.write('\nClassifying HN domains with LLM (batches of 30)...\n');
      const domResult = await classifyHnDomainsWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - domStart) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`Domains: ${domResult.classified}/${domResult.total} classified${domResult.failed ? ` (${domResult.failed} failed)` : ''}`);
    }));

  hn
    .command('categories')
    .description('Show Hacker News category distribution')
    .action(safe(async () => {
      if (!requireHnData()) return;
      printHnDistribution(await getHnCategoryCounts());
    }));

  hn
    .command('domains')
    .description('Show Hacker News domain distribution')
    .action(safe(async () => {
      if (!requireHnData()) return;
      printHnDistribution(await getHnDomainCounts());
    }));

  hn
    .command('md')
    .description('Export Hacker News stories as markdown notes')
    .option('-o, --output <dir>', 'Output directory')
    .option('--overwrite', 'Overwrite existing notes', false)
    .option('--only-classified', 'Only export classified stories', false)
    .action(safe(async (options) => {
      const result = await exportHnMd({
        outputDir: options.output,
        overwrite: options.overwrite,
        onlyClassified: options.onlyClassified,
      });
      console.log(`\n  Exported ${result.exported} notes (${result.skipped} skipped)`);
      console.log(`  Output:  ${result.outputDir}`);
    }));

  hn
    .command('path')
    .description('Print the Hacker News data directory path')
    .action(() => {
      console.log(hnDataDir());
    });

  // ── gh-stars ─────────────────────────────────────────────────────────────

  const ghStars = program
    .command('gh-stars')
    .description('GitHub stars commands');

  ghStars
    .command('sync')
    .description('Sync your GitHub stars into the local Stars cache and index (requires gh auth)')
    .action(safe(async () => {
      process.stderr.write('Syncing GitHub stars with gh api...\n');
      const result = await syncStars({
        buildIndex: buildStarsIndex,
      });
      console.log('');
      console.log(`  Total from GitHub: ${formatStarsNumber(result.total)}`);
      console.log(`  Added:             ${formatStarsNumber(result.added)}`);
      console.log(`  Updated:           ${formatStarsNumber(result.updated)}`);
      console.log(`  Unstarred:         ${formatStarsNumber(result.unstarred)}`);
      console.log(`  Indexed:           ${formatStarsNumber(result.indexed)}`);
      console.log(`  Took:              ${(result.elapsedMs / 1000).toFixed(1)}s`);
      console.log(`  Data:              ${starsDataDir()}`);
    }));

  ghStars
    .command('fetch-readmes')
    .description('Fetch README text and language data for synced GitHub stars (requires gh auth)')
    .option('--limit <n>', 'Only fetch up to N repos', (v: string) => Number(v))
    .option('--concurrency <n>', 'Parallel GitHub API requests', (v: string) => Number(v), 4)
    .option('--force', 'Re-fetch repos even when readme_status is already set', false)
    .option('--no-languages', 'Skip GitHub languages endpoint enrichment')
    .action(safe(async (options) => {
      if (!requireStarsData()) return;
      const result = await fetchStarsReadmes({
        limit: Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined,
        concurrency: Number.isFinite(options.concurrency) && options.concurrency > 0 ? options.concurrency : undefined,
        force: Boolean(options.force),
        fetchLanguages: options.languages !== false,
        onProgress: (done, total, id, status) => {
          process.stderr.write(`  ${done}/${total} ${id} (${status})\n`);
        },
      });
      console.log('');
      console.log(`  Total:      ${formatStarsNumber(result.total)}`);
      console.log(`  README ok:  ${formatStarsNumber(result.ok)}`);
      console.log(`  No README:  ${formatStarsNumber(result.noReadme)}`);
      console.log(`  Failed:     ${formatStarsNumber(result.fail)}`);
      console.log(`  Took:       ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  ghStars
    .command('classify')
    .description('Classify starred GitHub repos by category and domain using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify up to N repos', (v: string) => Number(v))
    .option('--all', 'Re-classify repos that already have values', false)
    .action(safe(async (options) => {
      if (!requireStarsData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

      const catStart = Date.now();
      process.stderr.write('Classifying starred repo categories with LLM (batches of 25)...\n');
      const catResult = await classifyStarsCategoriesWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - catStart) / 1000);
          process.stderr.write(`  Categories: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nEngine: ${catResult.engine}`);
      console.log(`Categories: ${catResult.classified}/${catResult.total} classified${catResult.failed ? ` (${catResult.failed} failed)` : ''}`);

      const domStart = Date.now();
      process.stderr.write('\nClassifying starred repo domains with LLM (batches of 25)...\n');
      const domResult = await classifyStarsDomainsWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - domStart) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`Domains: ${domResult.classified}/${domResult.total} classified${domResult.failed ? ` (${domResult.failed} failed)` : ''}`);
    }));

  ghStars
    .command('search <query...>')
    .description('Full-text search starred GitHub repos')
    .option('--language <name>', 'Filter by primary language')
    .option('--topic <slug>', 'Filter by repo topic')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 25)
    .action(safe(async (parts: string[], options) => {
      if (!requireStarsData()) return;
      const results = await searchStars({
        query: parts.join(' '),
        language: options.language,
        topic: options.topic,
        category: options.category,
        domain: options.domain,
        limit: options.limit,
      });
      console.log(`\n  ${results.length} results\n`);
      for (const result of results) {
        console.log(`  ★${formatStarsNumber(result.stars)} ${result.id}`);
        console.log(`    ${result.url}`);
        console.log(`    ${result.language ?? '—'} · ${result.primaryCategory ?? '—'} · ${result.primaryDomain ?? '—'}`);
        if (result.description) console.log(`    ${result.description}`);
        if (result.snippet) console.log(`    ${result.snippet}`);
        console.log('');
      }
    }));

  ghStars
    .command('list')
    .description('List starred GitHub repos with filters')
    .option('--query <query>', 'Text query')
    .option('--language <name>', 'Filter by primary language')
    .option('--topic <slug>', 'Filter by repo topic')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--archived', 'Only archived repos')
    .option('--fork', 'Only forked repos')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 50)
    .option('--offset <n>', 'Offset into results', (v: string) => Number(v), 0)
    .option('--json', 'JSON output')
    .action(safe(async (options) => {
      if (!requireStarsData()) return;
      const items = await listStars({
        query: options.query,
        language: options.language,
        topic: options.topic,
        category: options.category,
        domain: options.domain,
        archived: options.archived ? true : undefined,
        fork: options.fork ? true : undefined,
        limit: options.limit,
        offset: options.offset,
      });
      if (options.json) {
        console.log(JSON.stringify(items, null, 2));
        return;
      }
      console.log(`\n  ${items.length} repos\n`);
      for (const item of items) {
        const flags = [item.archived ? 'archived' : '', item.fork ? 'fork' : '', item.readmeStatus ? `readme:${item.readmeStatus}` : '']
          .filter(Boolean)
          .join(' · ');
        console.log(`  ★${formatStarsNumber(item.stars)} ${item.id}`);
        console.log(`    ${item.language ?? '—'} · ${item.primaryCategory ?? '—'} · ${item.primaryDomain ?? '—'}`);
        if (item.description) console.log(`    ${item.description}`);
        if (item.topics) console.log(`    topics: ${summarizeTopics(item.topics)}`);
        console.log(`    starred ${formatStarsDate(item.starredAt)} · pushed ${formatStarsDate(item.pushedAt)}${flags ? ` · ${flags}` : ''}`);
        console.log(`    ${item.url}`);
        console.log('');
      }
    }));

  ghStars
    .command('show <repo>')
    .description('Show one starred GitHub repo in detail')
    .option('--json', 'JSON output')
    .action(safe(async (repo: string, options) => {
      if (!requireStarsData()) return;
      const item = await getStarById(repo);
      if (!item) {
        console.log(`  Repo not found: ${repo}`);
        process.exitCode = 1;
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(item, null, 2));
        return;
      }
      console.log(`${item.id} · ${item.url}`);
      if (item.description) console.log(item.description);
      console.log(`language: ${item.language ?? '—'}`);
      console.log(`stars: ${formatStarsNumber(item.stars)} · forks: ${formatStarsNumber(item.forks)} · open issues: ${formatStarsNumber(item.openIssues)}`);
      console.log(`license: ${item.license ?? '—'} · homepage: ${item.homepage ?? '—'}`);
      console.log(`category: ${item.primaryCategory ?? '—'} · domain: ${item.primaryDomain ?? '—'}`);
      console.log(`starred: ${formatStarsDate(item.starredAt)} · pushed: ${formatStarsDate(item.pushedAt)} · synced: ${formatStarsDate(item.lastSyncedAt)}`);
      if (item.topics) console.log(`topics: ${item.topics}`);
      if (item.languagesJson) console.log(`languages_json: ${item.languagesJson}`);
      if (item.readmeStatus) console.log(`readme_status: ${item.readmeStatus}`);
      if (item.unstarredAt) console.log(`unstarred_at: ${item.unstarredAt}`);
      if (item.readmeText) {
        console.log('\nREADME\n');
        console.log(item.readmeText);
      }
    }));

  ghStars
    .command('stats')
    .description('Show aggregate stats for your starred GitHub repos')
    .action(safe(async () => {
      if (!requireStarsData()) return;
      const stats = await getStarsStats();
      console.log(`\n  Total: ${formatStarsNumber(stats.total)}  Classified: ${formatStarsNumber(stats.classified)}  README ok: ${formatStarsNumber(stats.withReadme)}`);
      console.log(`  Active: ${formatStarsNumber(stats.active)}  Archived: ${formatStarsNumber(stats.archived)}  Forked: ${formatStarsNumber(stats.forked)}`);
      console.log(`  Range: ${formatStarsDate(stats.oldest)} → ${formatStarsDate(stats.newest)}`);
      console.log('\n  Top languages:');
      for (const entry of stats.topLanguages) console.log(`    ${entry.language.padEnd(20)} ${entry.count}`);
      console.log('\n  Top topics:');
      for (const entry of stats.topTopics) console.log(`    ${entry.topic.padEnd(20)} ${entry.count}`);
    }));

  registerDistributionCommand(
    ghStars,
    'categories',
    'Show starred GitHub repo category distribution',
    requireStarsData,
    () => getStarsCategoryCounts(),
    printStarsDistribution,
  );

  registerDistributionCommand(
    ghStars,
    'domains',
    'Show starred GitHub repo domain distribution',
    requireStarsData,
    () => getStarsDomainCounts(),
    printStarsDistribution,
  );

  ghStars
    .command('md')
    .description('Export starred GitHub repos as markdown notes')
    .option('-o, --output <dir>', 'Output directory')
    .option('--overwrite', 'Overwrite existing notes', false)
    .option('--only-classified', 'Only export classified repos', false)
    .action(safe(async (options) => {
      const result = await exportStarsMd({
        outputDir: options.output,
        overwrite: options.overwrite,
        onlyClassified: options.onlyClassified,
      });
      console.log(`\n  Exported ${result.exported} notes (${result.skipped} skipped)`);
      console.log(`  Output:  ${result.outputDir}`);
    }));

  registerPathCommand(ghStars, 'Print the Stars data directory', starsDataDir);

  ghStars
    .command('status')
    .description('Show Stars data, cache/index paths, and sync status')
    .action(safe(async () => {
      const hasData = fs.existsSync(starsCachePath()) || fs.existsSync(starsIndexPath());
      const meta = readStarsMeta();
      const stats = hasData ? await getStarsStats() : null;
      console.log(`\n  Data dir:      ${starsDataDir()}`);
      console.log(`  Cache file:    ${fs.existsSync(starsCachePath()) ? starsCachePath() : '(missing)'}`);
      console.log(`  Search index:  ${fs.existsSync(starsIndexPath()) ? starsIndexPath() : '(missing)'}`);
      console.log(`  Markdown dir:  ${starsMdDir()}`);
      console.log(`  gh auth:      ${ghAuthSummary()}`);
      console.log(`  Last sync:     ${formatStarsDate((meta?.lastSyncedAt as string | undefined) ?? null)}`);
      if (meta) {
        console.log(`  Last sync totals: api=${formatStarsNumber(Number(meta.totalFromApi ?? 0))} added=${formatStarsNumber(Number(meta.added ?? 0))} updated=${formatStarsNumber(Number(meta.updated ?? 0))} unstarred=${formatStarsNumber(Number(meta.unstarred ?? 0))}`);
      }
      if (stats) {
        console.log(`  Indexed repos: ${formatStarsNumber(stats.total)} active (${formatStarsNumber(stats.classified)} classified, ${formatStarsNumber(stats.withReadme)} with README)`);
      } else {
        console.log('  Indexed repos: 0 active');
      }
    }));

  // ── web ──────────────────────────────────────────────────────────────────

  const web = program
    .command('web')
    .description('Browser bookmarks commands');

  web
    .command('sync')
    .description('Sync browser bookmarks into the local Web cache and index')
    .action(safe(async () => {
      const start = Date.now();
      process.stderr.write('Syncing browser bookmarks...\n');
      const result = await syncWebBookmarks({});
      console.log('');
      console.log(`  Chrome:    ${result.chromeFile ? `${result.chromeCount} bookmarks (${result.chromeFile})` : 'no bookmarks file found — skipped'}`);
      console.log(`  Firefox:   ${result.firefoxProfile ? `${result.firefoxCount} bookmarks (${result.firefoxProfile})` : 'no profile found — skipped'}`);
      console.log(`  Merged:    ${result.mergedCount} unique URLs (${result.dedupedFromBoth} present in both)`);
      console.log(`  Indexed:   ${result.recordsIndexed} → ${result.dbPath}`);
      console.log(`  Cache:     ${result.cachePath}`);
      console.log(`  Took:      ${((Date.now() - start) / 1000).toFixed(1)}s`);
    }));

  web
    .command('stats')
    .description('Show aggregate stats for your synced browser bookmarks')
    .action(safe(async () => {
      if (!requireWebData()) return;
      const stats = await getWebStats();
      console.log(`\n  Total: ${stats.total}  Classified: ${stats.classified}  Unique hosts: ${stats.uniqueHosts}`);
      console.log(`  Fetch: ok=${stats.fetchedOk} fail=${stats.fetchedFail} unfetched=${stats.unfetched}`);
      console.log(`  Range: ${formatStarsDate(stats.oldest)} → ${formatStarsDate(stats.newest)}`);
      console.log('\n  By source:');
      for (const [source, count] of Object.entries(stats.bySource)) {
        console.log(`    ${source.padEnd(10)} ${count}`);
      }
      console.log('\n  Top hosts:');
      for (const entry of stats.topHosts) {
        console.log(`    ${entry.host.padEnd(35)} ${entry.count}`);
      }
    }));

  web
    .command('list')
    .description('List synced browser bookmarks with filters')
    .option('-q, --query <text>', 'Substring match on title, fetched text, or URL')
    .option('--host <host>', 'Filter by host')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--source <src>', 'chrome | firefox | both')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 50)
    .option('--offset <n>', 'Offset into results', (v: string) => Number(v), 0)
    .option('--json', 'JSON output')
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const items = await listWebBookmarks({
        query: options.query,
        host: options.host,
        category: options.category,
        domain: options.domain,
        source: options.source,
        limit: options.limit,
        offset: options.offset,
      });
      const total = await countWebBookmarks({
        query: options.query,
        host: options.host,
        category: options.category,
        domain: options.domain,
        source: options.source,
      });
      if (options.json) {
        console.log(JSON.stringify({ total, items }, null, 2));
        return;
      }
      console.log(`\n  Showing ${items.length} of ${total} matching bookmarks\n`);
      for (const item of items) {
        const tag = [item.primaryCategory, item.primaryDomain].filter(Boolean).join('/');
        console.log(`  • ${item.title || '(untitled)'}`);
        console.log(`    ${item.url}`);
        console.log(`    [${item.source}] ${item.host}${tag ? ' · ' + tag : ''}${item.folderPath ? ' · ' + item.folderPath : ''}`);
        console.log('');
      }
    }));

  web
    .command('search <query...>')
    .description('Full-text search across bookmark titles and fetched page content')
    .option('--host <host>', 'Filter by host')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 25)
    .option('--json', 'JSON output')
    .action(safe(async (parts: string[], options) => {
      if (!requireWebData()) return;
      const query = parts.join(' ');
      const results = await searchWebBookmarks({
        query,
        host: options.host,
        category: options.category,
        domain: options.domain,
        limit: options.limit,
      });
      if (results.length === 0 && !options.json) {
        console.log(`\n  No results for "${query}"\n`);
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }
      console.log(`\n  ${results.length} results for "${query}"\n`);
      for (const result of results) {
        console.log(`  • ${result.title || '(untitled)'}`);
        console.log(`    ${result.url}`);
        console.log(`    [${result.source}] ${result.host}${result.folderPath ? ' · ' + result.folderPath : ''}`);
        if (result.primaryCategory || result.primaryDomain) {
          console.log(`    ${result.primaryCategory ?? '—'} · ${result.primaryDomain ?? '—'}`);
        }
        if (result.snippet) console.log(`    ${result.snippet}`);
        console.log('');
      }
    }));

  web
    .command('show <id>')
    .description('Show one bookmark in detail')
    .option('--json', 'JSON output')
    .action(safe(async (id: string, options) => {
      if (!requireWebData()) return;
      const item = await getWebBookmarkById(id);
      if (!item) {
        console.log(`  Bookmark not found: ${id}`);
        process.exitCode = 1;
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(item, null, 2));
        return;
      }
      console.log(`${item.title || '(untitled)'} · ${item.url}`);
      console.log(`id: ${item.id}`);
      console.log(`source: ${item.source}`);
      console.log(`host: ${item.host}`);
      console.log(`folder: ${item.folderPath ?? '—'}`);
      console.log(`date_added: ${item.dateAdded ?? '—'}`);
      console.log(`fetched: ${item.fetchedStatus ?? 'never'}${item.fetchedAt ? ' @ ' + item.fetchedAt : ''}`);
      console.log(`category: ${item.primaryCategory ?? '—'}`);
      console.log(`domain: ${item.primaryDomain ?? '—'}`);
      if (item.waybackUrl) console.log(`wayback: ${item.waybackUrl}`);
      if (item.fetchedTitle) console.log(`page_title: ${item.fetchedTitle}`);
      if (item.fetchedText) console.log(`page_excerpt: ${item.fetchedText.slice(0, 240).replace(/\s+/g, ' ')}${item.fetchedText.length > 240 ? '…' : ''}`);
    }));

  web
    .command('categories')
    .description('Show browser bookmark category distribution')
    .action(safe(async () => {
      if (!requireWebData()) return;
      printWebDistribution(await getWebCategoryCounts());
    }));

  web
    .command('domains')
    .description('Show browser bookmark domain distribution')
    .action(safe(async () => {
      if (!requireWebData()) return;
      printWebDistribution(await getWebDomainCounts());
    }));

  web
    .command('sample <category>')
    .description('Sample bookmarks from a category')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 10)
    .action(safe(async (category: string, options) => {
      if (!requireWebData()) return;
      const items = await sampleWebByCategory(category, options.limit);
      if (items.length === 0) {
        console.log(`  No bookmarks with category "${category}".`);
        return;
      }
      for (const item of items) {
        console.log(`  • ${item.title || '(untitled)'}  [${item.host}]`);
        console.log(`    ${item.url}`);
      }
    }));

  web
    .command('classify')
    .description('Classify browser bookmarks by category and domain using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify N bookmarks', (v: string) => Number(v))
    .option('--all', 'Re-classify everything', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

      const catStart = Date.now();
      process.stderr.write('Classifying browser bookmark categories with LLM (batches of 30)...\n');
      const catResult = await classifyWebCategoriesWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - catStart) / 1000);
          process.stderr.write(`  Categories: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nEngine: ${catResult.engine}`);
      console.log(`Categories: ${catResult.classified}/${catResult.total} classified${catResult.failed ? ` (${catResult.failed} failed)` : ''}`);

      const domStart = Date.now();
      process.stderr.write('\nClassifying browser bookmark domains with LLM...\n');
      const domResult = await classifyWebDomainsWithLlm({
        engine,
        all: options.all ?? false,
        selectIds: catResult.classifiedIds.length > 0 ? catResult.classifiedIds : undefined,
        limit: catResult.classifiedIds.length > 0 ? undefined : limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - domStart) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`Domains: ${domResult.classified}/${domResult.total} classified${domResult.failed ? ` (${domResult.failed} failed)` : ''}`);
    }));

  web
    .command('classify-domains')
    .description('Classify browser bookmarks by subject domain only using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify N bookmarks', (v: string) => Number(v))
    .option('--all', 'Re-classify everything', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;
      const start = Date.now();
      process.stderr.write('Classifying browser bookmark domains with LLM...\n');
      const result = await classifyWebDomainsWithLlm({
        engine,
        limit,
        all: options.all ?? false,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - start) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nEngine: ${result.engine}`);
      console.log(`Domains: ${result.classified}/${result.total} classified${result.failed ? ` (${result.failed} failed)` : ''}`);
    }));

  web
    .command('md')
    .description('Export browser bookmarks as markdown notes')
    .option('-o, --output <dir>', 'Output directory')
    .option('--overwrite', 'Overwrite existing notes', false)
    .option('--only-classified', 'Only export classified bookmarks', false)
    .option('--skip-low-value', 'Skip low-value bookmarks', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const result = await exportWebMd({
        outputDir: options.output,
        overwrite: options.overwrite,
        onlyClassified: options.onlyClassified,
        skipLowValue: options.skipLowValue,
      });
      console.log(`\n  Exported ${result.exported} notes (${result.skipped} skipped)`);
      console.log(`  Output:  ${result.outputDir}`);
    }));

  web
    .command('fetch-pages')
    .description('Fetch bookmark pages via Lightpanda and store extracted text')
    .option('--limit <n>', 'Maximum bookmarks to fetch this run', (v: string) => Number(v))
    .option('--concurrency <n>', 'Parallel Lightpanda processes', (v: string) => Number(v), 4)
    .option('--timeout <ms>', 'Per-page timeout in milliseconds', (v: string) => Number(v), 30000)
    .option('--host <host>', 'Only fetch bookmarks from this host')
    .option('--force', 'Re-fetch even bookmarks that already have content', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const start = Date.now();
      let lastReport = start;
      const result = await fetchWebPages({
        limit: options.limit,
        concurrency: options.concurrency,
        timeoutMs: options.timeout,
        hostFilter: options.host,
        force: Boolean(options.force),
        onProgress: (done, total, url, status) => {
          const now = Date.now();
          if (now - lastReport >= 1000 || done === total) {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const elapsed = Math.round((now - start) / 1000);
            process.stderr.write(`  ${done}/${total} (${pct}%) | ${elapsed}s | ${status} | ${url.slice(0, 60)}\n`);
            lastReport = now;
          }
        },
      });
      console.log('');
      console.log(`  Fetched: ${result.ok}/${result.total} ok, ${result.fail} failed, ${result.timeout} timed out`);
      console.log(`  Took:    ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  web
    .command('fetch-wayback')
    .description('Recover dead bookmark content via the Wayback Machine')
    .option('--limit <n>', 'Maximum bookmarks to attempt', (v: string) => Number(v))
    .option('--concurrency <n>', 'Parallel workers', (v: string) => Number(v), 2)
    .option('--timeout <ms>', 'Per-page timeout in milliseconds', (v: string) => Number(v), 30000)
    .option('--max-age-days <n>', 'Skip snapshots older than N days', (v: string) => Number(v))
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const start = Date.now();
      let lastReport = start;
      const result = await fetchWebWayback({
        limit: options.limit,
        concurrency: options.concurrency,
        timeoutMs: options.timeout,
        maxAgeDays: options.maxAgeDays,
        onProgress: (done, total, url, status) => {
          const now = Date.now();
          if (now - lastReport >= 2000 || done === total) {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const elapsed = Math.round((now - start) / 1000);
            process.stderr.write(`  ${done}/${total} (${pct}%) | ${elapsed}s | ${status} | ${url.slice(0, 55)}\n`);
            lastReport = now;
          }
        },
      });
      console.log('');
      console.log(`  Recovered:    ${result.recovered}/${result.total} via Wayback snapshots`);
      console.log(`  No snapshot:  ${result.noSnapshot}`);
      console.log(`  Failed:       ${result.failed}`);
      console.log(`  Took:         ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  web
    .command('prune')
    .description('Mark low-value browser bookmarks so classify can skip them')
    .action(safe(async () => {
      if (!requireWebData()) return;
      const result = await pruneLowValueWebBookmarks();
      console.log('');
      console.log(`  Pruned ${result.total} low-value bookmarks:`);
      console.log(`    login pages:    ${result.loginPages}`);
      console.log(`    dashboards:     ${result.dashboards}`);
      console.log(`    untitled:       ${result.untitled}`);
      console.log(`    junk hosts:     ${result.junkHosts}`);
      console.log(`    craigslist:     ${result.craigslist}`);
      console.log(`    empty content:  ${result.emptyContent}`);
    }));

  web
    .command('simplify')
    .description('Analyze your browser bookmark library: dead links, duplicates, low-value, reorganization ideas')
    .option('--propose-taxonomy', 'Use LLM to propose a folder hierarchy', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const engine = options.proposeTaxonomy ? await resolveEngine() : undefined;
      process.stderr.write('Analyzing browser bookmarks...\n');
      const report = await analyzeWebBookmarks({
        proposeTaxonomy: options.proposeTaxonomy,
        engine,
      });
      console.log(formatWebSimplifyReportForTest(report));
    }));

  web
    .command('export')
    .description('Export browser bookmarks as Netscape HTML organized by the current taxonomy mapping')
    .option('-o, --output <path>', 'Output file path', 'bookmarks-reorganized.html')
    .option('--prune-dead', 'Exclude dead links', false)
    .option('--prune-low-value', 'Exclude low-value bookmarks', false)
    .option('--include-wayback', 'Use Wayback URLs for recovered dead links', false)
    .option('--keep-originals', 'Also include bookmarks under their original browser folders', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const result = await exportWebHtml({
        pruneDead: options.pruneDead,
        pruneLowValue: options.pruneLowValue,
        includeWayback: options.includeWayback,
        keepOriginalFolders: options.keepOriginals,
      });
      fs.writeFileSync(options.output, result.html, 'utf8');
      console.log(`\n  Exported ${result.count} bookmarks → ${options.output}`);
    }));

  web
    .command('path')
    .description('Print the Web data directory')
    .action(() => {
      console.log(webDataDir());
    });

  web
    .command('status')
    .description('Show Web data, cache/index paths, and sync status')
    .action(safe(async () => {
      const hasData = fs.existsSync(bookmarksCachePath()) || fs.existsSync(bookmarksIndexPath());
      const meta = readWebMeta();
      const stats = hasData ? await getWebStats() : null;
      console.log(`\n  Data dir:           ${webDataDir()}`);
      console.log(`  Cache file:         ${fs.existsSync(bookmarksCachePath()) ? bookmarksCachePath() : '(missing)'}`);
      console.log(`  Search index:       ${fs.existsSync(bookmarksIndexPath()) ? bookmarksIndexPath() : '(missing)'}`);
      console.log(`  Markdown dir:       ${webMdDir()}`);
      console.log(`  Lightpanda:         ${lightpandaSummary()}`);
      console.log(`  Last sync:          ${formatStarsDate((meta?.lastSyncedAt as string | undefined) ?? null)}`);
      if (meta) {
        console.log(`  Last sync totals:   chrome=${Number(meta.chromeCount ?? 0)} firefox=${Number(meta.firefoxCount ?? 0)} merged=${Number(meta.mergedCount ?? 0)} both=${Number(meta.dedupedFromBoth ?? 0)}`);
      }
      console.log(`  Indexed bookmarks:  ${stats ? `${stats.total} (${stats.classified} classified, ${stats.fetchedOk} fetched)` : '0'}`);
    }));

  // ── hidden backward-compat aliases ────────────────────────────────────

  const bookmarksAlias = program.command('bookmarks').description('(alias) Bookmark commands').helpOption(false);
  for (const cmd of ['sync', 'search', 'list', 'show', 'stats', 'viz', 'classify', 'classify-domains',
    'categories', 'domains', 'folders', 'model', 'index', 'auth', 'status', 'path', 'sample', 'fetch-media']) {
    bookmarksAlias.command(cmd).description(`Alias for: ft ${cmd}`).allowUnknownOption(true)
      .action(async () => {
        const args = ['node', 'ft', cmd, ...process.argv.slice(4)];
        await program.parseAsync(args);
      });
  }
  bookmarksAlias.command('enable').description('Alias for: ft sync').action(async () => {
    const args = ['node', 'ft', 'sync', ...process.argv.slice(4)];
    await program.parseAsync(args);
  });

  program.on('afterHelp', showCachedUpdateNotice);

  return program;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const program = buildCli();
  program.hook('postAction', async () => { await checkForUpdate(); });
  await program.parseAsync(process.argv);
}
