import fs from 'node:fs';
import path from 'node:path';
import { openWebBookmarksDb } from './web-db.js';
import { webMdDir } from './web-paths.js';

const DEFAULT_OUTPUT_DIR = webMdDir();

// Strip common nav/footer noise that Lightpanda's extraction heuristic
// missed. This is a post-processing pass on fetched_text before export.
const NAV_NOISE_PATTERNS = [
  /^Navigation Menu$/m,
  /^Toggle navigation\s*$/m,
  /^Homepage$/m,
  /^Sign in\s*$/m,
  /^Appearance settings\s*$/m,
  /GitHub Copilot\s*Write better code with AI/,
  /GitHub Spark\s*Build and deploy intelligent apps/,
  /GitHub Models\s*Manage and compare prompts/,
  /MCP Registry\s*(?:New\s*)?Integrate external tools/,
  /Actions\s*Automate any workflow/,
  /Codespaces\s*Instant dev environments/,
  /Issues\s*Plan and track work/,
  /Code Review\s*Manage code changes/,
  /GitHub Advanced Security/,
  /Code security\s*Secure your code/,
  /Secret protection\s*Stop leaks/,
  /\(\[\]\(https:\/\/github\.com\/features\/[^)]*\)\)/g,
  /GitHub Sponsors\s*Fund open source/,
  /Enterprise platform\s*AI/,
  /Copilot for Business/,
  /Premium Support\s*Enterprise/,
  /Search or jump to/,
  /Search code, repositories/,
  /Provide feedback/,
  /We read every piece of feedback/,
  /Include my email address/,
  /Enterprise\-grade/,
  /Save my preference/,
  /^Skip to (?:content|main|navigation)\s*$/m,
  /^Search\.\.\.\s*$/m,
  /^Menu\s*$/m,
  /^Close\s*$/m,
  /We use cookies/i,
  /Accept (?:all )?cookies/i,
  /^Guidelines\s*$/m,
  /^Terms of Service/m,
  /^Privacy Policy/m,
  /^Cookie Policy/m,
  /^Get the Reddit app/m,
  /^Log In\s*\/\s*Sign Up/m,
  /^Back to results/m,
  /^Deliver to\s/m,
];

const NOISE_LINE_PATTERNS = [
  /^AI CODE CREATION$/,
  /^DEVELOPER WORKFLOWS$/,
  /^APPLICATION SECURITY$/,
  /^EXPLORE$/,
  /^Platform$/,
  /^Solutions$/,
  /^Open Source$/,
  /^Pricing$/,
  /^[-*•]\s*$/,
  /^\(\[\]\([^)]*\)\)$/,
  /^\[\]\([^)]*\)$/,
];

function cleanBody(text: string | null): string {
  if (!text) return '';

  let cleaned = text;
  for (const pat of NAV_NOISE_PATTERNS) {
    cleaned = cleaned.replace(pat, '');
  }

  const lines = cleaned.split('\n');
  const kept: string[] = [];
  let foundContent = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!foundContent && !trimmed) continue;
    if (NOISE_LINE_PATTERNS.some((pattern) => pattern.test(trimmed))) continue;
    if (!foundContent && trimmed.length < 20 && !/[.!?:,]/.test(trimmed) && !/^#/.test(trimmed)) continue;

    if (trimmed.length > 40 || /^#/.test(trimmed)) {
      foundContent = true;
    }

    if (foundContent) kept.push(line);
  }

  let result = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const resultLines = result.split('\n').filter(Boolean);
  if (resultLines.length > 3) {
    const shortLines = resultLines.filter((line) => line.trim().length < 40).length;
    const noiseRatio = shortLines / resultLines.length;
    if (noiseRatio > 0.6) {
      const paragraphs = resultLines.filter((line) => line.trim().length > 60);
      result = paragraphs.join('\n\n').trim();
    }
  }

  return result;
}

function formatTags(category: string | null, domain: string | null): string {
  const tags: string[] = [];
  if (domain) tags.push(domain);
  if (category) tags.push(category);
  return tags.length ? `[${tags.join(', ')}]` : '[]';
}

function sourceLabel(source: string | null | undefined): string {
  if (source === 'both') return 'Chrome + Firefox bookmark';
  if (source === 'chrome') return 'Chrome bookmark';
  if (source === 'firefox') return 'Firefox bookmark';
  return 'Browser bookmark';
}

export interface ExportWebMdOptions {
  outputDir?: string;
  overwrite?: boolean;
  onlyClassified?: boolean;
  skipLowValue?: boolean;
}

export interface ExportWebMdResult {
  exported: number;
  skipped: number;
  outputDir: string;
}

export function buildWebMdForTest(row: any): string {
  const NAV_TITLES = /^(navigation menu|toggle navigation|sign in|homepage|skip to content|menu)$/i;
  const fetchedTitle = row.fetched_title && !NAV_TITLES.test(String(row.fetched_title).trim()) ? row.fetched_title : null;
  const title = row.title || fetchedTitle || row.host || '(untitled)';
  const pageTitle = String(title).replace(/[|\\]/g, '-');
  const tags = formatTags(row.primary_category ?? null, row.primary_domain ?? null);
  const dateAdded = row.date_added ? String(row.date_added).slice(0, 10) : String(row.last_synced_at ?? '').slice(0, 10);

  let body = '';
  const cleaned = cleanBody(row.fetched_text ?? null);
  if (cleaned) {
    const lines = cleaned.split('\n').filter(Boolean);
    const firstLine = lines[0] ?? '';
    const rest = lines.slice(1).join('\n').trim();
    body = rest ? `> ${firstLine}\n\n${rest}` : `> ${firstLine}`;
  }

  const waybackNote = row.wayback_url ? `\n**Wayback snapshot:** ${row.wayback_url}\n` : '';

  return `---
source: web_bookmark
url: "${row.url}"
host: "${row.host}"
date_added: "${dateAdded}"
folder_path: "${row.folder_path ?? ''}"
primary_category: ${row.primary_category ?? 'null'}
primary_domain: ${row.primary_domain ?? 'null'}
tags: ${tags}
status: pending
---

# ${pageTitle}

**URL:** ${row.url}
**Host:** ${row.host}
**Category:** ${row.primary_category ?? '—'} · **Domain:** ${row.primary_domain ?? '—'}
**Source:** ${sourceLabel(row.source ?? null)} · ${row.folder_path ?? 'unfiled'}
${waybackNote}
${body}

---
*Exported by ft web · ${row.id}*
`;
}

export async function exportWebMd(opts: ExportWebMdOptions = {}): Promise<ExportWebMdResult> {
  const outDir = opts.outputDir ?? DEFAULT_OUTPUT_DIR;
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const db = await openWebBookmarksDb();
  try {
    const where: string[] = [];
    if (opts.onlyClassified) where.push("primary_category IS NOT NULL AND TRIM(primary_category) != ''");
    if (opts.skipLowValue) where.push("primary_category != 'low-value'");
    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const stmt = db.prepare(`
      SELECT id, url, canonical_url, host, title, source, folder_path,
             date_added, fetched_title, fetched_text, fetched_status,
             primary_category, primary_domain, categories, domains,
             wayback_url, last_synced_at
        FROM bookmarks ${whereClause}
        ORDER BY COALESCE(date_added, last_synced_at) DESC
    `);

    let exported = 0;
    let skipped = 0;

    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      const filepath = path.join(outDir, `web_${row.id}.md`);
      if (!opts.overwrite && fs.existsSync(filepath)) {
        skipped++;
        continue;
      }

      fs.writeFileSync(filepath, buildWebMdForTest(row), 'utf8');
      exported++;
    }

    stmt.free();
    return { exported, skipped, outputDir: outDir };
  } finally {
    db.close();
  }
}

export const exportMd = exportWebMd;
