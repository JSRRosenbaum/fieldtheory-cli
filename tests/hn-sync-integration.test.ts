import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_HN_DATA_DIR' | 'FHN_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function withIsolatedHnDataDir(fn: () => Promise<void>): Promise<void> {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-sync-'));

  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  try {
    await fn();
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function hnHtml(ids: number[]): string {
  return ids.map((id) => `<tr class="athing submission" id="${id}"></tr>`).join('');
}

test('syncHn merges favorites and upvoted, preserves prior enrichment, writes cache, and rebuilds the index', async () => {
  await withIsolatedHnDataDir(async () => {
    const { syncHn } = await import('../src/hn-sync.js');
    const { writeJsonLines, readJsonLines } = await import('../src/fs.js');
    const { openDb } = await import('../src/db.js');
    const { ensureHnDataDir, storiesCachePath, storiesIndexPath } = await import('../src/hn-paths.js');

    ensureHnDataDir();
    await writeJsonLines(storiesCachePath(), [{
      id: '101',
      hnUrl: 'https://news.ycombinator.com/item?id=101',
      url: 'https://old.example.com/story-101',
      title: 'Old title',
      author: 'old-author',
      score: 1,
      comments: 1,
      time: '2024-01-01T00:00:00.000Z',
      source: 'favorites',
      host: 'old.example.com',
      fetchedText: 'saved excerpt',
      fetchedStatus: 'fetched',
      categories: 'ai,ml',
      primaryCategory: 'research',
      domains: 'example.com',
      primaryDomain: 'example.com',
      lastSyncedAt: '2024-01-01T00:00:00.000Z',
    }]);

    const progress: string[] = [];
    const pageCalls: Array<{ url: string; cookie?: string }> = [];
    const firebaseCalls: number[] = [];
    const firebaseItems: Record<number, any> = {
      101: {
        id: 101,
        type: 'story',
        url: 'https://example.com/story-101',
        title: 'Merged story',
        by: 'alice',
        score: 11,
        descendants: 4,
        time: 1712000000,
      },
      202: {
        id: 202,
        type: 'story',
        url: 'https://example.com/story-202',
        title: 'Favorites only',
        by: 'bob',
        score: 22,
        descendants: 5,
        time: 1712001000,
      },
      303: {
        id: 303,
        type: 'story',
        url: 'https://example.org/story-303',
        title: 'Upvoted only',
        by: 'carol',
        score: 33,
        descendants: 6,
        time: 1712002000,
      },
    };

    const result = await syncHn(
      {
        username: 'pg',
        onProgress: (message) => progress.push(message),
      },
      {
        fetchPage: async (url, cookie) => {
          pageCalls.push({ url, cookie });
          if (url === 'https://news.ycombinator.com/favorites?id=pg') {
            return hnHtml([101, 202]);
          }
          if (url === 'https://news.ycombinator.com/upvoted?id=pg') {
            assert.equal(cookie, 'cookie-123');
            return hnHtml([101, 303]);
          }
          return '';
        },
        getHnCookie: async () => 'cookie-123',
        fetchFirebaseItem: async (id) => {
          firebaseCalls.push(id);
          return firebaseItems[id] ?? null;
        },
      },
    );

    assert.equal(result.favoritesCount, 2);
    assert.equal(result.upvotedCount, 2);
    assert.equal(result.totalStories, 3);
    assert.equal(result.enriched, 3);
    assert.equal(result.failed, 0);

    assert.deepEqual(pageCalls, [
      { url: 'https://news.ycombinator.com/favorites?id=pg', cookie: undefined },
      { url: 'https://news.ycombinator.com/upvoted?id=pg', cookie: 'cookie-123' },
    ]);
    assert.deepEqual([...firebaseCalls].sort((a, b) => a - b), [101, 202, 303]);

    const records = await readJsonLines<any>(storiesCachePath());
    assert.equal(records.length, 3);

    const byId = new Map(records.map((record) => [record.id, record]));
    assert.equal(byId.get('101')?.source, 'both');
    assert.equal(byId.get('101')?.title, 'Merged story');
    assert.equal(byId.get('101')?.host, 'example.com');
    assert.equal(byId.get('101')?.fetchedText, 'saved excerpt');
    assert.equal(byId.get('101')?.fetchedStatus, 'fetched');
    assert.equal(byId.get('101')?.categories, 'ai,ml');
    assert.equal(byId.get('101')?.primaryCategory, 'research');
    assert.equal(byId.get('101')?.domains, 'example.com');
    assert.equal(byId.get('101')?.primaryDomain, 'example.com');
    assert.equal(byId.get('202')?.source, 'favorites');
    assert.equal(byId.get('303')?.source, 'upvoted');

    const db = await openDb(storiesIndexPath());
    try {
      const rows = db.exec(`
        SELECT id, source, fetched_text, fetched_status, categories, domains
        FROM stories
        ORDER BY CAST(id AS INTEGER)
      `);
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].values, [
        ['101', 'both', 'saved excerpt', 'fetched', 'ai,ml', 'example.com'],
        ['202', 'favorites', null, null, null, null],
        ['303', 'upvoted', null, null, null, null],
      ]);
    } finally {
      db.close();
    }

    assert.match(progress.join('\n'), /Scraping favorites \(public\)\.\.\./);
    assert.match(progress.join('\n'), /Scraping upvoted \(Firefox cookie\)\.\.\./);
  });
});

test('syncHn infers username from Firefox HN cookie when username is omitted', async () => {
  await withIsolatedHnDataDir(async () => {
    const { syncHn } = await import('../src/hn-sync.js');
    const pageCalls: Array<{ url: string; cookie?: string }> = [];

    const result = await syncHn(
      {
        onProgress: () => {},
      } as any,
      {
        fetchPage: async (url, cookie) => {
          pageCalls.push({ url, cookie });
          if (url === 'https://news.ycombinator.com/favorites?id=pg') {
            return hnHtml([101]);
          }
          if (url === 'https://news.ycombinator.com/upvoted?id=pg') {
            assert.equal(cookie, 'pg&cookie-123');
            return hnHtml([101, 202]);
          }
          throw new Error(`unexpected page fetch: ${url}`);
        },
        getHnCookie: async () => 'pg&cookie-123',
        fetchFirebaseItem: async (id) => ({
          id,
          type: 'story',
          url: `https://example.com/story-${id}`,
          title: `Story ${id}`,
          by: 'author',
          score: 1,
          descendants: 0,
          time: 1712003000,
        }),
      },
    );

    assert.equal(result.favoritesCount, 1);
    assert.equal(result.upvotedCount, 2);
    assert.equal(result.totalStories, 2);
    assert.deepEqual(pageCalls, [
      { url: 'https://news.ycombinator.com/favorites?id=pg', cookie: undefined },
      { url: 'https://news.ycombinator.com/upvoted?id=pg', cookie: 'pg&cookie-123' },
    ]);
  });
});

test('syncHn emits a useful note and skips upvoted when no HN cookie is available', async () => {
  await withIsolatedHnDataDir(async () => {
    const { syncHn } = await import('../src/hn-sync.js');
    const progress: string[] = [];
    const pageCalls: string[] = [];

    const result = await syncHn(
      {
        username: 'pg',
        onProgress: (message) => progress.push(message),
      },
      {
        fetchPage: async (url) => {
          pageCalls.push(url);
          if (url === 'https://news.ycombinator.com/favorites?id=pg') {
            return hnHtml([404]);
          }
          throw new Error(`unexpected page fetch: ${url}`);
        },
        getHnCookie: async () => null,
        fetchFirebaseItem: async (id) => ({
          id,
          type: 'story',
          url: `https://example.com/story-${id}`,
          title: `Story ${id}`,
          by: 'author',
          score: 1,
          descendants: 0,
          time: 1712003000,
        }),
      },
    );

    assert.equal(result.favoritesCount, 1);
    assert.equal(result.upvotedCount, 0);
    assert.equal(result.totalStories, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(pageCalls, ['https://news.ycombinator.com/favorites?id=pg']);
    assert.match(
      progress.join('\n'),
      /No HN cookie found in Firefox — skipping upvoted \(favorites are public; use --cookie or --firefox-profile-dir\)/,
    );
  });
});

test('syncHn notes when upvoted auth comes from --cookie or a specific Firefox profile', async () => {
  await withIsolatedHnDataDir(async () => {
    const { syncHn } = await import('../src/hn-sync.js');

    const providedCookieProgress: string[] = [];
    await syncHn(
      {
        username: 'pg',
        cookie: 'cookie-123',
        skipFavorites: true,
        onProgress: (message) => providedCookieProgress.push(message),
      },
      {
        fetchPage: async (url, cookie) => {
          assert.equal(url, 'https://news.ycombinator.com/upvoted?id=pg');
          assert.equal(cookie, 'cookie-123');
          return hnHtml([505]);
        },
        getHnCookie: async () => {
          throw new Error('should not read Firefox when --cookie is provided');
        },
        fetchFirebaseItem: async (id) => ({
          id,
          type: 'story',
          url: `https://example.com/story-${id}`,
          title: `Story ${id}`,
          by: 'author',
          score: 1,
          descendants: 0,
          time: 1712003000,
        }),
      },
    );
    assert.match(providedCookieProgress.join('\n'), /Scraping upvoted \(provided cookie\)\.\.\./);

    const firefoxProfileProgress: string[] = [];
    await syncHn(
      {
        username: 'pg',
        firefoxProfileDir: '/tmp/firefox-profile',
        skipFavorites: true,
        onProgress: (message) => firefoxProfileProgress.push(message),
      },
      {
        fetchPage: async (url, cookie) => {
          assert.equal(url, 'https://news.ycombinator.com/upvoted?id=pg');
          assert.equal(cookie, 'cookie-456');
          return hnHtml([606]);
        },
        getHnCookie: async (profileDir) => {
          assert.equal(profileDir, '/tmp/firefox-profile');
          return 'cookie-456';
        },
        fetchFirebaseItem: async (id) => ({
          id,
          type: 'story',
          url: `https://example.com/story-${id}`,
          title: `Story ${id}`,
          by: 'author',
          score: 1,
          descendants: 0,
          time: 1712003000,
        }),
      },
    );
    assert.match(firefoxProfileProgress.join('\n'), /Scraping upvoted \(Firefox cookie \(\/tmp\/firefox-profile\)\)\.\.\./);
  });
});
