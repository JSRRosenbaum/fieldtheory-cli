import fs from 'node:fs';
import type { Database } from 'sql.js';
import { openDb, saveDb } from './db.js';
import { bookmarksCachePath, bookmarksIndexPath } from './web-paths.js';

const SCHEMA_VERSION = 1;

export interface BookmarkRecord {
  id: string;
  url: string;
  canonicalUrl: string;
  host: string;
  title: string | null;
  source: 'chrome' | 'firefox' | 'both';
  chromeId?: string | null;
  firefoxId?: number | null;
  folderPath: string | null;
  chromeFolderPath?: string | null;
  firefoxFolderPath?: string | null;
  dateAdded: string | null;
  lastSyncedAt: string;
  fetchedAt?: string | null;
  fetchedStatus?: 'ok' | 'fail' | 'timeout' | 'skipped' | 'wayback' | null;
  fetchedTitle?: string | null;
  fetchedText?: string | null;
  fetchedBytes?: number | null;
  categories?: string | null;
  primaryCategory?: string | null;
  domains?: string | null;
  primaryDomain?: string | null;
  waybackUrl?: string | null;
  waybackStatus?: string | null;
  waybackSnapshotDate?: string | null;
}

export interface SearchOptions {
  query: string;
  host?: string;
  category?: string;
  domain?: string;
  limit?: number;
}

export interface SearchResult {
  id: string;
  url: string;
  title: string | null;
  host: string;
  folderPath: string | null;
  primaryCategory: string | null;
  primaryDomain: string | null;
  source: string;
  snippet: string;
  score: number;
}

export interface ListFilters {
  query?: string;
  host?: string;
  category?: string;
  domain?: string;
  source?: string;
  limit?: number;
  offset?: number;
}

export interface ListItem {
  id: string;
  url: string;
  title: string | null;
  host: string;
  folderPath: string | null;
  source: string;
  dateAdded: string | null;
  primaryCategory: string | null;
  primaryDomain: string | null;
  fetchedStatus: string | null;
}

export interface BuildWebIndexResult {
  recordCount: number;
  dbPath: string;
}

export interface Stats {
  total: number;
  bySource: Record<string, number>;
  uniqueHosts: number;
  fetchedOk: number;
  fetchedFail: number;
  unfetched: number;
  classified: number;
  unclassified: number;
  topHosts: { host: string; count: number }[];
  oldest: string | null;
  newest: string | null;
}

export interface PruneResult {
  total: number;
  loginPages: number;
  dashboards: number;
  untitled: number;
  junkHosts: number;
  craigslist: number;
  emptyContent: number;
}

function columnExists(db: Database, table: string, column: string): boolean {
  try {
    const rows = db.exec(`PRAGMA table_info(${table})`);
    const cols = rows[0]?.values ?? [];
    return cols.some((col) => col[1] === column);
  } catch {
    return false;
  }
}

function ensureColumn(db: Database, table: string, column: string, definition: string): void {
  if (columnExists(db, table, column)) return;
  db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function ensureSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS bookmarks (
      id                  TEXT PRIMARY KEY,
      url                 TEXT NOT NULL,
      canonical_url       TEXT NOT NULL,
      host                TEXT NOT NULL,
      title               TEXT,
      source              TEXT NOT NULL,
      chrome_id           TEXT,
      firefox_id          INTEGER,
      folder_path         TEXT,
      chrome_folder_path  TEXT,
      firefox_folder_path TEXT,
      date_added          TEXT,
      last_synced_at      TEXT NOT NULL,
      fetched_at          TEXT,
      fetched_status      TEXT,
      fetched_title       TEXT,
      fetched_text        TEXT,
      fetched_bytes       INTEGER,
      categories          TEXT,
      primary_category    TEXT,
      domains             TEXT,
      primary_domain      TEXT,
      wayback_url         TEXT,
      wayback_status      TEXT,
      wayback_snapshot_date TEXT
    );
  `);

  ensureColumn(db, 'bookmarks', 'chrome_id', 'TEXT');
  ensureColumn(db, 'bookmarks', 'firefox_id', 'INTEGER');
  ensureColumn(db, 'bookmarks', 'folder_path', 'TEXT');
  ensureColumn(db, 'bookmarks', 'chrome_folder_path', 'TEXT');
  ensureColumn(db, 'bookmarks', 'firefox_folder_path', 'TEXT');
  ensureColumn(db, 'bookmarks', 'date_added', 'TEXT');
  ensureColumn(db, 'bookmarks', 'last_synced_at', 'TEXT');
  ensureColumn(db, 'bookmarks', 'fetched_at', 'TEXT');
  ensureColumn(db, 'bookmarks', 'fetched_status', 'TEXT');
  ensureColumn(db, 'bookmarks', 'fetched_title', 'TEXT');
  ensureColumn(db, 'bookmarks', 'fetched_text', 'TEXT');
  ensureColumn(db, 'bookmarks', 'fetched_bytes', 'INTEGER');
  ensureColumn(db, 'bookmarks', 'categories', 'TEXT');
  ensureColumn(db, 'bookmarks', 'primary_category', 'TEXT');
  ensureColumn(db, 'bookmarks', 'domains', 'TEXT');
  ensureColumn(db, 'bookmarks', 'primary_domain', 'TEXT');
  ensureColumn(db, 'bookmarks', 'wayback_url', 'TEXT');
  ensureColumn(db, 'bookmarks', 'wayback_status', 'TEXT');
  ensureColumn(db, 'bookmarks', 'wayback_snapshot_date', 'TEXT');

  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_canonical ON bookmarks(canonical_url)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_host ON bookmarks(host)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_source ON bookmarks(source)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_date_added ON bookmarks(date_added)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_category ON bookmarks(primary_category)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_domain ON bookmarks(primary_domain)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_fetched_status ON bookmarks(fetched_status)');
  db.run('CREATE INDEX IF NOT EXISTS idx_bookmarks_wayback_status ON bookmarks(wayback_status)');

  db.run(`
    CREATE VIRTUAL TABLE IF NOT EXISTS bookmarks_fts USING fts5(
      title,
      fetched_title,
      fetched_text,
      host,
      content='bookmarks',
      content_rowid='rowid',
      tokenize='porter unicode61'
    );
  `);

  db.run(`INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)`, [String(SCHEMA_VERSION)]);
}

function sanitizeFtsQuery(query: string): string {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/"/g, '').trim())
    .filter(Boolean);

  if (tokens.length === 0) return '""';
  return tokens.map((token) => `"${token}"`).join(' AND ');
}

function buildSearchSnippet(text: string | null | undefined, query: string, maxLen = 180): string {
  const source = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!source) return '';

  const terms = Array.from(new Set(
    query
      .toLowerCase()
      .split(/\s+/)
      .map((term) => term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter(Boolean)
  ));

  if (terms.length === 0) return source.slice(0, maxLen);

  const lower = source.toLowerCase();
  let hit = -1;
  let hitLen = 0;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (hit === -1 || idx < hit)) {
      hit = idx;
      hitLen = term.length;
    }
  }

  if (hit === -1) return source.slice(0, maxLen);

  const context = Math.max(30, Math.floor((maxLen - hitLen) / 2));
  const start = Math.max(0, hit - context);
  const end = Math.min(source.length, hit + hitLen + context);
  let snippet = source.slice(start, end);
  if (start > 0) snippet = '...' + snippet;
  if (end < source.length) snippet += '...';

  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    snippet = snippet.replace(new RegExp(escaped, 'ig'), (match) => `[${match}]`);
  }

  return snippet;
}

function rowToRecord(row: Record<string, unknown>): BookmarkRecord {
  return {
    id: String(row.id ?? ''),
    url: String(row.url ?? ''),
    canonicalUrl: String(row.canonical_url ?? ''),
    host: String(row.host ?? ''),
    title: row.title == null ? null : String(row.title),
    source: String(row.source ?? 'firefox') as BookmarkRecord['source'],
    chromeId: row.chrome_id == null ? null : String(row.chrome_id),
    firefoxId: row.firefox_id == null ? null : Number(row.firefox_id),
    folderPath: row.folder_path == null ? null : String(row.folder_path),
    chromeFolderPath: row.chrome_folder_path == null ? null : String(row.chrome_folder_path),
    firefoxFolderPath: row.firefox_folder_path == null ? null : String(row.firefox_folder_path),
    dateAdded: row.date_added == null ? null : String(row.date_added),
    lastSyncedAt: String(row.last_synced_at ?? ''),
    fetchedAt: row.fetched_at == null ? null : String(row.fetched_at),
    fetchedStatus: row.fetched_status == null ? null : String(row.fetched_status) as BookmarkRecord['fetchedStatus'],
    fetchedTitle: row.fetched_title == null ? null : String(row.fetched_title),
    fetchedText: row.fetched_text == null ? null : String(row.fetched_text),
    fetchedBytes: row.fetched_bytes == null ? null : Number(row.fetched_bytes),
    categories: row.categories == null ? null : String(row.categories),
    primaryCategory: row.primary_category == null ? null : String(row.primary_category),
    domains: row.domains == null ? null : String(row.domains),
    primaryDomain: row.primary_domain == null ? null : String(row.primary_domain),
    waybackUrl: row.wayback_url == null ? null : String(row.wayback_url),
    waybackStatus: row.wayback_status == null ? null : String(row.wayback_status),
    waybackSnapshotDate: row.wayback_snapshot_date == null ? null : String(row.wayback_snapshot_date),
  };
}

export async function openWebBookmarksDb(): Promise<Database> {
  const db = await openDb(bookmarksIndexPath());
  ensureSchema(db);
  return db;
}

export async function buildWebIndex(): Promise<BuildWebIndexResult> {
  const db = await openWebBookmarksDb();
  const cachePath = bookmarksCachePath();

  try {
    if (!fs.existsSync(cachePath)) {
      return { recordCount: 0, dbPath: bookmarksIndexPath() };
    }

    const existing = new Map<string, Pick<BookmarkRecord,
      'fetchedAt' |
      'fetchedStatus' |
      'fetchedTitle' |
      'fetchedText' |
      'fetchedBytes' |
      'categories' |
      'primaryCategory' |
      'domains' |
      'primaryDomain' |
      'waybackUrl' |
      'waybackStatus' |
      'waybackSnapshotDate'
    >>();

    const rows = db.exec(`
      SELECT id, fetched_at, fetched_status, fetched_title, fetched_text,
             fetched_bytes, categories, primary_category, domains,
             primary_domain, wayback_url, wayback_status, wayback_snapshot_date
      FROM bookmarks
    `);
    for (const row of rows[0]?.values ?? []) {
      existing.set(String(row[0] ?? ''), {
        fetchedAt: row[1] == null ? null : String(row[1]),
        fetchedStatus: row[2] == null ? null : String(row[2]) as BookmarkRecord['fetchedStatus'],
        fetchedTitle: row[3] == null ? null : String(row[3]),
        fetchedText: row[4] == null ? null : String(row[4]),
        fetchedBytes: row[5] == null ? null : Number(row[5]),
        categories: row[6] == null ? null : String(row[6]),
        primaryCategory: row[7] == null ? null : String(row[7]),
        domains: row[8] == null ? null : String(row[8]),
        primaryDomain: row[9] == null ? null : String(row[9]),
        waybackUrl: row[10] == null ? null : String(row[10]),
        waybackStatus: row[11] == null ? null : String(row[11]),
        waybackSnapshotDate: row[12] == null ? null : String(row[12]),
      });
    }

    db.run('DELETE FROM bookmarks');
    db.run('DELETE FROM bookmarks_fts');

    const insert = db.prepare(`
      INSERT INTO bookmarks (
        id, url, canonical_url, host, title, source,
        chrome_id, firefox_id,
        folder_path, chrome_folder_path, firefox_folder_path,
        date_added, last_synced_at,
        fetched_at, fetched_status, fetched_title, fetched_text, fetched_bytes,
        categories, primary_category, domains, primary_domain,
        wayback_url, wayback_status, wayback_snapshot_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let recordCount = 0;
    const raw = fs.readFileSync(cachePath, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let record: BookmarkRecord;
      try {
        record = JSON.parse(line) as BookmarkRecord;
      } catch {
        continue;
      }
      const prior = existing.get(record.id);
      insert.run([
        record.id,
        record.url,
        record.canonicalUrl,
        record.host,
        record.title ?? null,
        record.source,
        record.chromeId ?? null,
        record.firefoxId ?? null,
        record.folderPath ?? null,
        record.chromeFolderPath ?? null,
        record.firefoxFolderPath ?? null,
        record.dateAdded ?? null,
        record.lastSyncedAt,
        prior?.fetchedAt ?? record.fetchedAt ?? null,
        prior?.fetchedStatus ?? record.fetchedStatus ?? null,
        prior?.fetchedTitle ?? record.fetchedTitle ?? null,
        prior?.fetchedText ?? record.fetchedText ?? null,
        prior?.fetchedBytes ?? record.fetchedBytes ?? null,
        prior?.categories ?? record.categories ?? null,
        prior?.primaryCategory ?? record.primaryCategory ?? null,
        prior?.domains ?? record.domains ?? null,
        prior?.primaryDomain ?? record.primaryDomain ?? null,
        prior?.waybackUrl ?? record.waybackUrl ?? null,
        prior?.waybackStatus ?? record.waybackStatus ?? null,
        prior?.waybackSnapshotDate ?? record.waybackSnapshotDate ?? null,
      ]);
      recordCount += 1;
    }
    insert.free();

    db.run(`
      INSERT INTO bookmarks_fts(rowid, title, fetched_title, fetched_text, host)
      SELECT rowid, COALESCE(title, ''), COALESCE(fetched_title, ''), COALESCE(fetched_text, ''), host
      FROM bookmarks
    `);

    saveDb(db, bookmarksIndexPath());
    return { recordCount, dbPath: bookmarksIndexPath() };
  } finally {
    db.close();
  }
}

export async function searchWebBookmarks(opts: SearchOptions): Promise<SearchResult[]> {
  const db = await openWebBookmarksDb();
  try {
    const limit = Math.max(1, Math.min(opts.limit ?? 25, 200));
    const filters: string[] = [];
    const params: Array<string | number> = [sanitizeFtsQuery(opts.query)];

    if (opts.host) {
      filters.push('b.host = ?');
      params.push(opts.host);
    }
    if (opts.category) {
      filters.push('b.primary_category = ?');
      params.push(opts.category);
    }
    if (opts.domain) {
      filters.push('b.primary_domain = ?');
      params.push(opts.domain);
    }

    const where = filters.length ? ` AND ${filters.join(' AND ')}` : '';
    params.push(limit);

    const stmt = db.prepare(`
      SELECT b.id, b.url, b.title, b.host, b.folder_path,
             b.primary_category, b.primary_domain, b.source,
             b.fetched_title, b.fetched_text,
             bm25(bookmarks_fts) AS score
      FROM bookmarks_fts
      JOIN bookmarks b ON b.rowid = bookmarks_fts.rowid
      WHERE bookmarks_fts MATCH ?${where}
      ORDER BY score
      LIMIT ?
    `);
    stmt.bind(params);

    const results: SearchResult[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>;
      const snippetSource = [row.title, row.fetched_title, row.fetched_text]
        .filter((value) => typeof value === 'string' && value.trim().length > 0)
        .map((value) => String(value))
        .join(' ');
      results.push({
        id: String(row.id ?? ''),
        url: String(row.url ?? ''),
        title: row.title == null ? null : String(row.title),
        host: String(row.host ?? ''),
        folderPath: row.folder_path == null ? null : String(row.folder_path),
        primaryCategory: row.primary_category == null ? null : String(row.primary_category),
        primaryDomain: row.primary_domain == null ? null : String(row.primary_domain),
        source: String(row.source ?? ''),
        snippet: buildSearchSnippet(snippetSource, opts.query),
        score: row.score == null ? 0 : Number(row.score),
      });
    }
    stmt.free();
    return results;
  } finally {
    db.close();
  }
}

function pushListFilters(where: string[], params: Array<string | number>, filters: ListFilters): void {
  if (filters.host) {
    where.push('host = ?');
    params.push(filters.host);
  }
  if (filters.category) {
    where.push('primary_category = ?');
    params.push(filters.category);
  }
  if (filters.domain) {
    where.push('primary_domain = ?');
    params.push(filters.domain);
  }
  if (filters.source) {
    where.push('source = ?');
    params.push(filters.source);
  }
  if (filters.query) {
    where.push('(title LIKE ? OR fetched_text LIKE ? OR url LIKE ?)');
    const like = `%${filters.query}%`;
    params.push(like, like, like);
  }
}

export async function listWebBookmarks(filters: ListFilters = {}): Promise<ListItem[]> {
  const db = await openWebBookmarksDb();
  try {
    const limit = Math.max(1, Math.min(filters.limit ?? 50, 500));
    const offset = Math.max(0, filters.offset ?? 0);
    const where: string[] = [];
    const params: Array<string | number> = [];
    pushListFilters(where, params, filters);
    params.push(limit, offset);

    const stmt = db.prepare(`
      SELECT id, url, title, host, folder_path, source, date_added,
             primary_category, primary_domain, fetched_status
      FROM bookmarks
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY COALESCE(date_added, last_synced_at) DESC
      LIMIT ? OFFSET ?
    `);
    stmt.bind(params);

    const items: ListItem[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>;
      items.push({
        id: String(row.id ?? ''),
        url: String(row.url ?? ''),
        title: row.title == null ? null : String(row.title),
        host: String(row.host ?? ''),
        folderPath: row.folder_path == null ? null : String(row.folder_path),
        source: String(row.source ?? ''),
        dateAdded: row.date_added == null ? null : String(row.date_added),
        primaryCategory: row.primary_category == null ? null : String(row.primary_category),
        primaryDomain: row.primary_domain == null ? null : String(row.primary_domain),
        fetchedStatus: row.fetched_status == null ? null : String(row.fetched_status),
      });
    }
    stmt.free();
    return items;
  } finally {
    db.close();
  }
}

export async function countWebBookmarks(filters: ListFilters = {}): Promise<number> {
  const db = await openWebBookmarksDb();
  try {
    const where: string[] = [];
    const params: Array<string | number> = [];
    pushListFilters(where, params, filters);
    const stmt = db.prepare(`SELECT COUNT(*) AS count FROM bookmarks ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`);
    stmt.bind(params);
    stmt.step();
    const row = stmt.getAsObject() as Record<string, unknown>;
    stmt.free();
    return Number(row.count ?? 0);
  } finally {
    db.close();
  }
}

export async function getWebBookmarkById(id: string): Promise<BookmarkRecord | null> {
  const db = await openWebBookmarksDb();
  try {
    const stmt = db.prepare('SELECT * FROM bookmarks WHERE id = ?');
    stmt.bind([id]);
    if (!stmt.step()) {
      stmt.free();
      return null;
    }
    const row = stmt.getAsObject() as Record<string, unknown>;
    stmt.free();
    return rowToRecord(row);
  } finally {
    db.close();
  }
}

export async function getWebStats(): Promise<Stats> {
  const db = await openWebBookmarksDb();
  try {
    const single = (sql: string): unknown[] | null => {
      const rows = db.exec(sql);
      return rows[0]?.values?.[0] ?? null;
    };

    const total = Number(single('SELECT COUNT(*) FROM bookmarks')?.[0] ?? 0);
    const uniqueHosts = Number(single('SELECT COUNT(DISTINCT host) FROM bookmarks')?.[0] ?? 0);
    const fetchedOk = Number(single("SELECT COUNT(*) FROM bookmarks WHERE fetched_status IN ('ok','wayback')")?.[0] ?? 0);
    const fetchedFail = Number(single("SELECT COUNT(*) FROM bookmarks WHERE fetched_status IN ('fail','timeout')")?.[0] ?? 0);
    const unfetched = Number(single('SELECT COUNT(*) FROM bookmarks WHERE fetched_status IS NULL')?.[0] ?? 0);
    const classified = Number(single("SELECT COUNT(*) FROM bookmarks WHERE primary_category IS NOT NULL AND TRIM(primary_category) != ''")?.[0] ?? 0);
    const oldest = single('SELECT MIN(date_added) FROM bookmarks')?.[0] as string | null;
    const newest = single('SELECT MAX(date_added) FROM bookmarks')?.[0] as string | null;

    const bySource: Record<string, number> = {};
    const sourceRows = db.exec('SELECT source, COUNT(*) FROM bookmarks GROUP BY source ORDER BY COUNT(*) DESC');
    for (const row of sourceRows[0]?.values ?? []) {
      bySource[String(row[0] ?? '')] = Number(row[1] ?? 0);
    }

    const topHosts: { host: string; count: number }[] = [];
    const hostRows = db.exec('SELECT host, COUNT(*) AS count FROM bookmarks GROUP BY host ORDER BY count DESC LIMIT 15');
    for (const row of hostRows[0]?.values ?? []) {
      topHosts.push({ host: String(row[0] ?? ''), count: Number(row[1] ?? 0) });
    }

    return {
      total,
      bySource,
      uniqueHosts,
      fetchedOk,
      fetchedFail,
      unfetched,
      classified,
      unclassified: Math.max(0, total - classified),
      topHosts,
      oldest,
      newest,
    };
  } finally {
    db.close();
  }
}

async function groupCounts(column: 'primary_category' | 'primary_domain'): Promise<Record<string, number>> {
  const db = await openWebBookmarksDb();
  try {
    const rows = db.exec(`
      SELECT ${column}, COUNT(*) AS count
      FROM bookmarks
      WHERE ${column} IS NOT NULL AND TRIM(${column}) != ''
      GROUP BY ${column}
      ORDER BY count DESC
    `);
    const counts: Record<string, number> = {};
    for (const row of rows[0]?.values ?? []) {
      counts[String(row[0] ?? '')] = Number(row[1] ?? 0);
    }
    return counts;
  } finally {
    db.close();
  }
}

export async function getWebCategoryCounts(): Promise<Record<string, number>> {
  return groupCounts('primary_category');
}

export async function getWebDomainCounts(): Promise<Record<string, number>> {
  return groupCounts('primary_domain');
}

export async function sampleWebByCategory(category: string, limit = 10): Promise<ListItem[]> {
  return listWebBookmarks({ category, limit });
}

const LOW_VALUE_HOST_PATTERNS = [
  'wellsfargo.com',
  'acorns.com',
  'chase.com',
  'bankofamerica.com',
  'atmosenergy.com',
  'txu.com',
  'invoicecloud.com',
  'att.com',
  't-mobile.com',
  'verizon.com',
  'play.hbomax.com',
  'disneyplus.com',
  'studentaid.gov',
  'aka.ms',
  'outlook.live.com',
  'remotedesktop.google.com',
  'drive.google.com',
  'timeline.google.com',
  'youneedabudget.com',
];

const LOGIN_RE = /\b(log\s*in|sign\s*in|auth|sso|account|password|oauth|saml)\b/i;
const DASHBOARD_RE = /\b(dashboard|my\s*account|settings|preferences|billing|payment|manage)\b/i;
const UNTITLED_RE = /^(untitled|page|search|search results|$)/i;

export async function pruneLowValueWebBookmarks(): Promise<PruneResult> {
  const db = await openWebBookmarksDb();
  try {
    const result: PruneResult = {
      total: 0,
      loginPages: 0,
      dashboards: 0,
      untitled: 0,
      junkHosts: 0,
      craigslist: 0,
      emptyContent: 0,
    };

    const hostSet = new Set(LOW_VALUE_HOST_PATTERNS.map((host) => host.startsWith('www.') ? host.slice(4) : host));
    const stmt = db.prepare(`
      SELECT id, url, title, host, fetched_text, fetched_bytes, primary_category
      FROM bookmarks
      WHERE primary_category IS NULL OR TRIM(primary_category) = ''
    `);
    const toMark: Array<{ id: string; reason: string }> = [];

    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>;
      const title = String(row.title ?? '').trim();
      const url = String(row.url ?? '');
      const host = String(row.host ?? '');
      const bareHost = host.startsWith('www.') ? host.slice(4) : host;

      let reason: string | null = null;
      if (hostSet.has(bareHost)) {
        reason = 'junk_host';
        result.junkHosts += 1;
      } else if (host.includes('craigslist')) {
        reason = 'craigslist';
        result.craigslist += 1;
      } else if (LOGIN_RE.test(title) || /\/(login|signin|auth|sso|oauth)\b/i.test(url)) {
        reason = 'login_page';
        result.loginPages += 1;
      } else if (DASHBOARD_RE.test(title)) {
        reason = 'dashboard';
        result.dashboards += 1;
      } else if (!title || UNTITLED_RE.test(title)) {
        reason = 'untitled';
        result.untitled += 1;
      } else if ((row.fetched_bytes == null || Number(row.fetched_bytes) === 0) && row.fetched_text == null) {
        reason = 'empty_content';
        result.emptyContent += 1;
      }

      if (reason) {
        toMark.push({ id: String(row.id ?? ''), reason });
      }
    }
    stmt.free();

    const update = db.prepare("UPDATE bookmarks SET primary_category = 'low-value', categories = ? WHERE id = ?");
    for (const row of toMark) {
      update.run([row.reason, row.id]);
    }
    update.free();

    result.total = toMark.length;
    saveDb(db, bookmarksIndexPath());
    return result;
  } finally {
    db.close();
  }
}

export const openBookmarksDb = openWebBookmarksDb;
export const buildIndex = buildWebIndex;
export const searchBookmarks = searchWebBookmarks;
export const listBookmarks = listWebBookmarks;
export const getBookmarkById = getWebBookmarkById;
export const getStats = getWebStats;
export const getCategoryCounts = getWebCategoryCounts;
export const getDomainCounts = getWebDomainCounts;
export const sampleByCategory = sampleWebByCategory;
export const countBookmarks = countWebBookmarks;
export const pruneLowValue = pruneLowValueWebBookmarks;
