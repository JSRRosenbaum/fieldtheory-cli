import fs from 'node:fs';
import path from 'node:path';
import { openStarsDb } from './stars-db.js';
import { starsMdDir } from './stars-paths.js';

export interface ExportStarsMdOptions {
  outputDir?: string;
  overwrite?: boolean;
  onlyClassified?: boolean;
}

export interface ExportStarsMdResult {
  exported: number;
  skipped: number;
  outputDir: string;
}

interface StarsMdRow {
  id: string;
  url: string;
  description?: string | null;
  language?: string | null;
  languages_json?: string | null;
  topics?: string | null;
  stars?: number | null;
  forks?: number | null;
  license?: string | null;
  starred_at?: string | null;
  pushed_at?: string | null;
  homepage?: string | null;
  archived?: number | boolean | null;
  fork?: number | boolean | null;
  primary_category?: string | null;
  primary_domain?: string | null;
  readme_text?: string | null;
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

function buildTags(
  category: string | null,
  domain: string | null,
  topics: string | null | undefined,
  language: string | null | undefined
): string[] {
  const tags = new Set<string>();
  if (domain) tags.add(domain);
  if (category) tags.add(category);
  if (language) tags.add(`lang/${language.toLowerCase()}`);
  if (topics) {
    for (const topic of topics.split(',').map((value) => value.trim()).filter(Boolean).slice(0, 5)) {
      tags.add(topic);
    }
  }
  return [...tags];
}

function yamlString(value: string | null | undefined): string {
  return JSON.stringify(value ?? '');
}

function yamlScalar(value: string | null | undefined): string {
  return value == null ? 'null' : yamlString(value);
}

function formatLanguages(json: string | null | undefined): string {
  if (!json) return '';

  try {
    const langs = JSON.parse(json) as Record<string, number>;
    const entries = Object.entries(langs).filter(([, bytes]) => Number.isFinite(bytes) && bytes > 0);
    if (entries.length === 0) return '';

    const total = entries.reduce((sum, [, bytes]) => sum + bytes, 0);
    if (total <= 0) return '';

    return entries
      .sort(([, a], [, b]) => b - a)
      .slice(0, 5)
      .map(([lang, bytes]) => `${lang} ${Math.round((bytes / total) * 100)}%`)
      .join(', ');
  } catch {
    return '';
  }
}

function resolveImageRefs(readme: string, repoId: string): string {
  const refDefs = new Map<string, string>();
  const defRe = /^\[([^\]]+)\]:\s*(\S+)/gm;
  let match: RegExpExecArray | null;

  while ((match = defRe.exec(readme)) !== null) {
    let url = match[2];
    if (url.startsWith('./') || url.startsWith('../') || (!url.startsWith('http') && !url.startsWith('/'))) {
      url = `https://raw.githubusercontent.com/${repoId}/HEAD/${url.replace(/^\.\//, '')}`;
    }
    refDefs.set(match[1].toLowerCase(), url);
  }

  if (refDefs.size === 0) return readme;

  return readme.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (fullMatch, alt, ref) => {
    const url = refDefs.get(String(ref).toLowerCase());
    return url ? `![${alt}](${url})` : fullMatch;
  });
}

function cleanReadme(text: string): string {
  let cleaned = text.replace(/^##\s*Sponsors?\b[\s\S]*/m, '');

  cleaned = cleaned.replace(/<table[\s\S]*/i, '');

  cleaned = cleaned
    .replace(/\[!\[.*?\]\(https?:\/\/[^)]*(?:sponsor|assets\.router|badge)[^)]*\)\]\([^)]*\)/gi, '')
    .replace(/This project is sponsored by[\s\S]*?(?:\n\n|\n---)/gi, '\n')
    .replace(/Get \d+% OFF[\s\S]*?\n/gi, '')
    .replace(/https?:\/\/[^\s]*(?:\?aff=|\?ic=|promo)[^\s]*/gi, '')
    .replace(/GLM CODING PLAN[\s\S]*?\n\n/gi, '')
    .replace(/Thanks to \w+ for sponsoring[\s\S]*?\n\n/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned;
}

function buildStarsMd(row: StarsMdRow): string {
  const primaryCategory = normalizeMetadataValue(row.primary_category, { excludeUnclassified: true });
  const primaryDomain = normalizeMetadataValue(row.primary_domain);
  const tags = buildTags(primaryCategory, primaryDomain, row.topics, row.language);
  const starredDate = typeof row.starred_at === 'string' ? row.starred_at.slice(0, 10) : '';
  const pushedDate = typeof row.pushed_at === 'string' ? row.pushed_at.slice(0, 10) : '';
  const langBreakdown = formatLanguages(row.languages_json);
  const flags: string[] = [];
  if (row.archived) flags.push('ARCHIVED');
  if (row.fork) flags.push('FORK');

  const readme = typeof row.readme_text === 'string' && row.readme_text.trim()
    ? cleanReadme(resolveImageRefs(row.readme_text, row.id)).trim()
    : '';

  const lines: string[] = [
    '---',
    'source: fstar_repo',
    `repo: ${yamlString(row.id)}`,
    `url: ${yamlString(row.url)}`,
    `language: ${yamlScalar(normalizeMetadataValue(row.language))}`,
    `stars: ${Number(row.stars ?? 0)}`,
    `forks: ${Number(row.forks ?? 0)}`,
    `license: ${yamlScalar(normalizeMetadataValue(row.license))}`,
    `starred_at: ${yamlString(starredDate)}`,
    `pushed_at: ${yamlString(pushedDate)}`,
    `primary_category: ${yamlScalar(primaryCategory)}`,
    `primary_domain: ${yamlScalar(primaryDomain)}`,
    `tags: ${JSON.stringify(tags)}`,
    'status: pending',
    '---',
    '',
    `# ${row.id}`,
    '',
    `**${row.description ?? '(no description)'}**`,
    '',
    `★ ${Number(row.stars ?? 0)} · ⑂ ${Number(row.forks ?? 0)} · ${row.language ?? '?'} · ${row.license ?? 'no license'}${flags.length ? ' · ' + flags.join(' ') : ''}`,
    `**Starred:** ${starredDate} · **Last push:** ${pushedDate}`,
  ];

  if (row.homepage) {
    lines.push(`**Homepage:** ${row.homepage}`);
  }

  lines.push(`**Category:** ${primaryCategory ?? '—'} · **Domain:** ${primaryDomain ?? '—'}`);

  if (langBreakdown) {
    lines.push('');
    lines.push(`**Languages:** ${langBreakdown}`);
  }

  if (readme) {
    lines.push('');
    lines.push('## README');
    lines.push('');
    lines.push(readme);
  }

  lines.push('');
  lines.push('---');
  lines.push(`*Exported by fstar · ${row.url}*`);
  lines.push('');

  return lines.join('\n');
}

export function buildStarsMdForTest(row: StarsMdRow): string {
  return buildStarsMd(row);
}

export async function exportStarsMd(opts: ExportStarsMdOptions = {}): Promise<ExportStarsMdResult> {
  const outputDir = opts.outputDir ?? starsMdDir();
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const db = await openStarsDb();
  try {
    const where = opts.onlyClassified
      ? `WHERE unstarred_at IS NULL
           AND primary_category IS NOT NULL
           AND TRIM(primary_category) != ''
           AND LOWER(TRIM(primary_category)) != 'unclassified'`
      : 'WHERE unstarred_at IS NULL';

    const stmt = db.prepare(`
      SELECT id, url, description, language, languages_json, topics,
             stars, forks, license, starred_at, pushed_at, homepage,
             archived, fork, primary_category, primary_domain, readme_text
        FROM stars ${where}
        ORDER BY starred_at DESC
    `);

    try {
      let exported = 0;
      let skipped = 0;

      while (stmt.step()) {
        const row = stmt.getAsObject() as unknown as StarsMdRow;
        const filePath = path.join(outputDir, `fstar_${row.id.replace('/', '_')}.md`);

        if (!opts.overwrite && fs.existsSync(filePath)) {
          skipped += 1;
          continue;
        }

        fs.writeFileSync(filePath, buildStarsMd(row), 'utf8');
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
