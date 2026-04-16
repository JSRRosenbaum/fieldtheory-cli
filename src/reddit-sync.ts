import https from 'node:https';
import { writeJson, writeJsonLines } from './fs.js';
import { buildRedditIndex, type RedditSavedRecord } from './reddit-db.js';
import { buildRedditCookieHeader, extractRedditFirefoxCookieHeader } from './reddit-firefox-cookies.js';
import { ensureRedditDataDir, redditSavedItemsCachePath, redditSavedItemsMetaPath } from './reddit-paths.js';

const REDDIT_BASE = 'https://old.reddit.com';
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:137.0) Gecko/20100101 Firefox/137.0';

interface ParsedRedditSavedListing {
  records: RedditSavedRecord[];
  after: string | null;
}

export interface RedditSyncOptions {
  cookie?: string;
  firefoxProfileDir?: string;
  limit?: number;
  onProgress?: (msg: string) => void;
}

export interface RedditSyncResult {
  savedCount: number;
  indexed: number;
  elapsedMs: number;
  note: string;
}

interface RedditSavedItemsMeta {
  lastSyncedAt: string;
  totalSavedItems: number;
  indexed: number;
  authMethod: 'cookie' | 'firefox';
  firefoxProfileDir?: string;
  maxPages: number;
}

interface HttpResponse {
  url: string;
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function toIsoFromUtcSeconds(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000).toISOString();
}

function absoluteRedditUrl(raw: string | null | undefined): string {
  if (!raw) return 'https://www.reddit.com';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('/')) return `https://www.reddit.com${raw}`;
  return `https://www.reddit.com/${raw.replace(/^\/+/, '')}`;
}

function extractHost(url: string | null | undefined): string {
  if (!url) return 'reddit.com';
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return 'reddit.com';
  }
}

export function normalizeRedditCookieOption(cookie: string): string {
  const trimmed = cookie.trim();
  if (!trimmed) throw new Error('Cookie value was empty.');
  if (trimmed.includes('=')) return trimmed;
  return `token_v2=${trimmed}`;
}

export { buildRedditCookieHeader };

export function parseRedditSavedListing(raw: string, syncedAt: string): ParsedRedditSavedListing {
  const parsed = JSON.parse(raw);
  const children = parsed?.data?.children;
  if (!Array.isArray(children)) {
    throw new Error('Saved listing JSON was missing data.children');
  }

  const records: RedditSavedRecord[] = [];
  for (const child of children) {
    const kind = String(child?.kind ?? '');
    const data = child?.data ?? {};
    const itemId = String(data.id ?? '').trim();
    if (!itemId) continue;

    if (kind === 't3') {
      const permalink = absoluteRedditUrl(data.permalink);
      const url = typeof data.url === 'string' && data.url ? data.url : permalink;
      records.push({
        id: `t3_${itemId}`,
        kind: 'post',
        permalink,
        url,
        title: typeof data.title === 'string' ? data.title : null,
        text: typeof data.selftext === 'string' && data.selftext ? data.selftext : null,
        author: typeof data.author === 'string' ? data.author : null,
        subreddit: typeof data.subreddit === 'string' ? data.subreddit : null,
        score: Number.isFinite(data.score) ? Number(data.score) : 0,
        savedAt: toIsoFromUtcSeconds(data.created_utc),
        host: extractHost(url),
        fetchedText: null,
        fetchedStatus: null,
        categories: null,
        primaryCategory: null,
        domains: null,
        primaryDomain: null,
        lastSyncedAt: syncedAt,
      });
      continue;
    }

    if (kind === 't1') {
      const permalink = absoluteRedditUrl(data.permalink);
      const url = absoluteRedditUrl(typeof data.link_permalink === 'string' ? data.link_permalink : data.permalink);
      records.push({
        id: `t1_${itemId}`,
        kind: 'comment',
        permalink,
        url,
        title: typeof data.link_title === 'string' ? data.link_title : null,
        text: typeof data.body === 'string' && data.body ? data.body : null,
        author: typeof data.author === 'string' ? data.author : null,
        subreddit: typeof data.subreddit === 'string' ? data.subreddit : null,
        score: Number.isFinite(data.score) ? Number(data.score) : 0,
        savedAt: toIsoFromUtcSeconds(data.created_utc),
        host: extractHost(url),
        fetchedText: null,
        fetchedStatus: null,
        categories: null,
        primaryCategory: null,
        domains: null,
        primaryDomain: null,
        lastSyncedAt: syncedAt,
      });
    }
  }

  return {
    records,
    after: typeof parsed?.data?.after === 'string' ? parsed.data.after : null,
  };
}

function httpGet(url: string, headers: Record<string, string>, redirectsRemaining = 5): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: 30_000 }, (res) => {
      const statusCode = res.statusCode ?? 0;
      const location = typeof res.headers.location === 'string' ? res.headers.location : null;

      if (location && [301, 302, 303, 307, 308].includes(statusCode) && redirectsRemaining > 0) {
        res.resume();
        const nextUrl = new URL(location, url).toString();
        httpGet(nextUrl, headers, redirectsRemaining - 1).then(resolve, reject);
        return;
      }

      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({
          url,
          statusCode,
          headers: res.headers,
          body,
        });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
  });
}

async function fetchSavedPage(
  cookieHeader: string,
  after: string | null,
  syncedAt: string,
  onProgress?: (msg: string) => void,
): Promise<ParsedRedditSavedListing> {
  const url = new URL('/user/me/saved/.json', REDDIT_BASE);
  url.searchParams.set('limit', '100');
  if (after) url.searchParams.set('after', after);

  const response = await httpGet(url.toString(), {
    'user-agent': DEFAULT_USER_AGENT,
    'accept': 'application/json,text/javascript,*/*;q=0.1',
    'accept-language': 'en-US,en;q=0.5',
    'cookie': cookieHeader,
    'referer': `${REDDIT_BASE}/user/me/saved/`,
  });

  if (response.url !== url.toString()) {
    onProgress?.(`Resolved Reddit saved-items URL to ${response.url}`);
  }

  if (response.statusCode === 302 || response.statusCode === 301) {
    const location = String(response.headers.location ?? '');
    if (location.includes('/login')) {
      throw new Error('Browser session was not accepted by Reddit (redirected to login).');
    }
    throw new Error(`Unexpected redirect while fetching saved items: ${location}`);
  }

  if (response.url.includes('/login')) {
    throw new Error('Browser session was not accepted by Reddit (redirected to login).');
  }

  if (response.statusCode === 403) {
    if (/whoa there, pardner|blocked due to a network policy/i.test(response.body)) {
      throw new Error('Reddit blocked this session request with its anti-automation/network-policy page.');
    }
    throw new Error('Reddit returned 403 while fetching saved items.');
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new Error(`Reddit returned HTTP ${response.statusCode} while fetching saved items.`);
  }

  return parseRedditSavedListing(response.body, syncedAt);
}

export async function syncReddit(opts: RedditSyncOptions = {}): Promise<RedditSyncResult> {
  ensureRedditDataDir();
  const start = Date.now();
  const syncedAt = new Date().toISOString();
  const authMethod: RedditSavedItemsMeta['authMethod'] = opts.cookie ? 'cookie' : 'firefox';

  const cookieHeader = opts.cookie
    ? normalizeRedditCookieOption(opts.cookie)
    : extractRedditFirefoxCookieHeader(opts.firefoxProfileDir);

  if (!cookieHeader) {
    throw new Error(
      'No Reddit browser session cookie was found in Firefox.\n' +
      'Log into reddit.com in Firefox first, or pass --cookie <full-cookie-header>.\n' +
      'If Firefox auto-detect missed your profile, pass --firefox-profile-dir <path>.'
    );
  }

  opts.onProgress?.(
    opts.cookie
      ? 'Using caller-provided Reddit cookie header...'
      : `Using Firefox Reddit session cookies${opts.firefoxProfileDir ? ` from ${opts.firefoxProfileDir}` : ''}...`
  );

  const all = new Map<string, RedditSavedRecord>();
  let after: string | null = null;
  let pageCount = 0;
  const maxPages = opts.limit && opts.limit > 0 ? Math.floor(opts.limit) : 10;

  while (pageCount < maxPages) {
    opts.onProgress?.(`Fetching saved items page ${pageCount + 1}${after ? ` (after ${after})` : ''}...`);
    const page = await fetchSavedPage(cookieHeader, after, syncedAt, opts.onProgress);
    for (const record of page.records) {
      all.set(record.id, { ...record, lastSyncedAt: syncedAt });
    }
    pageCount += 1;
    if (!page.after) break;
    after = page.after;
  }

  await writeJsonLines(redditSavedItemsCachePath(), Array.from(all.values()));
  const indexed = (await buildRedditIndex()).recordCount;
  const meta: RedditSavedItemsMeta = {
    lastSyncedAt: syncedAt,
    totalSavedItems: all.size,
    indexed,
    authMethod,
    maxPages,
    ...(opts.firefoxProfileDir ? { firefoxProfileDir: opts.firefoxProfileDir } : {}),
  };
  await writeJson(redditSavedItemsMetaPath(), meta);

  return {
    savedCount: all.size,
    indexed,
    elapsedMs: Date.now() - start,
    note: all.size > 0
      ? (opts.cookie
          ? `Fetched ${all.size} saved items from the caller-provided Reddit cookie header.`
          : `Fetched ${all.size} saved items from the Firefox Reddit browser session.`)
      : 'No saved items were fetched. Reddit may have blocked the session, redirected to login, or the account has no saved items.',
  };
}
