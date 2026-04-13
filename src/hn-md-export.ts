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
    CREATE INDEX IF NOT EXISTS idx_stories_category ON stories(primary_category);
    CREATE INDEX IF NOT EXISTS idx_stories_domain ON stories(primary_domain);
  `);
}

async function openStoriesDb(): Promise<Database> {
  const db = await openDb(storiesIndexPath());
  ensureStoriesSchema(db);
  return db;
}

function formatTags(category: string | null | undefined, domain: string | null | undefined): string {
  const tags: string[] = ['hn'];
  if (domain) tags.push(domain);
  if (category) tags.push(category);
  return `[${tags.join(', ')}]`;
}

function yamlString(value: string | null | undefined): string {
  return `"${(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function safeTitle(title: string | null | undefined): string {
  return (title ?? 'Untitled HN Story').replace(/[|\\]/g, '-');
}

function buildHnMd(row: any): string {
  const tags = formatTags(row.primary_category, row.primary_domain);
  const date = typeof row.time === 'string' ? row.time.slice(0, 10) : '';
  const lines: string[] = [
    '---',
    'source: hn_story',
    `hn_id: ${yamlString(String(row.id ?? ''))}`,
    `hn_url: ${yamlString(row.hn_url)}`,
    `url: ${yamlString(row.url)}`,
    `host: ${yamlString(row.host ?? 'news.ycombinator.com')}`,
    `author: ${yamlString(row.author)}`,
    `score: ${Number(row.score ?? 0)}`,
    `comments: ${Number(row.comments ?? 0)}`,
    `date: ${yamlString(date)}`,
    `primary_category: ${row.primary_category ?? 'null'}`,
    `primary_domain: ${row.primary_domain ?? 'null'}`,
    `tags: ${tags}`,
    'status: pending',
    '---',
    '',
    `# ${safeTitle(row.title)}`,
    '',
    `▲ ${Number(row.score ?? 0)} · ${Number(row.comments ?? 0)} comments · by ${row.author ?? '?'} · ${date}`,
    `**Host:** ${row.host ?? 'news.ycombinator.com'}`,
    `**Category:** ${row.primary_category ?? '—'} · **Domain:** ${row.primary_domain ?? '—'}`,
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
    const where = opts.onlyClassified ? 'WHERE primary_category IS NOT NULL' : '';
    const stmt = db.prepare(`
      SELECT id, hn_url, url, title, author, score, comments, time,
             source, host, primary_category, primary_domain
        FROM stories ${where}
        ORDER BY time DESC
    `);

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

    stmt.free();
    return { exported, skipped, outputDir };
  } finally {
    db.close();
  }
}
