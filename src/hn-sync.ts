import https from 'node:https';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { openDb, saveDb } from './db.js';
import { writeJsonLines } from './fs.js';
import { ensureHnDataDir, storiesCachePath, storiesIndexPath } from './hn-paths.js';
import { detectFirefoxProfileDir, ensureFirefoxCookieBackendAvailable } from './firefox-cookies.js';

const require = createRequire(import.meta.url);

const HN_BASE = 'https://news.ycombinator.com';
const FIREBASE_BASE = 'https://hacker-news.firebaseio.com/v0';
const HN_FIREFOX_COOKIE_SQL = `
  SELECT value
  FROM moz_cookies
  WHERE name = 'user'
    AND host IN ('.news.ycombinator.com', 'news.ycombinator.com')
  ORDER BY CASE host
    WHEN '.news.ycombinator.com' THEN 0
    WHEN 'news.ycombinator.com' THEN 1
    ELSE 2
  END
  LIMIT 1;
`;

type StorySource = 'favorites' | 'upvoted' | 'both';

export interface StoryRecord {
  id: string;
  hnUrl: string;
  url: string | null;
  title: string;
  author: string | null;
  score: number;
  comments: number;
  time: string | null;
  source: StorySource;
  host: string;
  fetchedText: string | null;
  fetchedStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
  lastSyncedAt: string;
}

export interface HnSyncOptions {
  username?: string;
  cookie?: string;
  firefoxProfileDir?: string;
  skipUpvoted?: boolean;
  skipFavorites?: boolean;
  onProgress?: (msg: string) => void;
}

export interface HnSyncResult {
  favoritesCount: number;
  upvotedCount: number;
  totalStories: number;
  enriched: number;
  failed: number;
  elapsedMs: number;
}

interface SqliteRow {
  [key: string]: unknown;
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { all(...params: unknown[]): SqliteRow[] };
    close(): void;
  };
}

interface HnSyncDependencies {
  fetchPage?: (url: string, cookie?: string) => Promise<string>;
  fetchFirebaseItem?: (id: number) => Promise<any>;
  getHnCookie?: (profileDir?: string) => Promise<string | null>;
  buildIndex?: () => Promise<{ recordCount: number }>;
  sleep?: (ms: number) => Promise<void>;
}

let nodeSqliteModule: NodeSqliteModule | null | undefined;

function loadNodeSqlite(): NodeSqliteModule | null {
  if (nodeSqliteModule !== undefined) return nodeSqliteModule;
  try {
    nodeSqliteModule = require('node:sqlite') as NodeSqliteModule;
  } catch {
    nodeSqliteModule = null;
  }
  return nodeSqliteModule;
}

function createFirefoxSnapshot(dbPath: string): { snapshotPath: string; cleanup: () => void } {
  const snapshotDir = mkdtempSync(join(tmpdir(), 'ft-hn-ff-cookies-'));
  const snapshotPath = join(snapshotDir, basename(dbPath));

  try {
    copyFileSync(dbPath, snapshotPath);

    const walPath = dbPath + '-wal';
    const shmPath = dbPath + '-shm';
    if (existsSync(walPath)) copyFileSync(walPath, snapshotPath + '-wal');
    if (existsSync(shmPath)) copyFileSync(shmPath, snapshotPath + '-shm');

    return {
      snapshotPath,
      cleanup: () => rmSync(snapshotDir, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(snapshotDir, { recursive: true, force: true });
    throw error;
  }
}

function readHnCookieWithNodeSqlite(snapshotPath: string): string | null | undefined {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return undefined;

  const db = new sqlite.DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const rows = db.prepare(HN_FIREFOX_COOKIE_SQL).all();
    const value = rows[0]?.value;
    if (value === undefined || value === null) return null;
    return typeof value === 'string' ? value : String(value);
  } finally {
    db.close();
  }
}

function readHnCookieWithSqlite3(snapshotPath: string): string | null {
  const output = execFileSync('sqlite3', ['-json', snapshotPath, HN_FIREFOX_COOKIE_SQL], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10000,
  }).trim();

  if (!output || output === '[]') return null;

  const rows = JSON.parse(output) as Array<{ value?: unknown }>;
  const value = rows[0]?.value;
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : String(value);
}

function buildFirefoxReadError(dbPath: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const needsNativeSqliteHint =
    process.platform === 'win32' &&
    /sqlite3|ENOENT/i.test(message);
  return new Error(
    `Could not read Firefox cookies database.\n` +
    `Path: ${dbPath}\n` +
    `Error: ${message}\n` +
    (needsNativeSqliteHint
      ? 'Fix: Use Node.js 22.5+ on Windows, or install sqlite3 on PATH.\n'
      : '') +
    'If Firefox is open, try closing it and retrying, or pass --cookie explicitly.'
  );
}

function detectHnFirefoxProfileDir(): string | null {
  try {
    return detectFirefoxProfileDir();
  } catch {
    return null;
  }
}

export function extractHnFirefoxUserCookie(profileDir?: string): string | null {
  const dir = profileDir ?? detectHnFirefoxProfileDir();
  if (!dir) return null;

  const dbPath = join(dir, 'cookies.sqlite');
  if (!existsSync(dbPath)) return null;

  ensureFirefoxCookieBackendAvailable();

  const { snapshotPath, cleanup } = createFirefoxSnapshot(dbPath);
  try {
    const nativeValue = readHnCookieWithNodeSqlite(snapshotPath);
    if (nativeValue !== undefined) return nativeValue;
    return readHnCookieWithSqlite3(snapshotPath);
  } catch (error) {
    throw buildFirefoxReadError(dbPath, error);
  } finally {
    cleanup();
  }
}

export async function getHnCookie(profileDir?: string): Promise<string | null> {
  return extractHnFirefoxUserCookie(profileDir);
}

async function resolveUpvotedCookie(
  opts: HnSyncOptions,
  resolveHnCookie: (profileDir?: string) => Promise<string | null>,
): Promise<{ cookie: string | null; source: 'provided' | 'firefox' | 'none' }> {
  if (opts.cookie) {
    return { cookie: opts.cookie, source: 'provided' };
  }

  const cookie = await resolveHnCookie(opts.firefoxProfileDir);
  if (cookie) {
    return { cookie, source: 'firefox' };
  }

  return { cookie: null, source: 'none' };
}

function inferHnUsernameFromCookie(cookie: string | null | undefined): string | null {
  if (!cookie) return null;
  const raw = cookie.split('&', 1)[0]?.trim();
  return raw ? raw : null;
}

async function httpGet(url: string, cookie?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'User-Agent': 'fieldtheory-hn-cli/0.1' };
    if (cookie) headers.Cookie = `user=${cookie}`;

    const req = https.get(url, { headers, timeout: 30000 }, (res) => {
      if ((res.statusCode === 301 || res.statusCode === 302) && res.headers.location) {
        resolve(httpGet(new URL(res.headers.location, url).toString(), cookie));
        return;
      }

      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => resolve(data));
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

async function firebaseGet(itemId: number): Promise<any> {
  return new Promise((resolve, reject) => {
    https.get(`${FIREBASE_BASE}/item/${itemId}.json`, { timeout: 15000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(null);
        }
      });
    }).on('error', reject);
  });
}

function extractHnStoryIds(html: string): number[] {
  const ids: number[] = [];
  const re = /class="athing submission" id="(\d+)"/g;
  let match: RegExpExecArray | null;

  while ((match = re.exec(html)) !== null) {
    ids.push(Number(match[1]));
  }

  return ids;
}

function extractHnHost(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return '';
  }
}

function mergeHnStorySources(favoriteIds: number[], upvotedIds: number[]): Array<{ id: number; source: StorySource }> {
  const merged = new Map<number, StorySource>();

  for (const id of favoriteIds) {
    merged.set(id, 'favorites');
  }

  for (const id of upvotedIds) {
    const prior = merged.get(id);
    merged.set(id, prior === 'favorites' ? 'both' : 'upvoted');
  }

  return [...merged.entries()].map(([id, source]) => ({ id, source }));
}

async function scrapeAllPages(
  baseUrl: string,
  fetchPage: (url: string, cookie?: string) => Promise<string>,
  sleep: (ms: number) => Promise<void>,
  cookie?: string,
): Promise<number[]> {
  const allIds: number[] = [];
  let page = 1;

  while (true) {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const url = page === 1 ? baseUrl : `${baseUrl}${sep}p=${page}`;
    const html = await fetchPage(url, cookie);
    const ids = extractHnStoryIds(html);
    if (ids.length === 0) break;

    allIds.push(...ids);
    if (ids.length < 30) break;

    page += 1;
    await sleep(1000);
  }

  return allIds;
}

async function enrichStory(
  id: number,
  source: StorySource,
  syncedAt: string,
  fetchFirebaseItem: (id: number) => Promise<any>,
): Promise<StoryRecord | null> {
  const item = await fetchFirebaseItem(id);
  if (!item || item.type !== 'story') return null;

  return {
    id: String(item.id),
    hnUrl: `https://news.ycombinator.com/item?id=${item.id}`,
    url: item.url ?? null,
    title: item.title ?? '(untitled)',
    author: item.by ?? null,
    score: item.score ?? 0,
    comments: item.descendants ?? 0,
    time: item.time ? new Date(item.time * 1000).toISOString() : null,
    source,
    host: item.url ? extractHnHost(item.url) : 'news.ycombinator.com',
    fetchedText: null,
    fetchedStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: syncedAt,
  };
}

function readStoryCache(cachePath: string): StoryRecord[] {
  if (!fs.existsSync(cachePath)) return [];

  const records: StoryRecord[] = [];
  for (const line of fs.readFileSync(cachePath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as StoryRecord);
    } catch {
      continue;
    }
  }
  return records;
}

async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<(R | null)[]> {
  const results: (R | null)[] = new Array(items.length).fill(null);
  let cursor = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;

      try {
        results[index] = await fn(items[index]);
      } catch {
        results[index] = null;
      }
    }
  });

  await Promise.all(workers);
  return results;
}

function ensureStoriesSchema(db: Awaited<ReturnType<typeof openDb>>): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS stories (
      id               TEXT PRIMARY KEY,
      hn_url           TEXT NOT NULL,
      url              TEXT,
      title            TEXT NOT NULL,
      author           TEXT,
      score            INTEGER NOT NULL DEFAULT 0,
      comments         INTEGER NOT NULL DEFAULT 0,
      time             TEXT,
      source           TEXT NOT NULL,
      host             TEXT,
      fetched_text     TEXT,
      fetched_status   TEXT,
      categories       TEXT,
      primary_category TEXT,
      domains          TEXT,
      primary_domain   TEXT,
      last_synced_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stories_time ON stories(time);
    CREATE INDEX IF NOT EXISTS idx_stories_host ON stories(host);
    CREATE INDEX IF NOT EXISTS idx_stories_score ON stories(score);
    CREATE INDEX IF NOT EXISTS idx_stories_category ON stories(primary_category);
    CREATE INDEX IF NOT EXISTS idx_stories_domain ON stories(primary_domain);
    CREATE VIRTUAL TABLE IF NOT EXISTS stories_fts USING fts5(
      title, host, fetched_text,
      content='stories', content_rowid='rowid',
      tokenize='porter unicode61'
    );
  `);
}

async function buildStoriesIndex(): Promise<{ recordCount: number }> {
  const dbPath = storiesIndexPath();
  const cachePath = storiesCachePath();
  const db = await openDb(dbPath);
  ensureStoriesSchema(db);

  try {
    if (!fs.existsSync(cachePath)) {
      saveDb(db, dbPath);
      return { recordCount: 0 };
    }

    const existing = new Map<string, Pick<StoryRecord, 'fetchedText' | 'fetchedStatus' | 'categories' | 'primaryCategory' | 'domains' | 'primaryDomain'>>();
    const rows = db.exec(`
      SELECT id, fetched_text, fetched_status, categories, primary_category, domains, primary_domain
      FROM stories
    `);
    if (rows.length > 0) {
      for (const row of rows[0].values) {
        existing.set(String(row[0]), {
          fetchedText: row[1] as string | null,
          fetchedStatus: row[2] as string | null,
          categories: row[3] as string | null,
          primaryCategory: row[4] as string | null,
          domains: row[5] as string | null,
          primaryDomain: row[6] as string | null,
        });
      }
    }

    db.run('DELETE FROM stories');
    db.run('DELETE FROM stories_fts');

    let count = 0;
    for (const record of readStoryCache(cachePath)) {
      const prior = existing.get(record.id);
      db.run(
        `INSERT INTO stories (
          id, hn_url, url, title, author, score, comments, time, source, host,
          fetched_text, fetched_status, categories, primary_category, domains, primary_domain, last_synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.hnUrl,
          record.url,
          record.title,
          record.author,
          record.score,
          record.comments,
          record.time,
          record.source,
          record.host,
          prior?.fetchedText ?? record.fetchedText,
          prior?.fetchedStatus ?? record.fetchedStatus,
          prior?.categories ?? record.categories,
          prior?.primaryCategory ?? record.primaryCategory,
          prior?.domains ?? record.domains,
          prior?.primaryDomain ?? record.primaryDomain,
          record.lastSyncedAt,
        ],
      );
      count += 1;
    }

    db.run(`
      INSERT INTO stories_fts(rowid, title, host, fetched_text)
      SELECT rowid, title, COALESCE(host, ''), COALESCE(fetched_text, '')
      FROM stories
    `);

    saveDb(db, dbPath);
    return { recordCount: count };
  } finally {
    db.close();
  }
}

function preserveEnrichment(nextRecord: StoryRecord, priorRecord: StoryRecord): StoryRecord {
  return {
    ...nextRecord,
    fetchedText: priorRecord.fetchedText,
    fetchedStatus: priorRecord.fetchedStatus,
    categories: priorRecord.categories,
    primaryCategory: priorRecord.primaryCategory,
    domains: priorRecord.domains,
    primaryDomain: priorRecord.primaryDomain,
  };
}

export function extractHnStoryIdsForTest(html: string): number[] {
  return extractHnStoryIds(html);
}

export function extractHnHostForTest(url: string): string {
  return extractHnHost(url);
}

export function mergeHnStorySourcesForTest(favoriteIds: number[], upvotedIds: number[]): Array<[number, StorySource]> {
  return mergeHnStorySources(favoriteIds, upvotedIds).map(({ id, source }) => [id, source]);
}

export async function syncHn(opts: HnSyncOptions, deps: HnSyncDependencies = {}): Promise<HnSyncResult> {
  ensureHnDataDir();

  const fetchPage = deps.fetchPage ?? httpGet;
  const fetchFirebaseItem = deps.fetchFirebaseItem ?? firebaseGet;
  const resolveHnCookie = deps.getHnCookie ?? getHnCookie;
  const buildIndex = deps.buildIndex ?? buildStoriesIndex;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const start = Date.now();
  const syncedAt = new Date().toISOString();
  let favoriteIds: number[] = [];
  let upvotedIds: number[] = [];

  const resolved = !opts.skipUpvoted || !opts.username
    ? await resolveUpvotedCookie(opts, resolveHnCookie)
    : { cookie: null, source: 'none' as const };
  const username = opts.username ?? inferHnUsernameFromCookie(resolved.cookie);
  if (!username) {
    throw new Error('HN username is required. Pass --username, --cookie, or use a Firefox profile with an active HN session.');
  }

  if (!opts.skipFavorites) {
    opts.onProgress?.('Scraping favorites (public)...');
    favoriteIds = await scrapeAllPages(`${HN_BASE}/favorites?id=${username}`, fetchPage, sleep);
    opts.onProgress?.(`  Found ${favoriteIds.length} favorites`);
  }

  if (!opts.skipUpvoted) {
    if (resolved.cookie) {
      const sourceLabel = resolved.source === 'provided'
        ? 'provided cookie'
        : opts.firefoxProfileDir
          ? `Firefox cookie (${opts.firefoxProfileDir})`
          : 'Firefox cookie';
      opts.onProgress?.(`Scraping upvoted (${sourceLabel})...`);
      upvotedIds = await scrapeAllPages(`${HN_BASE}/upvoted?id=${username}`, fetchPage, sleep, resolved.cookie);
      opts.onProgress?.(`  Found ${upvotedIds.length} upvoted stories`);
    } else {
      const firefoxHint = opts.firefoxProfileDir
        ? `No HN cookie found in Firefox profile ${opts.firefoxProfileDir}`
        : 'No HN cookie found in Firefox';
      opts.onProgress?.(`  ${firefoxHint} — skipping upvoted (favorites are public; use --cookie or --firefox-profile-dir)`);
    }
  }

  const mergedStories = mergeHnStorySources(favoriteIds, upvotedIds);
  const existingMap = new Map(readStoryCache(storiesCachePath()).map((record) => [record.id, record]));

  opts.onProgress?.(`Enriching ${mergedStories.length} stories via Firebase API...`);
  const results = await mapConcurrent(mergedStories, 8, async ({ id, source }) => {
    const prior = existingMap.get(String(id));
    const fresh = await enrichStory(id, source, syncedAt, fetchFirebaseItem);
    if (fresh && prior) return preserveEnrichment(fresh, prior);
    return fresh ?? prior ?? null;
  });

  let enriched = 0;
  let failed = 0;
  const stories: StoryRecord[] = [];
  for (const result of results) {
    if (result) {
      stories.push(result);
      enriched += 1;
    } else {
      failed += 1;
    }
  }
  opts.onProgress?.(`  Enriched ${enriched}, failed ${failed}`);

  await writeJsonLines(storiesCachePath(), stories);
  await buildIndex();

  return {
    favoritesCount: favoriteIds.length,
    upvotedCount: upvotedIds.length,
    totalStories: stories.length,
    enriched,
    failed,
    elapsedMs: Date.now() - start,
  };
}
