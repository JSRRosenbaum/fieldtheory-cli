import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { detectFirefoxProfileDir, ensureFirefoxCookieBackendAvailable } from './firefox-cookies.js';

const require = createRequire(import.meta.url);
const HN_FIREFOX_COOKIE_SQL = `
  SELECT value
  FROM moz_cookies
  WHERE name = 'user'
    AND host IN ('.news.ycombinator.com', 'news.ycombinator.com')
  ORDER BY CASE host
    WHEN '.news.ycombinator.com' THEN 0
    WHEN 'news.ycombinator.com' THEN 1
    ELSE 2
  END
  LIMIT 1;
`;

interface SqliteRow {
  [key: string]: unknown;
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { all(...params: unknown[]): SqliteRow[] };
    close(): void;
  };
}

let nodeSqliteModule: NodeSqliteModule | null | undefined;

interface ExtractHnFirefoxUserCookieOptions {
  detectProfileDir?: () => string | null;
  ensureBackendAvailable?: () => void;
}

function loadNodeSqlite(): NodeSqliteModule | null {
  if (nodeSqliteModule !== undefined) return nodeSqliteModule;
  try {
    nodeSqliteModule = require('node:sqlite') as NodeSqliteModule;
  } catch {
    nodeSqliteModule = null;
  }
  return nodeSqliteModule;
}

function detectHnFirefoxProfileDir(): string | null {
  try {
    return detectFirefoxProfileDir();
  } catch {
    return null;
  }
}

function createFirefoxSnapshot(dbPath: string): { snapshotPath: string; cleanup: () => void } {
  const snapshotDir = mkdtempSync(join(tmpdir(), 'ft-hn-ff-cookies-'));
  const snapshotPath = join(snapshotDir, basename(dbPath));

  try {
    copyFileSync(dbPath, snapshotPath);

    const walPath = dbPath + '-wal';
    const shmPath = dbPath + '-shm';
    if (existsSync(walPath)) copyFileSync(walPath, snapshotPath + '-wal');
    if (existsSync(shmPath)) copyFileSync(shmPath, snapshotPath + '-shm');

    return {
      snapshotPath,
      cleanup: () => rmSync(snapshotDir, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(snapshotDir, { recursive: true, force: true });
    throw error;
  }
}

function readCookieWithNodeSqlite(snapshotPath: string): string | null | undefined {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return undefined;

  const db = new sqlite.DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const rows = db.prepare(HN_FIREFOX_COOKIE_SQL).all();
    const value = rows[0]?.value;
    if (value === undefined || value === null) return null;
    return typeof value === 'string' ? value : String(value);
  } finally {
    db.close();
  }
}

function readCookieWithSqlite3(snapshotPath: string): string | null {
  const output = execFileSync('sqlite3', ['-json', snapshotPath, HN_FIREFOX_COOKIE_SQL], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10000,
  }).trim();

  if (!output || output === '[]') return null;

  const rows = JSON.parse(output) as Array<{ value?: unknown }>;
  const value = rows[0]?.value;
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : String(value);
}

function buildReadError(dbPath: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(
    `Could not read Firefox cookies database.\n` +
    `Path: ${dbPath}\n` +
    `Error: ${message}\n` +
    'If Firefox is open, try closing it and retrying.'
  );
}

export function extractHnFirefoxUserCookie(
  profileDir?: string,
  options: ExtractHnFirefoxUserCookieOptions = {},
): string | null {
  const detectProfileDir = options.detectProfileDir ?? detectHnFirefoxProfileDir;
  const ensureBackendAvailable = options.ensureBackendAvailable ?? ensureFirefoxCookieBackendAvailable;
  const dir = profileDir ?? detectProfileDir();
  if (!dir) return null;

  const dbPath = join(dir, 'cookies.sqlite');
  if (!existsSync(dbPath)) return null;

  ensureBackendAvailable();

  const { snapshotPath, cleanup } = createFirefoxSnapshot(dbPath);
  try {
    const nativeValue = readCookieWithNodeSqlite(snapshotPath);
    if (nativeValue !== undefined) return nativeValue;
    return readCookieWithSqlite3(snapshotPath);
  } catch (error) {
    throw buildReadError(dbPath, error);
  } finally {
    cleanup();
  }
}
