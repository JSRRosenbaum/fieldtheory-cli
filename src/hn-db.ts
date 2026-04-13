import type { Database } from 'sql.js';
import fs from 'node:fs';
import { openDb, saveDb } from './db.js';
import { storiesCachePath, storiesIndexPath } from './hn-paths.js';

export interface HnStoryRecord {
  id: string;
  hnUrl: string;
  url: string | null;
  title: string;
  author: string | null;
  score: number;
  comments: number;
  time: string | null;
  source: string;
  host: string;
  fetchedText: string | null;
  fetchedStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
  lastSyncedAt: string;
}

interface PreservedHnStoryFields {
  fetchedText: string | null;
  fetchedStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
}

const STORY_COLUMNS = [
  ['hn_url', "TEXT NOT NULL DEFAULT ''"],
  ['url', 'TEXT'],
  ['title', "TEXT NOT NULL DEFAULT ''"],
  ['author', 'TEXT'],
  ['score', 'INTEGER NOT NULL DEFAULT 0'],
  ['comments', 'INTEGER NOT NULL DEFAULT 0'],
  ['time', 'TEXT'],
  ['source', "TEXT NOT NULL DEFAULT ''"],
  ['host', 'TEXT'],
  ['fetched_text', 'TEXT'],
  ['fetched_status', 'TEXT'],
  ['categories', 'TEXT'],
  ['primary_category', 'TEXT'],
  ['domains', 'TEXT'],
  ['primary_domain', 'TEXT'],
  ['last_synced_at', "TEXT NOT NULL DEFAULT ''"],
] as const;

function tableExists(db: Database, table: string): boolean {
  const rows = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`);
  return rows.length > 0 && rows[0].values.length > 0;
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

function ensureColumn(db: Database, table: string, column: string, definition: string): boolean {
  if (columnExists(db, table, column)) return false;
  db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

function ftsHasColumn(db: Database, column: string): boolean {
  try {
    db.exec(`SELECT ${column} FROM stories_fts LIMIT 0`);
    return true;
  } catch {
    return false;
  }
}

function rebuildStoriesFts(db: Database): void {
  db.run(`
    CREATE VIRTUAL TABLE stories_fts USING fts5(
      title, host, fetched_text,
      content='stories', content_rowid='rowid',
      tokenize='porter unicode61'
    );
  `);
  db.run("INSERT INTO stories_fts(stories_fts) VALUES('rebuild')");
}

function ensureSchema(db: Database): boolean {
  const hadStoriesTable = tableExists(db, 'stories');
  const hadStoriesFts = tableExists(db, 'stories_fts');
  let changed = !hadStoriesTable;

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
  `);

  for (const [column, definition] of STORY_COLUMNS) {
    changed = ensureColumn(db, 'stories', column, definition) || changed;
  }

  db.run('CREATE INDEX IF NOT EXISTS idx_stories_time ON stories(time)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stories_host ON stories(host)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stories_score ON stories(score)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stories_category ON stories(primary_category)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stories_domain ON stories(primary_domain)');

  if (!hadStoriesFts || !ftsHasColumn(db, 'fetched_text')) {
    db.run('DROP TABLE IF EXISTS stories_fts');
    rebuildStoriesFts(db);
    changed = true;
  }

  return changed;
}

function readPreservedStoryFields(db: Database): Map<string, PreservedHnStoryFields> {
  const preserved = new Map<string, PreservedHnStoryFields>();
  const rows = db.exec(
    'SELECT id, fetched_text, fetched_status, categories, primary_category, domains, primary_domain FROM stories'
  );

  if (rows.length > 0) {
    for (const row of rows[0].values) {
      preserved.set(row[0] as string, {
        fetchedText: row[1] as string | null,
        fetchedStatus: row[2] as string | null,
        categories: row[3] as string | null,
        primaryCategory: row[4] as string | null,
        domains: row[5] as string | null,
        primaryDomain: row[6] as string | null,
      });
    }
  }

  return preserved;
}

export async function openHnStoriesDb(): Promise<Database> {
  const dbPath = storiesIndexPath();
  const hadDbFile = fs.existsSync(dbPath);
  const db = await openDb(dbPath);
  const changed = ensureSchema(db);
  if (hadDbFile && changed) saveDb(db, dbPath);
  return db;
}

export async function buildHnIndex(): Promise<{ recordCount: number }> {
  const db = await openHnStoriesDb();
  const cachePath = storiesCachePath();

  try {
    if (!fs.existsSync(cachePath)) {
      return { recordCount: 0 };
    }

    const preserved = readPreservedStoryFields(db);

    db.run('DELETE FROM stories');
    db.run('DELETE FROM stories_fts');

    let recordCount = 0;
    for (const line of fs.readFileSync(cachePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;

      let record: HnStoryRecord;
      try {
        record = JSON.parse(line) as HnStoryRecord;
      } catch {
        continue;
      }

      const prior = preserved.get(record.id);
      db.run(
        `INSERT INTO stories (
          id, hn_url, url, title, author, score, comments, time, source, host,
          fetched_text, fetched_status, categories, primary_category, domains, primary_domain, last_synced_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
        ]
      );
      recordCount++;
    }

    db.run(`
      INSERT INTO stories_fts(rowid, title, host, fetched_text)
      SELECT rowid, title, COALESCE(host, ''), COALESCE(fetched_text, '')
      FROM stories
    `);
    saveDb(db, storiesIndexPath());
    return { recordCount };
  } finally {
    db.close();
  }
}

export async function getHnStats(): Promise<any> {
  const db = await openHnStoriesDb();

  try {
    const one = (sql: string) => {
      const rows = db.exec(sql);
      return rows.length > 0 && rows[0].values.length > 0 ? rows[0].values[0] : null;
    };

    const total = (one('SELECT COUNT(*) FROM stories')?.[0] as number) ?? 0;
    const classified = (one('SELECT COUNT(*) FROM stories WHERE primary_category IS NOT NULL')?.[0] as number) ?? 0;
    const topHosts: Array<{ host: string; count: number }> = [];
    const hostRows = db.exec(
      "SELECT host, COUNT(*) c FROM stories WHERE host IS NOT NULL AND host != '' GROUP BY host ORDER BY c DESC LIMIT 15"
    );
    if (hostRows.length > 0) {
      for (const row of hostRows[0].values) {
        topHosts.push({ host: row[0] as string, count: row[1] as number });
      }
    }

    const topAuthors: Array<{ author: string; count: number }> = [];
    const authorRows = db.exec(
      "SELECT author, COUNT(*) c FROM stories WHERE author IS NOT NULL GROUP BY author ORDER BY c DESC LIMIT 15"
    );
    if (authorRows.length > 0) {
      for (const row of authorRows[0].values) {
        topAuthors.push({ author: row[0] as string, count: row[1] as number });
      }
    }

    const oldest = (one('SELECT MIN(time) FROM stories')?.[0] as string | null) ?? null;
    const newest = (one('SELECT MAX(time) FROM stories')?.[0] as string | null) ?? null;
    const avgScore = (one('SELECT ROUND(AVG(score),1) FROM stories')?.[0] as number) ?? 0;

    return {
      total,
      classified,
      unclassified: total - classified,
      topHosts,
      topAuthors,
      oldest,
      newest,
      avgScore,
    };
  } finally {
    db.close();
  }
}

function extractSearchTerms(query: string): string[] {
  return Array.from(new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)));
}

function sanitizeFtsQuery(query: string): string {
  const normalized = query.trim();
  if (!normalized) return '';

  const hasFts5Operator =
    /[*{}:^"()\\+:]/.test(normalized) ||
    /(^|\s)-\S/.test(normalized) ||
    /(^|\s)(AND|OR|NOT|NEAR)(\s|$)/i.test(normalized);

  if (!hasFts5Operator) return normalized;

  const sanitized = normalized
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => term.replace(/"/g, ''))
    .filter(Boolean)
    .map((term) => `"${term}"`)
    .join(' ');

  return sanitized.trim();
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

export async function searchHnStories(query: string, limit = 25): Promise<any[]> {
  const db = await openHnStoriesDb();
  const sanitizedQuery = sanitizeFtsQuery(query);

  try {
    if (!sanitizedQuery) return [];

    const stmt = db.prepare(`
      SELECT
        s.id,
        s.title,
        s.url,
        s.hn_url,
        s.host,
        s.score,
        s.comments,
        s.author,
        s.primary_category,
        s.primary_domain,
        s.fetched_text,
        bm25(stories_fts) AS search_score
      FROM stories_fts
      JOIN stories s ON s.rowid = stories_fts.rowid
      WHERE stories_fts MATCH ?
      ORDER BY search_score
      LIMIT ?
    `);
    stmt.bind([sanitizedQuery, limit]);

    const results: any[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      const fetchedText = typeof row.fetched_text === 'string' ? row.fetched_text : null;
      const fallbackSnippetSource = [row.title, row.url, row.host].filter(Boolean).join(' — ');
      delete row.fetched_text;

      results.push({
        ...row,
        snip: buildSearchSnippet(
          textMatchesSearchTerms(fetchedText, query) || !fallbackSnippetSource ? fetchedText : fallbackSnippetSource,
          query
        ),
      });
    }
    stmt.free();
    return results;
  } finally {
    db.close();
  }
}

export async function listHnStories(opts: {
  limit?: number;
  host?: string;
  category?: string;
  domain?: string;
} = {}): Promise<any[]> {
  const db = await openHnStoriesDb();

  try {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (opts.host) {
      where.push('host = ?');
      params.push(opts.host);
    }
    if (opts.category) {
      where.push('primary_category = ?');
      params.push(opts.category);
    }
    if (opts.domain) {
      where.push('primary_domain = ?');
      params.push(opts.domain);
    }

    params.push(Math.min(opts.limit ?? 50, 500));

    const sql = `
      SELECT id, title, url, hn_url, host, score, comments, author, time, primary_category, primary_domain
      FROM stories
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY score DESC
      LIMIT ?
    `;

    const stmt = db.prepare(sql);
    stmt.bind(params);

    const results: any[] = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject());
    }
    stmt.free();
    return results;
  } finally {
    db.close();
  }
}

export async function getHnCategoryCounts(): Promise<Record<string, number>> {
  const db = await openHnStoriesDb();

  try {
    const rows = db.exec(
      'SELECT primary_category, COUNT(*) FROM stories WHERE primary_category IS NOT NULL GROUP BY primary_category ORDER BY COUNT(*) DESC'
    );
    const counts: Record<string, number> = {};
    if (rows.length > 0) {
      for (const row of rows[0].values) {
        counts[row[0] as string] = row[1] as number;
      }
    }
    return counts;
  } finally {
    db.close();
  }
}

export async function getHnDomainCounts(): Promise<Record<string, number>> {
  const db = await openHnStoriesDb();

  try {
    const rows = db.exec(
      'SELECT primary_domain, COUNT(*) FROM stories WHERE primary_domain IS NOT NULL GROUP BY primary_domain ORDER BY COUNT(*) DESC'
    );
    const counts: Record<string, number> = {};
    if (rows.length > 0) {
      for (const row of rows[0].values) {
        counts[row[0] as string] = row[1] as number;
      }
    }
    return counts;
  } finally {
    db.close();
  }
}
