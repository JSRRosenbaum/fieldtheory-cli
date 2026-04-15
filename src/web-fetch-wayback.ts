import { execFile } from 'node:child_process';
import https from 'node:https';
import type { Database } from 'sql.js';
import { openWebBookmarksDb } from './web-db.js';
import { saveDb } from './db.js';
import { bookmarksIndexPath } from './web-paths.js';

const LIGHTPANDA_BIN = process.env.FT_WEB_LIGHTPANDA_BIN ?? process.env.FB_LIGHTPANDA_BIN ?? 'lightpanda';
const WAYBACK_API = 'https://archive.org/wayback/available';
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TEXT_BYTES = 2048;
const MAX_RAW_BYTES = 256 * 1024;

function ensureWaybackColumns(db: Database): void {
  const cols = ['wayback_url TEXT', 'wayback_status TEXT', 'wayback_snapshot_date TEXT'];
  for (const col of cols) {
    try { db.run(`ALTER TABLE bookmarks ADD COLUMN ${col}`); } catch {}
  }
}

interface WaybackSnapshot {
  url: string;
  timestamp: string;
  status: string;
}

function queryWaybackAvailability(url: string, maxAgeDays?: number): Promise<WaybackSnapshot | null> {
  return new Promise((resolve, reject) => {
    const reqUrl = `${WAYBACK_API}?${new URLSearchParams({ url })}`;
    const req = https.get(reqUrl, { timeout: 15_000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const snap = json?.archived_snapshots?.closest;
          if (!snap || !snap.available || !snap.url) return resolve(null);
          if (maxAgeDays && snap.timestamp) {
            const snapDate = parseWaybackTimestamp(snap.timestamp);
            if (snapDate) {
              const ageMs = Date.now() - snapDate.getTime();
              if (ageMs > maxAgeDays * 86400_000) return resolve(null);
            }
          }
          resolve({
            url: snap.url,
            timestamp: snap.timestamp,
            status: snap.status ?? '200',
          });
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', (err) => reject(err));
    req.on('timeout', () => { req.destroy(); reject(new Error('wayback API timeout')); });
  });
}

function parseWaybackTimestamp(ts: string): Date | null {
  if (ts.length < 8) return null;
  const y = ts.slice(0, 4);
  const m = ts.slice(4, 6);
  const d = ts.slice(6, 8);
  const h = ts.slice(8, 10) || '00';
  const mi = ts.slice(10, 12) || '00';
  const s = ts.slice(12, 14) || '00';
  const date = new Date(`${y}-${m}-${d}T${h}:${mi}:${s}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fetchOne(url: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      LIGHTPANDA_BIN,
      ['fetch', '--dump', 'markdown', '--strip-mode', 'full', url],
      { encoding: 'utf-8', timeout: timeoutMs, maxBuffer: MAX_RAW_BYTES },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as { killed?: boolean; signal?: string };
          if (e.killed && e.signal === 'SIGTERM') return reject(new Error('timeout'));
          return reject(new Error(stderr?.trim() || (err as Error).message || 'fetch failed'));
        }
        resolve(stdout);
      },
    );
  });
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;

function isNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^\[.+?\]\(.+?\)\s*$/.test(trimmed)) return true;
  if (/^[-*]\s*\[.+?\]\(.+?\)\s*$/.test(trimmed)) return true;
  if (/^[-*•]\s*$/.test(trimmed)) return true;
  if (/^\|[\s\-:|]+\|?$/.test(trimmed)) return true;
  if (/wayback\s*machine/i.test(trimmed) && trimmed.length < 80) return true;
  if (/web\.archive\.org/i.test(trimmed) && trimmed.length < 100) return true;
  if (trimmed.length < 25 && !/[.!?]$/.test(trimmed)) return true;
  return false;
}

function extractContent(markdown: string): { title: string | null; text: string; bytes: number } {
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
    const headingMatch = lines[i].match(HEADING_RE);
    if (headingMatch) {
      const heading = headingMatch[2].trim();
      if (heading.length > 3) {
        kept.push(heading);
        bytes += heading.length + 1;
      }
      continue;
    }
    if (isNoiseLine(lines[i])) continue;
    const cleaned = lines[i]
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

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

export interface FetchWebWaybackOptions {
  limit?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxAgeDays?: number;
  onProgress?: (done: number, total: number, url: string, status: string) => void;
}

export interface FetchWebWaybackResult {
  total: number;
  recovered: number;
  noSnapshot: number;
  failed: number;
  elapsedMs: number;
}

interface RowToRecover { id: string; url: string; }

export async function fetchWebWayback(opts: FetchWebWaybackOptions = {}): Promise<FetchWebWaybackResult> {
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const limitN = opts.limit && opts.limit > 0 ? opts.limit : undefined;
  const limitClause = limitN ? ` LIMIT ${Math.floor(limitN)}` : '';

  const db = await openWebBookmarksDb();
  ensureWaybackColumns(db);

  try {
    const stmt = db.prepare(`
      SELECT id, url FROM bookmarks
       WHERE fetched_status IN ('fail','timeout')
         AND (wayback_status IS NULL)
       ORDER BY date_added DESC${limitClause}
    `);
    const rows: RowToRecover[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      rows.push({ id: row.id, url: row.url });
    }
    stmt.free();

    if (rows.length === 0) {
      return { total: 0, recovered: 0, noSnapshot: 0, failed: 0, elapsedMs: 0 };
    }

    let recovered = 0;
    let noSnapshot = 0;
    let failed = 0;
    let done = 0;
    const start = Date.now();

    const UPDATE_SQL = `
      UPDATE bookmarks SET
        wayback_url = ?, wayback_status = ?, wayback_snapshot_date = ?,
        fetched_status = COALESCE(?, fetched_status),
        fetched_title  = COALESCE(?, fetched_title),
        fetched_text   = COALESCE(?, fetched_text),
        fetched_bytes  = COALESCE(?, fetched_bytes),
        fetched_at     = COALESCE(?, fetched_at)
      WHERE id = ?
    `;

    let saveCounter = 0;
    const SAVE_EVERY = 10;

    await runWithConcurrency(rows, concurrency, async (row) => {
      let status = 'fail';
      try {
        const snap = await queryWaybackAvailability(row.url, opts.maxAgeDays);
        if (!snap) {
          db.run(UPDATE_SQL, [null, 'no_snapshot', null, null, null, null, null, null, row.id]);
          noSnapshot++;
          status = 'no_snapshot';
        } else {
          const raw = await fetchOne(snap.url, timeoutMs);
          const extracted = extractContent(raw);
          const snapDate = parseWaybackTimestamp(snap.timestamp)?.toISOString() ?? snap.timestamp;
          db.run(UPDATE_SQL, [
            snap.url,
            'ok',
            snapDate,
            'wayback',
            extracted.title,
            extracted.text || null,
            extracted.bytes,
            new Date().toISOString(),
            row.id,
          ]);
          recovered++;
          status = 'recovered';
        }
      } catch (err) {
        db.run(UPDATE_SQL, [null, 'fail', null, null, null, null, null, null, row.id]);
        failed++;
        status = (err as Error).message.slice(0, 40);
      }
      done++;
      opts.onProgress?.(done, rows.length, row.url, status);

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
    return { total: rows.length, recovered, noSnapshot, failed, elapsedMs: Date.now() - start };
  } finally {
    db.close();
  }
}

export function parseWaybackTimestampForTest(ts: string): Date | null {
  return parseWaybackTimestamp(ts);
}

export const fetchWayback = fetchWebWayback;
