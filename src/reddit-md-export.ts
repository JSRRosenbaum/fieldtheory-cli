import fs from 'node:fs';
import path from 'node:path';
import { openRedditSavedItemsDb } from './reddit-db.js';
import { redditMdDir } from './reddit-paths.js';

export interface ExportRedditMdOptions {
  outputDir?: string;
  overwrite?: boolean;
  onlyClassified?: boolean;
}

export interface ExportRedditMdResult {
  exported: number;
  skipped: number;
  outputDir: string;
}

function normalizeMetadataValue(
  value: string | null | undefined,
  opts: { excludeUnclassified?: boolean } = {},
): string | null {
  if (typeof value !== 'string') return null;

  const normalized = value.trim();
  if (!normalized) return null;
  if (opts.excludeUnclassified && normalized.toLowerCase() === 'unclassified') return null;
  return normalized;
}

function buildTags(category: string | null, domain: string | null, subreddit: string | null): string[] {
  const tags = new Set<string>(['reddit']);
  if (subreddit) tags.add(`r-${subreddit.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase()}`);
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
  return (title ?? 'Untitled Reddit Saved Item').replace(/[|\\]/g, '-');
}

function buildRedditMd(row: any): string {
  const primaryCategory = normalizeMetadataValue(row.primary_category, { excludeUnclassified: true });
  const primaryDomain = normalizeMetadataValue(row.primary_domain);
  const subreddit = normalizeMetadataValue(row.subreddit);
  const host = normalizeMetadataValue(row.host) ?? 'reddit.com';
  const author = normalizeMetadataValue(row.author);
  const tags = buildTags(primaryCategory, primaryDomain, subreddit);
  const date = typeof row.saved_at === 'string' ? row.saved_at.slice(0, 10) : '';
  const lines: string[] = [
    '---',
    'source: reddit_saved_item',
    `reddit_id: ${yamlString(String(row.id ?? ''))}`,
    `kind: ${yamlString(row.kind)}`,
    `permalink: ${yamlString(row.permalink)}`,
    `url: ${yamlString(row.url ?? row.permalink)}`,
    `host: ${yamlString(host)}`,
    `author: ${yamlString(author)}`,
    `subreddit: ${yamlString(subreddit)}`,
    `score: ${Number(row.score ?? 0)}`,
    `saved_at: ${yamlString(date)}`,
    `primary_category: ${yamlScalar(primaryCategory)}`,
    `primary_domain: ${yamlScalar(primaryDomain)}`,
    `tags: ${JSON.stringify(tags)}`,
    'status: pending',
    '---',
    '',
    `# ${safeTitle(row.title ?? row.permalink ?? row.id)}`,
    '',
    `↑ ${Number(row.score ?? 0)} · ${subreddit ? `r/${subreddit}` : 'no subreddit'} · by ${author ?? '?'} · ${date}`,
    `**Host:** ${host}`,
    `**Category:** ${primaryCategory ?? '—'} · **Domain:** ${primaryDomain ?? '—'}`,
    '',
  ];

  if (row.url) {
    lines.push(`**Link:** ${row.url}`);
  }

  lines.push(`**Permalink:** ${row.permalink}`);
  lines.push('');

  if (typeof row.text === 'string' && row.text.trim()) {
    lines.push('## Notes');
    lines.push('');
    lines.push(row.text.trim());
    lines.push('');
  }

  lines.push('---');
  lines.push('*Exported by ft reddit*');
  lines.push('');

  return lines.join('\n');
}

export function buildRedditMdForTest(row: any): string {
  return buildRedditMd(row);
}

export async function exportRedditMd(opts: ExportRedditMdOptions = {}): Promise<ExportRedditMdResult> {
  const outputDir = opts.outputDir ?? redditMdDir();
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const db = await openRedditSavedItemsDb();
  try {
    const where = opts.onlyClassified
      ? `WHERE primary_category IS NOT NULL
           AND TRIM(primary_category) != ''
           AND LOWER(TRIM(primary_category)) != 'unclassified'`
      : '';
    const stmt = db.prepare(`
      SELECT id, kind, permalink, url, title, text, author, subreddit, score, saved_at, host, primary_category, primary_domain
      FROM saved_items ${where}
      ORDER BY saved_at DESC
    `);

    try {
      let exported = 0;
      let skipped = 0;

      while (stmt.step()) {
        const row = stmt.getAsObject() as any;
        const filePath = path.join(outputDir, `fr_${row.id}.md`);

        if (!opts.overwrite && fs.existsSync(filePath)) {
          skipped += 1;
          continue;
        }

        fs.writeFileSync(filePath, buildRedditMd(row), 'utf8');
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
