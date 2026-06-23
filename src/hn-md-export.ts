import fs from 'node:fs';
import path from 'node:path';
import type { Database } from 'sql.js';
import { openDb } from './db.js';
import { hnMdDir, storiesIndexPath } from './hn-paths.js';

export interface ExportHnMdOptions {
  outputDir?: string;
  overwrite?: boolean;
  onlyClassified?: boolean;
}

export interface ExportHnMdResult {
  exported: number;
  skipped: number;
  outputDir: string;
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

function ensureStoriesSchema(db: Database): void {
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
      source           TEXT NOT NULL DEFAULT 'favorites',
      host             TEXT,
      fetched_text     TEXT,
      fetched_status   TEXT,
      categories       TEXT,
      primary_category TEXT,
      domains          TEXT,
      primary_domain   TEXT,
      last_synced_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_stories_time ON stories(time);
  `);

  ensureColumn(db, 'stories', 'categories', 'TEXT');
  ensureColumn(db, 'stories', 'primary_category', 'TEXT');
  ensureColumn(db, 'stories', 'domains', 'TEXT');
  ensureColumn(db, 'stories', 'primary_domain', 'TEXT');
  ensureColumn(db, 'stories', 'last_synced_at', 'TEXT');

  db.run('CREATE INDEX IF NOT EXISTS idx_stories_category ON stories(primary_category)');
  db.run('CREATE INDEX IF NOT EXISTS idx_stories_domain ON stories(primary_domain)');
}

async function openStoriesDb(): Promise<Database> {
  const db = await openDb(storiesIndexPath());
  ensureStoriesSchema(db);
  return db;
}

function normalizeMetadataValue(
  value: string | null | undefined,
  opts: { excludeUnclassified?: boolean } = {}
): string | null {
  if (typeof value !== 'string') return null;

  const normalized = value.trim();
  if (!normalized) return null;
  if (opts.excludeUnclassified && normalized.toLowerCase() === 'unclassified') return null;
  return normalized;
}

function buildTags(category: string | null, domain: string | null): string[] {
  const tags = new Set<string>(['hn']);
  if (domain) tags.add(domain);
  if (category) tags.add(category);
  return [...tags];
}

function yamlString(value: string | null | undefined): string {
  return JSON.stringify(value ?? '');
}

function yamlScalar(value: string | null | undefined): string {
  return value == null ? 'null' : yamlString(value);
}

function safeTitle(title: string | null | undefined): string {
  return (title ?? 'Untitled HN Story').replace(/[|\\]/g, '-');
}

function buildHnMd(row: any): string {
  const primaryCategory = normalizeMetadataValue(row.primary_category, { excludeUnclassified: true });
  const primaryDomain = normalizeMetadataValue(row.primary_domain);
  const host = normalizeMetadataValue(row.host) ?? 'news.ycombinator.com';
  const author = normalizeMetadataValue(row.author);
  const tags = buildTags(primaryCategory, primaryDomain);
  const date = typeof row.time === 'string' ? row.time.slice(0, 10) : '';
  const lines: string[] = [
    '---',
    'source: hn_story',
    `hn_id: ${yamlString(String(row.id ?? ''))}`,
    `hn_url: ${yamlString(row.hn_url)}`,
    `url: ${yamlString(row.url)}`,
    `host: ${yamlString(host)}`,
    `author: ${yamlString(author)}`,
    `score: ${Number(row.score ?? 0)}`,
    `comments: ${Number(row.comments ?? 0)}`,
    `date: ${yamlString(date)}`,
    `primary_category: ${yamlScalar(primaryCategory)}`,
    `primary_domain: ${yamlScalar(primaryDomain)}`,
    `tags: ${JSON.stringify(tags)}`,
    'status: pending',
    '---',
    '',
    `# ${safeTitle(row.title)}`,
    '',
    `▲ ${Number(row.score ?? 0)} · ${Number(row.comments ?? 0)} comments · by ${author ?? '?'} · ${date}`,
    `**Host:** ${host}`,
    `**Category:** ${primaryCategory ?? '—'} · **Domain:** ${primaryDomain ?? '—'}`,
    '',
  ];

  if (row.url) {
    lines.push(`**Link:** ${row.url}`);
  }

  lines.push(`**HN Discussion:** ${row.hn_url}`);
  lines.push('');
  lines.push('---');
  lines.push('*Exported by ft hn*');
  lines.push('');

  return lines.join('\n');
}

export function buildHnMdForTest(row: any): string {
  return buildHnMd(row);
}

export async function exportHnMd(opts: ExportHnMdOptions = {}): Promise<ExportHnMdResult> {
  const outputDir = opts.outputDir ?? hnMdDir();
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  if (!fs.existsSync(storiesIndexPath())) {
    return { exported: 0, skipped: 0, outputDir };
  }

  const db = await openStoriesDb();
  try {
    const where = opts.onlyClassified
      ? `WHERE primary_category IS NOT NULL
           AND TRIM(primary_category) != ''
           AND LOWER(TRIM(primary_category)) != 'unclassified'`
      : '';
    const stmt = db.prepare(`
      SELECT id, hn_url, url, title, author, score, comments, time,
             source, host, primary_category, primary_domain
        FROM stories ${where}
        ORDER BY time DESC
    `);

    try {
      let exported = 0;
      let skipped = 0;

      while (stmt.step()) {
        const row = stmt.getAsObject() as any;
        const filename = `fhn_${row.id}.md`;
        const filePath = path.join(outputDir, filename);

        if (!opts.overwrite && fs.existsSync(filePath)) {
          skipped += 1;
          continue;
        }

        fs.writeFileSync(filePath, buildHnMd(row), 'utf8');
        exported += 1;
      }

      return { exported, skipped, outputDir };
    } finally {
      stmt.free();
    }
  } finally {
    db.close();
  }
}
