import fs from 'node:fs';
import { openWebBookmarksDb, getWebCategoryCounts, getWebDomainCounts } from './web-db.js';
import { bookmarksCachePath } from './web-paths.js';
import type { ResolvedEngine } from './engine.js';
import { invokeEngineAsync } from './engine.js';

export interface SimplifyReport {
  deadLinks: DeadLink[];
  duplicates: DuplicateGroup[];
  lowValue: LowValueBookmark[];
  orphanHosts: OrphanHost[];
  heatmap: HeatmapEntry[];
  proposedTaxonomy: string | null;
}

export interface DeadLink {
  id: string;
  url: string;
  title: string | null;
  host: string;
  folderPath: string | null;
  waybackStatus: string | null;
}

export interface DuplicateGroup {
  canonicalUrl: string;
  title: string | null;
  host: string;
  folders: string[];
  count: number;
}

export interface LowValueBookmark {
  id: string;
  url: string;
  title: string | null;
  host: string;
  reason: string;
}

export interface OrphanHost {
  host: string;
  url: string;
  title: string | null;
  dateAdded: string | null;
}

export interface HeatmapEntry {
  category: string;
  domain: string;
  count: number;
}

const LOGIN_PATTERNS = /\b(log\s*in|sign\s*in|auth|sso|account|password|oauth|saml)\b/i;
const DASHBOARD_PATTERNS = /\b(dashboard|my\s*account|settings|preferences|billing|payment|manage)\b/i;
const UNTITLED_PATTERNS = /^(untitled|page|search|$)/i;

function classifyLowValue(title: string | null, url: string, fetchedText: string | null): string | null {
  const t = (title ?? '').trim();
  const ft = (fetchedText ?? '').trim();
  if (LOGIN_PATTERNS.test(t) || LOGIN_PATTERNS.test(url)) return 'login_page';
  if (DASHBOARD_PATTERNS.test(t)) return 'dashboard';
  if (!t || UNTITLED_PATTERNS.test(t)) return 'untitled';
  if (ft.length === 0 && !fetchedText) return 'empty_content';
  return null;
}

export interface SimplifyOptions {
  proposeTaxonomy?: boolean;
  engine?: ResolvedEngine;
}

function collectDuplicateGroups(): DuplicateGroup[] {
  const cachePath = bookmarksCachePath();
  if (!fs.existsSync(cachePath)) return [];

  const groups = new Map<string, { title: string | null; host: string; folders: Set<string>; count: number }>();
  const raw = fs.readFileSync(cachePath, 'utf8');
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as any;
      const key = String(record.canonicalUrl ?? record.canonical_url ?? '');
      if (!key) continue;
      const group = groups.get(key) ?? {
        title: record.title ?? null,
        host: String(record.host ?? ''),
        folders: new Set<string>(),
        count: 0,
      };
      const folderCandidates = [record.folderPath, record.chromeFolderPath, record.firefoxFolderPath]
        .filter((value) => typeof value === 'string' && value.trim().length > 0) as string[];
      for (const folder of folderCandidates) group.folders.add(folder);
      group.count += Math.max(1, folderCandidates.length || (record.source === 'both' ? 2 : 1));
      groups.set(key, group);
    } catch {
      // ignore malformed lines
    }
  }

  return Array.from(groups.entries())
    .filter(([, group]) => group.count > 1 || group.folders.size > 1)
    .map(([canonicalUrl, group]) => ({
      canonicalUrl,
      title: group.title,
      host: group.host,
      folders: Array.from(group.folders).sort(),
      count: group.count,
    }))
    .sort((a, b) => b.count - a.count || a.canonicalUrl.localeCompare(b.canonicalUrl));
}

export async function analyzeWebBookmarks(opts: SimplifyOptions = {}): Promise<SimplifyReport> {
  const db = await openWebBookmarksDb();
  try {
    const deadLinks: DeadLink[] = [];
    const deadStmt = db.prepare(`
      SELECT id, url, title, host, folder_path, wayback_status
        FROM bookmarks
       WHERE fetched_status IN ('fail','timeout')
          OR (fetched_status IS NULL AND wayback_status = 'no_snapshot')
       ORDER BY host
    `);
    while (deadStmt.step()) {
      const row = deadStmt.getAsObject() as any;
      deadLinks.push({
        id: row.id,
        url: row.url,
        title: row.title,
        host: row.host,
        folderPath: row.folder_path,
        waybackStatus: row.wayback_status,
      });
    }
    deadStmt.free();

    const duplicates = collectDuplicateGroups();

    const lowValue: LowValueBookmark[] = [];
    const lvStmt = db.prepare(`
      SELECT id, url, title, host, fetched_text
        FROM bookmarks
       ORDER BY host
    `);
    while (lvStmt.step()) {
      const row = lvStmt.getAsObject() as any;
      const reason = classifyLowValue(row.title, row.url, row.fetched_text);
      if (reason) {
        lowValue.push({ id: row.id, url: row.url, title: row.title, host: row.host, reason });
      }
    }
    lvStmt.free();

    const orphanHosts: OrphanHost[] = [];
    const twoYearsAgo = new Date(Date.now() - 2 * 365 * 86400_000).toISOString();
    const ohStmt = db.prepare(`
      SELECT host, url, title, date_added
        FROM bookmarks
       WHERE host IN (
         SELECT host FROM bookmarks GROUP BY host HAVING COUNT(*) = 1
       )
         AND date_added IS NOT NULL AND date_added < ?
       ORDER BY date_added
    `);
    ohStmt.bind([twoYearsAgo]);
    while (ohStmt.step()) {
      const row = ohStmt.getAsObject() as any;
      orphanHosts.push({ host: row.host, url: row.url, title: row.title, dateAdded: row.date_added });
    }
    ohStmt.free();

    const heatmap: HeatmapEntry[] = [];
    const hmResult = db.exec(`
      SELECT primary_category, primary_domain, COUNT(*) c
        FROM bookmarks
       WHERE primary_category IS NOT NULL AND primary_domain IS NOT NULL
       GROUP BY primary_category, primary_domain
       ORDER BY c DESC
       LIMIT 30
    `);
    if (hmResult.length > 0) {
      for (const value of hmResult[0].values) {
        heatmap.push({ category: value[0] as string, domain: value[1] as string, count: value[2] as number });
      }
    }

    let proposedTaxonomy: string | null = null;
    if (opts.proposeTaxonomy && opts.engine) {
      const catCounts = await getWebCategoryCounts();
      const domCounts = await getWebDomainCounts();
      proposedTaxonomy = await proposeFolderTaxonomy(opts.engine, catCounts, domCounts, heatmap);
    }

    return { deadLinks, duplicates, lowValue, orphanHosts, heatmap, proposedTaxonomy };
  } finally {
    db.close();
  }
}

async function proposeFolderTaxonomy(
  engine: ResolvedEngine,
  catCounts: Record<string, number>,
  domCounts: Record<string, number>,
  heatmap: HeatmapEntry[],
): Promise<string> {
  const catList = Object.entries(catCounts).sort(([, a], [, b]) => b - a).map(([k, v]) => `${k}: ${v}`).join('\n');
  const domList = Object.entries(domCounts).sort(([, a], [, b]) => b - a).map(([k, v]) => `${k}: ${v}`).join('\n');
  const heatmapList = heatmap.slice(0, 20).map((h) => `${h.category}/${h.domain}: ${h.count}`).join('\n');
  const total = Object.values(catCounts).reduce((a, b) => a + b, 0);

  const prompt = `I have ${total} browser bookmarks that have been classified by category (format type) and domain (subject area). Design a clean, practical 3-level folder hierarchy for organizing them.

CATEGORY DISTRIBUTION (format types):
${catList}

DOMAIN DISTRIBUTION (subject areas):
${domList}

TOP CROSS-TABULATIONS (category/domain):
${heatmapList}

Requirements:
- Design a practical folder tree with at most 3 nesting levels
- Top-level folders should be intuitive and mutually exclusive
- Aim for 8-15 top-level folders max
- Small categories (<5 items) should roll into an "Other" or broader parent

Output format: a clean ASCII folder tree followed by a short rationale.`;

  return await invokeEngineAsync(engine, prompt, { timeout: 120_000 });
}

export function formatWebSimplifyReportForTest(report: SimplifyReport): string {
  const lines: string[] = [];
  const hr = '─'.repeat(60);

  lines.push('');
  lines.push('  ft web simplify — bookmark library analysis');
  lines.push(`  ${hr}`);

  lines.push('');
  lines.push(`  DEAD LINKS  (${report.deadLinks.length} total)`);
  if (report.deadLinks.length === 0) {
    lines.push('    None — all bookmarks resolved successfully.');
  } else {
    const byStatus: Record<string, DeadLink[]> = {};
    for (const dead of report.deadLinks) {
      const status = dead.waybackStatus ?? 'not_attempted';
      (byStatus[status] ??= []).push(dead);
    }
    for (const [status, items] of Object.entries(byStatus)) {
      lines.push(`    ${status}: ${items.length}`);
      for (const dead of items.slice(0, 5)) {
        lines.push(`      • ${dead.url.slice(0, 70)}`);
        lines.push(`        ${dead.title ?? '(untitled)'} [${dead.folderPath ?? '—'}]`);
      }
      if (items.length > 5) lines.push(`      ... and ${items.length - 5} more`);
    }
  }

  lines.push('');
  lines.push(`  DUPLICATES  (${report.duplicates.length} groups)`);
  for (const duplicate of report.duplicates.slice(0, 5)) {
    lines.push(`    • ${duplicate.host} ×${duplicate.count}`);
    lines.push(`      ${duplicate.folders.join(' | ') || '—'}`);
  }
  if (report.duplicates.length > 5) lines.push(`    ... and ${report.duplicates.length - 5} more`);

  lines.push('');
  lines.push(`  LOW-VALUE BOOKMARKS  (${report.lowValue.length} total)`);
  const byReason: Record<string, LowValueBookmark[]> = {};
  for (const row of report.lowValue) (byReason[row.reason] ??= []).push(row);
  for (const [reason, items] of Object.entries(byReason)) {
    lines.push(`    ${reason}: ${items.length}`);
    for (const item of items.slice(0, 3)) {
      lines.push(`      • ${item.host} — ${item.title ?? '(untitled)'}`);
    }
    if (items.length > 3) lines.push(`      ... and ${items.length - 3} more`);
  }

  lines.push('');
  lines.push(`  ORPHAN HOSTS  (${report.orphanHosts.length} single-bookmark hosts, >2yr old)`);
  for (const host of report.orphanHosts.slice(0, 10)) {
    const age = host.dateAdded ? host.dateAdded.slice(0, 10) : '?';
    lines.push(`    • ${host.host.padEnd(40)} ${age}  ${host.title?.slice(0, 40) ?? ''}`);
  }
  if (report.orphanHosts.length > 10) lines.push(`    ... and ${report.orphanHosts.length - 10} more`);

  lines.push('');
  lines.push('  CATEGORY × DOMAIN HEATMAP  (top 20)');
  const maxHeat = report.heatmap.length > 0 ? report.heatmap[0].count : 1;
  for (const entry of report.heatmap.slice(0, 20)) {
    const label = `${entry.category}/${entry.domain}`;
    const bar = '█'.repeat(Math.round((entry.count / maxHeat) * 25));
    lines.push(`    ${label.padEnd(30)} ${String(entry.count).padStart(4)}  ${bar}`);
  }

  if (report.proposedTaxonomy) {
    lines.push('');
    lines.push(`  ${hr}`);
    lines.push('  PROPOSED FOLDER STRUCTURE  (LLM-generated)');
    lines.push('');
    for (const line of report.proposedTaxonomy.split('\n')) lines.push(`  ${line}`);
  }

  lines.push('');
  return lines.join('\n');
}

export const analyzeBookmarks = analyzeWebBookmarks;
export const formatReport = formatWebSimplifyReportForTest;
