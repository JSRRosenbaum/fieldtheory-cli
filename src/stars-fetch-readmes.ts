import { execFile } from 'node:child_process';
import { saveDb } from './db.js';
import { openStarsDb } from './stars-db.js';
import { starsIndexPath } from './stars-paths.js';

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_FLUSH_EVERY = 20;

interface RowToFetch {
  id: string;
}

interface PendingWrite {
  id: string;
  readmeText: string | null;
  readmeStatus: string;
  languagesJson: string | null;
}

export interface FetchReadmesOptions {
  limit?: number;
  concurrency?: number;
  force?: boolean;
  fetchLanguages?: boolean;
  onProgress?: (done: number, total: number, id: string, status: string) => void;
  ghApiRaw?: (endpoint: string, timeoutMs: number) => Promise<string>;
  ghApiJson?: (endpoint: string, timeoutMs: number) => Promise<string>;
  flushEvery?: number;
  onWriteBatch?: (batch: PendingWrite[]) => Promise<void> | void;
}

export interface FetchReadmesResult {
  total: number;
  ok: number;
  noReadme: number;
  fail: number;
  elapsedMs: number;
}

function ghApiRaw(endpoint: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      [
        'api',
        endpoint,
        '-H', 'Accept: application/vnd.github.raw+json',
      ],
      {
        encoding: 'utf-8',
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (stderr?.includes('404') || stderr?.includes('Not Found')) {
            resolve('');
            return;
          }
          reject(new Error(stderr?.trim() || error.message));
          return;
        }

        resolve(stdout);
      }
    );
  });
}

function ghApiJson(endpoint: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      ['api', endpoint],
      {
        encoding: 'utf-8',
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message));
          return;
        }

        resolve(stdout);
      }
    );
  });
}

function cleanStarsReadme(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*\]\(https:\/\/img\.shields\.io[^)]*\)/gi, '')
    .replace(/!\[[^\]]*\]\(https:\/\/github\.com\/[^)]*badge[^)]*\)/gi, '')
    .replace(/!\[[^\]]*\]\(https:\/\/badge[^)]*\)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });

  await Promise.all(runners);
}

export function cleanStarsReadmeForTest(raw: string): string {
  return cleanStarsReadme(raw);
}

export async function fetchStarsReadmes(opts: FetchReadmesOptions = {}): Promise<FetchReadmesResult> {
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const flushEvery = Math.max(1, opts.flushEvery ?? DEFAULT_FLUSH_EVERY);
  const limitN = opts.limit && opts.limit > 0 ? Math.floor(opts.limit) : undefined;
  const limitClause = limitN ? ` LIMIT ${limitN}` : '';
  const fetchLanguages = opts.fetchLanguages ?? true;
  const fetchRaw = opts.ghApiRaw ?? ghApiRaw;
  const fetchJson = opts.ghApiJson ?? ghApiJson;

  const db = await openStarsDb();
  try {
    const where = opts.force ? '1=1' : 'readme_status IS NULL';
    const stmt = db.prepare(`
      SELECT id FROM stars
      WHERE unstarred_at IS NULL AND ${where}
      ORDER BY starred_at DESC${limitClause}
    `);

    const rows: RowToFetch[] = [];
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject() as { id?: unknown };
        rows.push({ id: String(row.id ?? '') });
      }
    } finally {
      stmt.free();
    }

    if (rows.length === 0) {
      return { total: 0, ok: 0, noReadme: 0, fail: 0, elapsedMs: 0 };
    }

    let ok = 0;
    let noReadme = 0;
    let fail = 0;
    let done = 0;
    const startedAt = Date.now();
    const pending: PendingWrite[] = [];
    let writeQueue = Promise.resolve();

    const requestFlush = async (): Promise<void> => {
      writeQueue = writeQueue.then(async () => {
        const batch = pending.splice(0, pending.length);
        if (batch.length === 0) return;

        for (const row of batch) {
          db.run(
            'UPDATE stars SET readme_text = ?, readme_status = ?, languages_json = COALESCE(?, languages_json) WHERE id = ?',
            [row.readmeText, row.readmeStatus, row.languagesJson, row.id]
          );
        }

        await opts.onWriteBatch?.(batch);
        saveDb(db, starsIndexPath());
      });

      await writeQueue;
    };

    await runWithConcurrency(rows, concurrency, async (row) => {
      const result: PendingWrite = {
        id: row.id,
        readmeText: null,
        readmeStatus: 'fail',
        languagesJson: null,
      };

      try {
        const raw = await fetchRaw(`repos/${row.id}/readme`, 30_000);
        if (!raw) {
          result.readmeStatus = 'no_readme';
          noReadme += 1;
        } else {
          result.readmeText = cleanStarsReadme(raw);
          result.readmeStatus = 'ok';
          ok += 1;
        }

        if (fetchLanguages) {
          try {
            result.languagesJson = (await fetchJson(`repos/${row.id}/languages`, 15_000)).trim();
          } catch {
            // Non-fatal enrichment failure.
          }
        }
      } catch {
        fail += 1;
      }

      pending.push(result);
      done += 1;
      opts.onProgress?.(done, rows.length, row.id, result.readmeStatus);

      if (pending.length >= flushEvery) {
        await requestFlush();
      }
    });

    await requestFlush();

    db.run('DELETE FROM stars_fts');
    db.run(`
      INSERT INTO stars_fts(rowid, id, description, topics, readme_text)
      SELECT rowid, id, COALESCE(description, ''), COALESCE(topics, ''), COALESCE(readme_text, '')
      FROM stars
    `);
    saveDb(db, starsIndexPath());

    return {
      total: rows.length,
      ok,
      noReadme,
      fail,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    db.close();
  }
}
