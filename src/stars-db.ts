import type { Database } from 'sql.js';
import fs from 'node:fs';
import { openDb, saveDb } from './db.js';
import { starsCachePath, starsIndexPath } from './stars-paths.js';

const SCHEMA_VERSION = 1;

export interface StarRecord {
  id: string;
  url: string;
  description: string | null;
  language: string | null;
  languagesJson: string | null;
  topics: string | null;
  stars: number;
  forks: number;
  license: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  starredAt: string | null;
  fork: boolean;
  archived: boolean;
  sizeKb: number;
  homepage: string | null;
  openIssues: number;
  defaultBranch: string | null;
  readmeText: string | null;
  readmeStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
  lastSyncedAt: string;
  unstarredAt: string | null;
}

interface PreservedStarFields {
  readmeText: string | null;
  readmeStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
}

export interface SearchOptions {
  query: string;
  language?: string;
  topic?: string;
  category?: string;
  domain?: string;
  limit?: number;
}

export interface SearchResult {
  id: string;
  url: string;
  description: string | null;
  language: string | null;
  stars: number;
  primaryCategory: string | null;
  primaryDomain: string | null;
  snippet: string;
  score: number;
}

export interface ListFilters {
  query?: string;
  language?: string;
  topic?: string;
  category?: string;
  domain?: string;
  archived?: boolean;
  fork?: boolean;
  limit?: number;
  offset?: number;
}

export interface ListItem {
  id: string;
  url: string;
  description: string | null;
  language: string | null;
  stars: number;
  topics: string | null;
  starredAt: string | null;
  pushedAt: string | null;
  primaryCategory: string | null;
  primaryDomain: string | null;
  readmeStatus: string | null;
  archived: boolean;
  fork: boolean;
}

export interface StarsStats {
  total: number;
  active: number;
  archived: number;
  forked: number;
  withReadme: number;
  classified: number;
  unclassified: number;
  topLanguages: Array<{ language: string; count: number }>;
  topTopics: Array<{ topic: string; count: number }>;
  oldest: string | null;
  newest: string | null;
}

export interface BuildStarsIndexResult {
  recordCount: number;
  dbPath: string;
}

const STAR_COLUMNS = [
  ['url', "TEXT NOT NULL DEFAULT ''"],
  ['description', 'TEXT'],
  ['language', 'TEXT'],
  ['languages_json', 'TEXT'],
  ['topics', 'TEXT'],
  ['stars', 'INTEGER NOT NULL DEFAULT 0'],
  ['forks', 'INTEGER NOT NULL DEFAULT 0'],
  ['license', 'TEXT'],
  ['created_at', 'TEXT'],
  ['updated_at', 'TEXT'],
  ['pushed_at', 'TEXT'],
  ['starred_at', 'TEXT'],
  ['fork', 'INTEGER NOT NULL DEFAULT 0'],
  ['archived', 'INTEGER NOT NULL DEFAULT 0'],
  ['size_kb', 'INTEGER NOT NULL DEFAULT 0'],
  ['homepage', 'TEXT'],
  ['open_issues', 'INTEGER NOT NULL DEFAULT 0'],
  ['default_branch', 'TEXT'],
  ['readme_text', 'TEXT'],
  ['readme_status', 'TEXT'],
  ['categories', 'TEXT'],
  ['primary_category', 'TEXT'],
  ['domains', 'TEXT'],
  ['primary_domain', 'TEXT'],
  ['last_synced_at', "TEXT NOT NULL DEFAULT ''"],
  ['unstarred_at', 'TEXT'],
] as const;

function quoteIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Invalid SQL identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function tableExists(db: Database, table: string): boolean {
  const stmt = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`);
  try {
    stmt.bind([table]);
    return stmt.step();
  } finally {
    stmt.free();
  }
}

function columnExists(db: Database, table: string, column: string): boolean {
  try {
    const rows = db.exec(`PRAGMA table_info(${quoteIdentifier(table)})`);
    const cols = rows[0]?.values ?? [];
    return cols.some((entry) => entry[1] === column);
  } catch {
    return false;
  }
}

function ensureColumn(db: Database, table: string, column: string, definition: string): boolean {
  if (columnExists(db, table, column)) return false;
  db.run(`ALTER TABLE ${quoteIdentifier(table)} ADD COLUMN ${quoteIdentifier(column)} ${definition}`);
  return true;
}

function ftsHasColumn(db: Database, column: string): boolean {
  try {
    db.exec(`SELECT ${quoteIdentifier(column)} FROM stars_fts LIMIT 0`);
    return true;
  } catch {
    return false;
  }
}

function rebuildStarsFts(db: Database): void {
  db.run(`
    CREATE VIRTUAL TABLE stars_fts USING fts5(
      id,
      description,
      topics,
      readme_text,
      content='stars',
      content_rowid='rowid',
      tokenize='porter unicode61'
    )
  `);
  db.run("INSERT INTO stars_fts(stars_fts) VALUES('rebuild')");
}

function ensureSchema(db: Database): boolean {
  const hadStarsTable = tableExists(db, 'stars');
  const hadStarsFts = tableExists(db, 'stars_fts');
  let changed = !hadStarsTable;

  db.run(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`);
  db.run(`
    CREATE TABLE IF NOT EXISTS stars (
      id               TEXT PRIMARY KEY,
      url              TEXT NOT NULL,
      description      TEXT,
      language         TEXT,
      languages_json   TEXT,
      topics           TEXT,
      stars            INTEGER NOT NULL DEFAULT 0,
      forks            INTEGER NOT NULL DEFAULT 0,
      license          TEXT,
      created_at       TEXT,
      updated_at       TEXT,
      pushed_at        TEXT,
      starred_at       TEXT,
      fork             INTEGER NOT NULL DEFAULT 0,
      archived         INTEGER NOT NULL DEFAULT 0,
      size_kb          INTEGER NOT NULL DEFAULT 0,
      homepage         TEXT,
      open_issues      INTEGER NOT NULL DEFAULT 0,
      default_branch   TEXT,
      readme_text      TEXT,
      readme_status    TEXT,
      categories       TEXT,
      primary_category TEXT,
      domains          TEXT,
      primary_domain   TEXT,
      last_synced_at   TEXT NOT NULL,
      unstarred_at     TEXT
    )
  `);

  for (const [column, definition] of STAR_COLUMNS) {
    changed = ensureColumn(db, 'stars', column, definition) || changed;
  }

  db.run('CREATE INDEX IF NOT EXISTS idx_stars_language ON stars(language)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stars_pushed ON stars(pushed_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stars_starred ON stars(starred_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stars_category ON stars(primary_category)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stars_domain ON stars(primary_domain)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stars_archived ON stars(archived)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stars_unstarred ON stars(unstarred_at)');

  if (!hadStarsFts || !ftsHasColumn(db, 'readme_text')) {
    db.run('DROP TABLE IF EXISTS stars_fts');
    rebuildStarsFts(db);
    changed = true;
  }

  db.run(`INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)`, [String(SCHEMA_VERSION)]);
  return changed;
}

function rowToStarRecord(row: any): StarRecord {
  return {
    id: String(row.id ?? ''),
    url: String(row.url ?? ''),
    description: (row.description as string | null) ?? null,
    language: (row.language as string | null) ?? null,
    languagesJson: (row.languages_json as string | null) ?? null,
    topics: (row.topics as string | null) ?? null,
    stars: Number(row.stars ?? 0),
    forks: Number(row.forks ?? 0),
    license: (row.license as string | null) ?? null,
    createdAt: (row.created_at as string | null) ?? null,
    updatedAt: (row.updated_at as string | null) ?? null,
    pushedAt: (row.pushed_at as string | null) ?? null,
    starredAt: (row.starred_at as string | null) ?? null,
    fork: Boolean(row.fork),
    archived: Boolean(row.archived),
    sizeKb: Number(row.size_kb ?? 0),
    homepage: (row.homepage as string | null) ?? null,
    openIssues: Number(row.open_issues ?? 0),
    defaultBranch: (row.default_branch as string | null) ?? null,
    readmeText: (row.readme_text as string | null) ?? null,
    readmeStatus: (row.readme_status as string | null) ?? null,
    categories: (row.categories as string | null) ?? null,
    primaryCategory: (row.primary_category as string | null) ?? null,
    domains: (row.domains as string | null) ?? null,
    primaryDomain: (row.primary_domain as string | null) ?? null,
    lastSyncedAt: String(row.last_synced_at ?? ''),
    unstarredAt: (row.unstarred_at as string | null) ?? null,
  };
}

function readExistingStars(db: Database): Map<string, StarRecord> {
  const existing = new Map<string, StarRecord>();
  const stmt = db.prepare('SELECT * FROM stars');
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      const record = rowToStarRecord(row);
      existing.set(record.id, record);
    }
  } finally {
    stmt.free();
  }
  return existing;
}

function insertStar(db: Database, record: StarRecord, preserved?: PreservedStarFields): void {
  db.run(
    `INSERT INTO stars (
      id, url, description, language, languages_json, topics,
      stars, forks, license, created_at, updated_at, pushed_at, starred_at,
      fork, archived, size_kb, homepage, open_issues, default_branch,
      readme_text, readme_status,
      categories, primary_category, domains, primary_domain,
      last_synced_at, unstarred_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      record.id,
      record.url,
      record.description,
      record.language,
      record.languagesJson,
      record.topics,
      record.stars,
      record.forks,
      record.license,
      record.createdAt,
      record.updatedAt,
      record.pushedAt,
      record.starredAt,
      record.fork ? 1 : 0,
      record.archived ? 1 : 0,
      record.sizeKb,
      record.homepage,
      record.openIssues,
      record.defaultBranch,
      preserved?.readmeText ?? record.readmeText,
      preserved?.readmeStatus ?? record.readmeStatus,
      preserved?.categories ?? record.categories,
      preserved?.primaryCategory ?? record.primaryCategory,
      preserved?.domains ?? record.domains,
      preserved?.primaryDomain ?? record.primaryDomain,
      record.lastSyncedAt,
      record.unstarredAt,
    ]
  );
}

function extractSearchTerms(query: string): string[] {
  return Array.from(new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)));
}

function sanitizeFtsQuery(query: string): string {
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return '';
  return terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' ');
}

function textMatchesSearchTerms(text: string | null | undefined, query: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return extractSearchTerms(query).some((term) => lower.includes(term));
}

function buildSearchSnippet(text: string | null | undefined, query: string, maxLen = 140): string {
  const source = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!source) return '';

  const terms = extractSearchTerms(query);
  if (terms.length === 0) return source.slice(0, maxLen);

  const lower = source.toLowerCase();
  let hit = -1;
  let hitLen = 0;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index !== -1 && (hit === -1 || index < hit)) {
      hit = index;
      hitLen = term.length;
    }
  }

  if (hit === -1) return source.slice(0, maxLen);

  const context = Math.max(24, Math.floor((maxLen - hitLen) / 2));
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

function parseTopics(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((topic) => topic.trim())
    .filter(Boolean);
}

function buildActiveConditions(filters: Omit<ListFilters, 'limit' | 'offset'> & Partial<SearchOptions>): {
  conditions: string[];
  params: Array<string | number>;
} {
  const conditions = ['s.unstarred_at IS NULL'];
  const params: Array<string | number> = [];

  if (filters.language) {
    conditions.push('s.language COLLATE NOCASE = ?');
    params.push(filters.language);
  }
  if (filters.topic) {
    conditions.push("LOWER(COALESCE(s.topics, '')) LIKE '%' || LOWER(?) || '%'");
    params.push(filters.topic);
  }
  if (filters.category) {
    conditions.push('s.primary_category COLLATE NOCASE = ?');
    params.push(filters.category);
  }
  if (filters.domain) {
    conditions.push('s.primary_domain COLLATE NOCASE = ?');
    params.push(filters.domain);
  }
  if (filters.archived !== undefined) {
    conditions.push('s.archived = ?');
    params.push(filters.archived ? 1 : 0);
  }
  if (filters.fork !== undefined) {
    conditions.push('s.fork = ?');
    params.push(filters.fork ? 1 : 0);
  }

  return {
    conditions,
    params,
  };
}

export async function openStarsDb(): Promise<Database> {
  const dbPath = starsIndexPath();
  const hadDbFile = fs.existsSync(dbPath);
  const db = await openDb(dbPath);
  const changed = ensureSchema(db);
  if (hadDbFile && changed) saveDb(db, dbPath);
  return db;
}

export async function buildStarsIndex(): Promise<BuildStarsIndexResult> {
  const db = await openStarsDb();
  const dbPath = starsIndexPath();
  const cachePath = starsCachePath();

  try {
    if (!fs.existsSync(cachePath)) {
      return { recordCount: 0, dbPath };
    }

    const existing = readExistingStars(db);
    const seen = new Set<string>();

    let recordCount = 0;
    db.run('BEGIN');
    try {
      db.run('DELETE FROM stars');
      db.run('DELETE FROM stars_fts');

      let rebuildSyncedAt: string | null = null;
      for (const line of fs.readFileSync(cachePath, 'utf8').split('\n')) {
        if (!line.trim()) continue;

        let record: StarRecord;
        try {
          record = JSON.parse(line) as StarRecord;
        } catch {
          continue;
        }

        if (record.lastSyncedAt && (rebuildSyncedAt == null || record.lastSyncedAt > rebuildSyncedAt)) {
          rebuildSyncedAt = record.lastSyncedAt;
        }

        const prior = existing.get(record.id);
        insertStar(db, record, prior);
        seen.add(record.id);
        recordCount++;
      }

      for (const prior of existing.values()) {
        if (seen.has(prior.id)) continue;
        if (prior.unstarredAt != null) {
          insertStar(db, prior, prior);
          continue;
        }

        const unstarredAt = rebuildSyncedAt ?? prior.lastSyncedAt ?? new Date().toISOString();
        insertStar(
          db,
          {
            ...prior,
            lastSyncedAt: unstarredAt,
            unstarredAt,
          },
          prior
        );
      }

      db.run(`
        INSERT INTO stars_fts(rowid, id, description, topics, readme_text)
        SELECT rowid, id, COALESCE(description, ''), COALESCE(topics, ''), COALESCE(readme_text, '')
        FROM stars
      `);
      db.run('COMMIT');
    } catch (error) {
      db.run('ROLLBACK');
      throw error;
    }

    saveDb(db, dbPath);
    return { recordCount, dbPath };
  } finally {
    db.close();
  }
}

export async function searchStars(opts: SearchOptions): Promise<SearchResult[]> {
  const db = await openStarsDb();
  const query = sanitizeFtsQuery(opts.query);

  try {
    if (!query) return [];

    const limit = Math.max(1, Math.min(opts.limit ?? 25, 200));
    const { conditions, params } = buildActiveConditions(opts);
    conditions.push('stars_fts MATCH ?');
    const stmt = db.prepare(`
      SELECT
        s.id,
        s.url,
        s.description,
        s.language,
        s.stars,
        s.primary_category,
        s.primary_domain,
        s.readme_text,
        s.topics,
        bm25(stars_fts) AS search_score
      FROM stars_fts
      JOIN stars s ON s.rowid = stars_fts.rowid
      WHERE ${conditions.join(' AND ')}
      ORDER BY search_score
      LIMIT ?
    `);
    try {
      stmt.bind([...params, query, limit]);

      const results: SearchResult[] = [];
      while (stmt.step()) {
        const row = stmt.getAsObject() as any;
        const readmeText = typeof row.readme_text === 'string' ? row.readme_text : null;
        const fallback = [row.description, row.id, row.topics].filter(Boolean).join(' — ');
        results.push({
          id: String(row.id ?? ''),
          url: String(row.url ?? ''),
          description: (row.description as string | null) ?? null,
          language: (row.language as string | null) ?? null,
          stars: Number(row.stars ?? 0),
          primaryCategory: (row.primary_category as string | null) ?? null,
          primaryDomain: (row.primary_domain as string | null) ?? null,
          snippet: buildSearchSnippet(
            textMatchesSearchTerms(readmeText, opts.query) || !fallback ? readmeText : fallback,
            opts.query
          ),
          score: Number(row.search_score ?? 0),
        });
      }
      return results;
    } finally {
      stmt.free();
    }
  } finally {
    db.close();
  }
}

export async function listStars(filters: ListFilters = {}): Promise<ListItem[]> {
  const db = await openStarsDb();

  try {
    const limit = Math.max(1, Math.min(filters.limit ?? 50, 500));
    const offset = Math.max(0, filters.offset ?? 0);
    const { conditions, params } = buildActiveConditions(filters);
    const query = filters.query?.trim();

    if (query) {
      const sanitizedQuery = sanitizeFtsQuery(query);
      if (!sanitizedQuery) return [];
      conditions.push('s.rowid IN (SELECT rowid FROM stars_fts WHERE stars_fts MATCH ?)');
      params.push(sanitizedQuery);
    }

    const stmt = db.prepare(`
      SELECT
        s.id,
        s.url,
        s.description,
        s.language,
        s.stars,
        s.topics,
        s.starred_at,
        s.pushed_at,
        s.primary_category,
        s.primary_domain,
        s.readme_status,
        s.archived,
        s.fork
      FROM stars s
      WHERE ${conditions.join(' AND ')}
      ORDER BY COALESCE(s.starred_at, s.last_synced_at) DESC, s.stars DESC, s.id ASC
      LIMIT ? OFFSET ?
    `);
    try {
      stmt.bind([...params, limit, offset]);

      const results: ListItem[] = [];
      while (stmt.step()) {
        const row = stmt.getAsObject() as any;
        results.push({
          id: String(row.id ?? ''),
          url: String(row.url ?? ''),
          description: (row.description as string | null) ?? null,
          language: (row.language as string | null) ?? null,
          stars: Number(row.stars ?? 0),
          topics: (row.topics as string | null) ?? null,
          starredAt: (row.starred_at as string | null) ?? null,
          pushedAt: (row.pushed_at as string | null) ?? null,
          primaryCategory: (row.primary_category as string | null) ?? null,
          primaryDomain: (row.primary_domain as string | null) ?? null,
          readmeStatus: (row.readme_status as string | null) ?? null,
          archived: Boolean(row.archived),
          fork: Boolean(row.fork),
        });
      }
      return results;
    } finally {
      stmt.free();
    }
  } finally {
    db.close();
  }
}

export async function getStarById(id: string): Promise<StarRecord | null> {
  const db = await openStarsDb();

  try {
    const stmt = db.prepare('SELECT * FROM stars WHERE id = ?');
    stmt.bind([id]);
    if (!stmt.step()) {
      stmt.free();
      return null;
    }
    const record = rowToStarRecord(stmt.getAsObject() as any);
    stmt.free();
    return record;
  } finally {
    db.close();
  }
}

export async function getStarsStats(): Promise<StarsStats> {
  const db = await openStarsDb();

  try {
    const one = (sql: string): unknown[] | null => {
      const rows = db.exec(sql);
      return rows.length > 0 && rows[0].values.length > 0 ? rows[0].values[0] : null;
    };

    const total = Number((one('SELECT COUNT(*) FROM stars WHERE unstarred_at IS NULL')?.[0] as number | null) ?? 0);
    const archived = Number((one('SELECT COUNT(*) FROM stars WHERE archived = 1 AND unstarred_at IS NULL')?.[0] as number | null) ?? 0);
    const forked = Number((one('SELECT COUNT(*) FROM stars WHERE fork = 1 AND unstarred_at IS NULL')?.[0] as number | null) ?? 0);
    const withReadme = Number((one("SELECT COUNT(*) FROM stars WHERE readme_status = 'ok' AND unstarred_at IS NULL")?.[0] as number | null) ?? 0);
    const classified = Number((one('SELECT COUNT(*) FROM stars WHERE primary_category IS NOT NULL AND unstarred_at IS NULL')?.[0] as number | null) ?? 0);
    const oldest = (one('SELECT MIN(starred_at) FROM stars WHERE unstarred_at IS NULL')?.[0] as string | null) ?? null;
    const newest = (one('SELECT MAX(starred_at) FROM stars WHERE unstarred_at IS NULL')?.[0] as string | null) ?? null;

    const topLanguages: Array<{ language: string; count: number }> = [];
    const languageRows = db.exec(`
      SELECT language, COUNT(*) AS count
      FROM stars
      WHERE language IS NOT NULL AND language != '' AND unstarred_at IS NULL
      GROUP BY language
      ORDER BY count DESC, language ASC
      LIMIT 15
    `);
    if (languageRows.length > 0) {
      for (const row of languageRows[0].values) {
        topLanguages.push({ language: String(row[0]), count: Number(row[1] ?? 0) });
      }
    }

    const topicRows = db.exec(`
      SELECT topics
      FROM stars
      WHERE topics IS NOT NULL AND topics != '' AND unstarred_at IS NULL
    `);
    const topicCounts = new Map<string, number>();
    if (topicRows.length > 0) {
      for (const row of topicRows[0].values) {
        for (const topic of parseTopics((row[0] as string | null) ?? null)) {
          topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
        }
      }
    }
    const topTopics = Array.from(topicCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 15)
      .map(([topic, count]) => ({ topic, count }));

    return {
      total,
      active: total,
      archived,
      forked,
      withReadme,
      classified,
      unclassified: total - classified,
      topLanguages,
      topTopics,
      oldest,
      newest,
    };
  } finally {
    db.close();
  }
}

async function groupCounts(column: 'primary_category' | 'primary_domain'): Promise<Record<string, number>> {
  const db = await openStarsDb();

  try {
    const rows = db.exec(`
      SELECT ${column}, COUNT(*) AS count
      FROM stars
      WHERE ${column} IS NOT NULL AND ${column} != '' AND unstarred_at IS NULL
      GROUP BY ${column}
      ORDER BY count DESC, ${column} ASC
    `);

    const counts: Record<string, number> = {};
    if (rows.length > 0) {
      for (const row of rows[0].values) {
        counts[String(row[0])] = Number(row[1] ?? 0);
      }
    }
    return counts;
  } finally {
    db.close();
  }
}

export async function getStarsCategoryCounts(): Promise<Record<string, number>> {
  return groupCounts('primary_category');
}

export async function getStarsDomainCounts(): Promise<Record<string, number>> {
  return groupCounts('primary_domain');
}
