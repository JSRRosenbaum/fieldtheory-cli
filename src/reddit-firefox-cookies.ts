import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { detectFirefoxProfileDir, ensureFirefoxCookieBackendAvailable, queryFirefoxSqlRows } from './firefox-cookies.js';

const REDDIT_COOKIE_NAMES = ['token_v2', 'reddit_session', 'loid', 'session_tracker', 'csv', 'over18'] as const;
const REDDIT_FIREFOX_COOKIE_SQL = `
  SELECT name, value
  FROM moz_cookies
  WHERE host LIKE '%reddit.com'
    AND name IN (${REDDIT_COOKIE_NAMES.map((name) => `'${name}'`).join(', ')})
  ORDER BY CASE name
    WHEN 'token_v2' THEN 0
    WHEN 'reddit_session' THEN 1
    WHEN 'loid' THEN 2
    WHEN 'session_tracker' THEN 3
    WHEN 'csv' THEN 4
    WHEN 'over18' THEN 5
    ELSE 6
  END;
`;

type RedditCookieName = (typeof REDDIT_COOKIE_NAMES)[number];

function detectRedditFirefoxProfileDir(): string | null {
  try {
    return detectFirefoxProfileDir();
  } catch {
    return null;
  }
}

function readCookieRows(dbPath: string): Array<{ name: string; value: string }> {
  return queryFirefoxSqlRows(
    dbPath,
    REDDIT_FIREFOX_COOKIE_SQL,
    (row) => ({
      name: String(row.name ?? ''),
      value: String(row.value ?? ''),
    }),
  );
}

export function buildRedditCookieHeader(rows: Array<{ name: string; value: string }>): string {
  const byName = new Map<RedditCookieName, string>();
  for (const row of rows) {
    if (!REDDIT_COOKIE_NAMES.includes(row.name as RedditCookieName)) continue;
    byName.set(row.name as RedditCookieName, row.value.trim());
  }

  return REDDIT_COOKIE_NAMES
    .map((name) => ({ name, value: byName.get(name) ?? '' }))
    .filter((row) => row.value)
    .map((row) => `${row.name}=${row.value}`)
    .join('; ');
}

export function extractRedditFirefoxCookieHeader(profileDir?: string): string {
  const dir = profileDir ?? detectRedditFirefoxProfileDir();
  if (!dir) return '';

  const dbPath = join(dir, 'cookies.sqlite');
  if (!existsSync(dbPath)) return '';

  ensureFirefoxCookieBackendAvailable();
  return buildRedditCookieHeader(readCookieRows(dbPath));
}
