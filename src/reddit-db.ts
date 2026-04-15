import type { Database } from 'sql.js';
import fs from 'node:fs';
import { openDb, saveDb } from './db.js';
import { redditSavedItemsCachePath, redditSavedItemsIndexPath } from './reddit-paths.js';

export interface RedditSavedRecord {
  id: string;
  kind: string;
  permalink: string;
  url: string | null;
  title: string | null;
  text: string | null;
  author: string | null;
  subreddit: string | null;
  score: number;
  savedAt: string | null;
  host: string;
  fetchedText: string | null;
  fetchedStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
  lastSyncedAt: string;
}

interface PreservedFields {
  fetchedText: string | null;
  fetchedStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
}

const SAVED_ITEM_COLUMNS = [
  ['kind', "TEXT NOT NULL DEFAULT ''"],
  ['permalink', "TEXT NOT NULL DEFAULT ''"],
  ['url', 'TEXT'],
  ['title', 'TEXT'],
  ['text', 'TEXT'],
  ['author', 'TEXT'],
  ['subreddit', 'TEXT'],
  ['score', 'INTEGER NOT NULL DEFAULT 0'],
  ['saved_at', 'TEXT'],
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
    db.exec(`SELECT ${column} FROM saved_items_fts LIMIT 0`);
    return true;
  } catch {
    return false;
  }
}

function rebuildSavedItemsFts(db: Database): void {
  db.run(`
    CREATE VIRTUAL TABLE saved_items_fts USING fts5(
      title, text, subreddit, host, fetched_text,
      content='saved_items', content_rowid='rowid',
      tokenize='porter unicode61'
    );
  `);
  db.run("INSERT INTO saved_items_fts(saved_items_fts) VALUES('rebuild')");
}

function ensureSchema(db: Database): boolean {
  const hadTable = tableExists(db, 'saved_items');
  const hadFts = tableExists(db, 'saved_items_fts');
  let changed = !hadTable;

  db.run(`
    CREATE TABLE IF NOT EXISTS saved_items (
      id               TEXT PRIMARY KEY,
      kind             TEXT NOT NULL,
      permalink        TEXT NOT NULL,
      url              TEXT,
      title            TEXT,
      text             TEXT,
      author           TEXT,
      subreddit        TEXT,
      score            INTEGER NOT NULL DEFAULT 0,
      saved_at         TEXT,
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

  for (const [column, definition] of SAVED_ITEM_COLUMNS) {
    changed = ensureColumn(db, 'saved_items', column, definition) || changed;
  }

  db.run('CREATE INDEX IF NOT EXISTS idx_saved_items_saved_at ON saved_items(saved_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_saved_items_host ON saved_items(host)');
  db.run('CREATE INDEX IF NOT EXISTS idx_saved_items_subreddit ON saved_items(subreddit)');
  db.run('CREATE INDEX IF NOT EXISTS idx_saved_items_category ON saved_items(primary_category)');
  db.run('CREATE INDEX IF NOT EXISTS idx_saved_items_domain ON saved_items(primary_domain)');

  if (!hadFts || !ftsHasColumn(db, 'fetched_text')) {
    db.run('DROP TABLE IF EXISTS saved_items_fts');
    rebuildSavedItemsFts(db);
    changed = true;
  }

  return changed;
}

function readPreservedFields(db: Database): Map<string, PreservedFields> {
  const preserved = new Map<string, PreservedFields>();
  const rows = db.exec(
    'SELECT id, fetched_text, fetched_status, categories, primary_category, domains, primary_domain FROM saved_items'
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

  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => term.replace(/"/g, ''))
    .filter(Boolean)
    .map((term) => `"${term}"`)
    .join(' ')
    .trim();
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

export async function openRedditSavedItemsDb(): Promise<Database> {
  const dbPath = redditSavedItemsIndexPath();
  const hadDbFile = fs.existsSync(dbPath);
  const db = await openDb(dbPath);
  const changed = ensureSchema(db);
  if (hadDbFile && changed) saveDb(db, dbPath);
  return db;
}

export async function buildRedditIndex(): Promise<{ recordCount: number }> {
  const db = await openRedditSavedItemsDb();
  const cachePath = redditSavedItemsCachePath();

  try {
    if (!fs.existsSync(cachePath)) {
      return { recordCount: 0 };
    }

    const preserved = readPreservedFields(db);
    db.run('DELETE FROM saved_items');
    db.run('DELETE FROM saved_items_fts');

    let recordCount = 0;
    for (const line of fs.readFileSync(cachePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;

      let record: RedditSavedRecord;
      try {
        record = JSON.parse(line) as RedditSavedRecord;
      } catch {
        continue;
      }

      const prior = preserved.get(record.id);
      db.run(
        `INSERT INTO saved_items (
          id, kind, permalink, url, title, text, author, subreddit, score, saved_at, host,
          fetched_text, fetched_status, categories, primary_category, domains, primary_domain, last_synced_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          record.id,
          record.kind,
          record.permalink,
          record.url,
          record.title,
          record.text,
          record.author,
          record.subreddit,
          record.score,
          record.savedAt,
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
      recordCount += 1;
    }

    db.run(`
      INSERT INTO saved_items_fts(rowid, title, text, subreddit, host, fetched_text)
      SELECT rowid, COALESCE(title, ''), COALESCE(text, ''), COALESCE(subreddit, ''), COALESCE(host, ''), COALESCE(fetched_text, '')
      FROM saved_items
    `);
    saveDb(db, redditSavedItemsIndexPath());
    return { recordCount };
  } finally {
    db.close();
  }
}

export async function getRedditStats(): Promise<any> {
  const db = await openRedditSavedItemsDb();
  try {
    const one = (sql: string) => {
      const rows = db.exec(sql);
      return rows.length > 0 && rows[0].values.length > 0 ? rows[0].values[0] : null;
    };

    const total = (one('SELECT COUNT(*) FROM saved_items')?.[0] as number) ?? 0;
    const classified = (one('SELECT COUNT(*) FROM saved_items WHERE primary_category IS NOT NULL')?.[0] as number) ?? 0;

    const topHosts: Array<{ host: string; count: number }> = [];
    const hostRows = db.exec(
      "SELECT host, COUNT(*) c FROM saved_items WHERE host IS NOT NULL AND host != '' GROUP BY host ORDER BY c DESC LIMIT 15"
    );
    if (hostRows.length > 0) {
      for (const row of hostRows[0].values) {
        topHosts.push({ host: row[0] as string, count: row[1] as number });
      }
    }

    const topSubreddits: Array<{ subreddit: string; count: number }> = [];
    const subredditRows = db.exec(
      "SELECT subreddit, COUNT(*) c FROM saved_items WHERE subreddit IS NOT NULL AND subreddit != '' GROUP BY subreddit ORDER BY c DESC LIMIT 15"
    );
    if (subredditRows.length > 0) {
      for (const row of subredditRows[0].values) {
        topSubreddits.push({ subreddit: row[0] as string, count: row[1] as number });
      }
    }

    const oldest = (one('SELECT MIN(saved_at) FROM saved_items')?.[0] as string | null) ?? null;
    const newest = (one('SELECT MAX(saved_at) FROM saved_items')?.[0] as string | null) ?? null;
    const avgScore = (one('SELECT ROUND(AVG(score),1) FROM saved_items')?.[0] as number) ?? 0;

    return {
      total,
      classified,
      unclassified: total - classified,
      topHosts,
      topSubreddits,
      oldest,
      newest,
      avgScore,
    };
  } finally {
    db.close();
  }
}

export async function searchRedditSavedItems(query: string, limit = 25): Promise<any[]> {
  const db = await openRedditSavedItemsDb();
  const sanitizedQuery = sanitizeFtsQuery(query);

  try {
    if (!sanitizedQuery) return [];

    const stmt = db.prepare(`
      SELECT
        s.id,
        s.kind,
        s.title,
        s.text,
        s.url,
        s.permalink,
        s.subreddit,
        s.author,
        s.host,
        s.score,
        s.primary_category,
        s.primary_domain,
        s.fetched_text,
        bm25(saved_items_fts) AS search_score
      FROM saved_items_fts
      JOIN saved_items s ON s.rowid = saved_items_fts.rowid
      WHERE saved_items_fts MATCH ?
      ORDER BY search_score
      LIMIT ?
    `);
    stmt.bind([sanitizedQuery, limit]);

    const results: any[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      const fetchedText = typeof row.fetched_text === 'string' ? row.fetched_text : null;
      const fallbackSnippetSource = [row.title, row.text, row.subreddit, row.url].filter(Boolean).join(' — ');
      delete row.fetched_text;
      results.push({
        ...row,
        snippet: buildSearchSnippet(
          textMatchesSearchTerms(fetchedText, query) || !fallbackSnippetSource ? fetchedText : fallbackSnippetSource,
          query,
        ),
      });
    }
    stmt.free();
    return results;
  } finally {
    db.close();
  }
}

export async function listRedditSavedItems(opts: {
  limit?: number;
  host?: string;
  category?: string;
  domain?: string;
  subreddit?: string;
} = {}): Promise<any[]> {
  const db = await openRedditSavedItemsDb();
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
    if (opts.subreddit) {
      where.push('subreddit = ?');
      params.push(opts.subreddit);
    }

    params.push(Math.min(opts.limit ?? 50, 500));

    const stmt = db.prepare(`
      SELECT id, kind, title, text, url, permalink, subreddit, author, host, score, saved_at, primary_category, primary_domain
      FROM saved_items
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY saved_at DESC
      LIMIT ?
    `);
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

export async function getRedditCategoryCounts(): Promise<Record<string, number>> {
  const db = await openRedditSavedItemsDb();
  try {
    const rows = db.exec(
      'SELECT primary_category, COUNT(*) FROM saved_items WHERE primary_category IS NOT NULL GROUP BY primary_category ORDER BY COUNT(*) DESC'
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

export async function getRedditDomainCounts(): Promise<Record<string, number>> {
  const db = await openRedditSavedItemsDb();
  try {
    const rows = db.exec(
      'SELECT primary_domain, COUNT(*) FROM saved_items WHERE primary_domain IS NOT NULL GROUP BY primary_domain ORDER BY COUNT(*) DESC'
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
