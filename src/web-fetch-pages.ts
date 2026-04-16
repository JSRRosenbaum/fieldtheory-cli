import { execFile } from 'node:child_process';
import { openWebBookmarksDb } from './web-db.js';
import { saveDb } from './db.js';
import { bookmarksIndexPath } from './web-paths.js';

const LIGHTPANDA_BIN = process.env.FT_WEB_LIGHTPANDA_BIN ?? process.env.FB_LIGHTPANDA_BIN ?? 'lightpanda';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CONCURRENCY = 4;
const MAX_TEXT_BYTES = 2048;
const MAX_RAW_BYTES = 256 * 1024;

function fetchOne(url: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      LIGHTPANDA_BIN,
      ['fetch', '--dump', 'markdown', '--strip-mode', 'full', url],
      { encoding: 'utf-8', timeout: timeoutMs, maxBuffer: MAX_RAW_BYTES },
      (err, stdout, stderr) => {
        if (killTimer) clearTimeout(killTimer);
        if (err) {
          const e = err as { killed?: boolean };
          if (e.killed) return reject(new Error('timeout'));
          return reject(new Error(stderr?.trim() || (err as Error).message || 'fetch failed'));
        }
        resolve(stdout);
      },
    );

    let killTimer: ReturnType<typeof setTimeout> | null = null;
    child.on('error', () => {});
    const origKill = child.kill.bind(child);
    child.kill = ((signal?: NodeJS.Signals) => {
      const sent = origKill(signal);
      if (sent && signal !== 'SIGKILL') {
        killTimer = setTimeout(() => {
          try { origKill('SIGKILL'); } catch {}
        }, 5000);
      }
      return sent;
    }) as typeof child.kill;
  });
}

interface ExtractedContent {
  title: string | null;
  text: string;
  bytes: number;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;

function isNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^\[.+?\]\(.+?\)\s*$/.test(trimmed)) return true;
  if (/^[-*]\s*\[.+?\]\(.+?\)\s*$/.test(trimmed)) return true;
  if (/^[-*•]\s*$/.test(trimmed)) return true;
  if (/^\|[\s\-:|]+\|?$/.test(trimmed)) return true;
  if (trimmed.length < 25 && !/[.!?]$/.test(trimmed)) return true;
  return false;
}

function extractContent(markdown: string): ExtractedContent {
  const lines = markdown.split('\n');
  let startIdx = 0;
  let title: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(HEADING_RE);
    if (match && match[2].trim().length > 3) {
      title = match[2].trim();
      startIdx = i + 1;
      break;
    }
  }

  const kept: string[] = [];
  let bytes = 0;
  for (let i = startIdx; i < lines.length && bytes < MAX_TEXT_BYTES; i++) {
    const line = lines[i];
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const heading = headingMatch[2].trim();
      if (heading.length > 3) {
        kept.push(heading);
        bytes += heading.length + 1;
      }
      continue;
    }
    if (isNoiseLine(line)) continue;

    const cleaned = line
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    kept.push(cleaned);
    bytes += cleaned.length + 1;
  }

  let text = kept.join('\n');
  if (text.length > MAX_TEXT_BYTES) text = text.slice(0, MAX_TEXT_BYTES);
  return { title, text, bytes: text.length };
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  onSettled?: (item: T, index: number, result: R | Error) => void,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        const result = await worker(items[i], i);
        onSettled?.(items[i], i, result);
      } catch (err) {
        onSettled?.(items[i], i, err as Error);
      }
    }
  });
  await Promise.all(runners);
}

export interface FetchWebPagesOptions {
  limit?: number;
  concurrency?: number;
  timeoutMs?: number;
  force?: boolean;
  hostFilter?: string;
  onProgress?: (done: number, total: number, lastUrl: string, status: string) => void;
}

export interface FetchWebPagesResult {
  total: number;
  ok: number;
  fail: number;
  timeout: number;
  elapsedMs: number;
}

interface RowToFetch { id: string; url: string; }

export async function fetchWebPages(opts: FetchWebPagesOptions = {}): Promise<FetchWebPagesResult> {
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const limit = opts.limit && opts.limit > 0 ? opts.limit : undefined;

  const db = await openWebBookmarksDb();
  try {
    const where = opts.force
      ? "primary_category != 'low-value' OR primary_category IS NULL"
      : "fetched_status IS NULL AND (primary_category IS NULL OR primary_category != 'low-value')";
    const hostClause = opts.hostFilter ? ' AND host = ?' : '';
    const limitClause = limit ? ` LIMIT ${Math.floor(limit)}` : '';
    const sql = `SELECT id, url FROM bookmarks WHERE ${where}${hostClause} ORDER BY date_added DESC${limitClause}`;
    const stmt = db.prepare(sql);
    if (opts.hostFilter) stmt.bind([opts.hostFilter]);
    const rows: RowToFetch[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      rows.push({ id: row.id, url: row.url });
    }
    stmt.free();

    if (rows.length === 0) {
      return { total: 0, ok: 0, fail: 0, timeout: 0, elapsedMs: 0 };
    }

    let okCount = 0;
    let failCount = 0;
    let timeoutCount = 0;
    let done = 0;
    const start = Date.now();
    const UPDATE_SQL = `
      UPDATE bookmarks
         SET fetched_at = ?, fetched_status = ?, fetched_title = ?,
             fetched_text = ?, fetched_bytes = ?
       WHERE id = ?
    `;

    let saveCounter = 0;
    const SAVE_EVERY = 25;

    await runWithConcurrency(rows, concurrency, async (row) => {
      try {
        const raw = await fetchOne(row.url, timeoutMs);
        const extracted = extractContent(raw);
        db.run(UPDATE_SQL, [
          new Date().toISOString(),
          'ok',
          extracted.title,
          extracted.text,
          extracted.bytes,
          row.id,
        ]);
        return 'ok' as const;
      } catch (err) {
        const msg = (err as Error).message;
        const status = msg === 'timeout' ? 'timeout' : 'fail';
        db.run(UPDATE_SQL, [new Date().toISOString(), status, null, null, 0, row.id]);
        throw err;
      }
    }, (row, _i, result) => {
      done++;
      if (result instanceof Error) {
        if (result.message === 'timeout') timeoutCount++;
        else failCount++;
      } else {
        okCount++;
      }
      opts.onProgress?.(done, rows.length, row.url, result instanceof Error ? result.message : 'ok');
      saveCounter++;
      if (saveCounter >= SAVE_EVERY) {
        saveCounter = 0;
        saveDb(db, bookmarksIndexPath());
      }
    });

    db.run('DELETE FROM bookmarks_fts');
    db.run(`
      INSERT INTO bookmarks_fts(rowid, title, fetched_title, fetched_text, host)
      SELECT rowid, COALESCE(title,''), COALESCE(fetched_title,''), COALESCE(fetched_text,''), host
        FROM bookmarks
    `);

    saveDb(db, bookmarksIndexPath());
    return {
      total: rows.length,
      ok: okCount,
      fail: failCount,
      timeout: timeoutCount,
      elapsedMs: Date.now() - start,
    };
  } finally {
    db.close();
  }
}

export function extractWebContentForTest(markdown: string): { title: string | null; text: string; bytes: number } {
  return extractContent(markdown);
}

export const fetchPages = fetchWebPages;
