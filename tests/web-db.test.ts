import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildWebIndex,
  countWebBookmarks,
  getWebBookmarkById,
  getWebCategoryCounts,
  getWebDomainCounts,
  getWebStats,
  listWebBookmarks,
  pruneLowValueWebBookmarks,
  sampleWebByCategory,
  searchWebBookmarks,
  type BookmarkRecord,
} from '../src/web-db.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_WEB_DATA_DIR' | 'FB_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const FIXTURES: BookmarkRecord[] = [
  {
    id: '1',
    url: 'https://example.com/devops-guide',
    canonicalUrl: 'https://example.com/devops-guide',
    host: 'example.com',
    title: 'DevOps Guide',
    source: 'chrome',
    chromeId: 'c1',
    firefoxId: null,
    folderPath: 'Bookmarks Bar|Dev',
    chromeFolderPath: 'Bookmarks Bar|Dev',
    firefoxFolderPath: null,
    dateAdded: '2024-01-01T00:00:00.000Z',
    lastSyncedAt: '2026-04-12T00:00:00.000Z',
    fetchedAt: '2026-04-12T00:01:00.000Z',
    fetchedStatus: 'ok',
    fetchedTitle: 'DevOps Guide',
    fetchedText: 'Kubernetes automation and devops pipelines',
    fetchedBytes: 120,
    categories: 'article',
    primaryCategory: 'article',
    domains: 'devops',
    primaryDomain: 'devops',
    waybackUrl: null,
    waybackStatus: null,
    waybackSnapshotDate: null,
  },
  {
    id: '2',
    url: 'https://news.ycombinator.com/item?id=1',
    canonicalUrl: 'https://news.ycombinator.com/item?id=1',
    host: 'news.ycombinator.com',
    title: 'HN Thread',
    source: 'firefox',
    chromeId: null,
    firefoxId: 2,
    folderPath: 'Bookmarks Menu|Reading',
    chromeFolderPath: null,
    firefoxFolderPath: 'Bookmarks Menu|Reading',
    dateAdded: '2023-06-01T00:00:00.000Z',
    lastSyncedAt: '2026-04-12T00:00:00.000Z',
    fetchedAt: null,
    fetchedStatus: null,
    fetchedTitle: null,
    fetchedText: null,
    fetchedBytes: null,
    categories: 'discussion',
    primaryCategory: 'discussion',
    domains: 'ai',
    primaryDomain: 'ai',
    waybackUrl: null,
    waybackStatus: null,
    waybackSnapshotDate: null,
  },
  {
    id: '3',
    url: 'https://login.example.net/account',
    canonicalUrl: 'https://login.example.net/account',
    host: 'login.example.net',
    title: 'Sign In',
    source: 'both',
    chromeId: 'c3',
    firefoxId: 3,
    folderPath: 'Other Bookmarks',
    chromeFolderPath: 'Other Bookmarks',
    firefoxFolderPath: 'Bookmarks Toolbar',
    dateAdded: '2021-01-01T00:00:00.000Z',
    lastSyncedAt: '2026-04-12T00:00:00.000Z',
    fetchedAt: '2026-04-12T00:01:00.000Z',
    fetchedStatus: 'fail',
    fetchedTitle: null,
    fetchedText: null,
    fetchedBytes: 0,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    waybackUrl: null,
    waybackStatus: 'no_snapshot',
    waybackSnapshotDate: null,
  },
];

async function withIsolatedWebDataDir(fn: () => Promise<void>): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-db-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_WEB_DATA_DIR;
  delete process.env.FB_DATA_DIR;

  try {
    const { ensureWebDataDir, bookmarksCachePath } = await import('../src/web-paths.js');
    ensureWebDataDir();
    fs.writeFileSync(bookmarksCachePath(), FIXTURES.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');
    await fn();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
}

test('buildWebIndex creates searchable database and stats', async () => {
  await withIsolatedWebDataDir(async () => {
    const result = await buildWebIndex();
    assert.equal(result.recordCount, 3);

    const search = await searchWebBookmarks({ query: 'kubernetes' });
    assert.equal(search.length, 1);
    assert.equal(search[0].id, '1');
    assert.match(search[0].snippet, /Kubernetes/i);

    const listed = await listWebBookmarks({ host: 'example.com', limit: 10 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, '1');

    const stats = await getWebStats();
    assert.equal(stats.total, 3);
    assert.equal(stats.bySource.chrome, 1);
    assert.equal(stats.bySource.firefox, 1);
    assert.equal(stats.bySource.both, 1);
    assert.equal(stats.uniqueHosts, 3);
    assert.equal(stats.fetchedOk, 1);
    assert.equal(stats.fetchedFail, 1);
    assert.equal(stats.unfetched, 1);
    assert.equal(stats.classified, 2);
  });
});

test('web db counts, lookup, category/domain summaries, and sample helpers work', async () => {
  await withIsolatedWebDataDir(async () => {
    await buildWebIndex();

    assert.equal(await countWebBookmarks({ source: 'both' }), 1);
    const bookmark = await getWebBookmarkById('2');
    assert.ok(bookmark);
    assert.equal(bookmark.host, 'news.ycombinator.com');

    const categories = await getWebCategoryCounts();
    assert.deepEqual(categories, { article: 1, discussion: 1 });

    const domains = await getWebDomainCounts();
    assert.deepEqual(domains, { devops: 1, ai: 1 });

    const sample = await sampleWebByCategory('article', 5);
    assert.equal(sample.length, 1);
    assert.equal(sample[0].id, '1');
  });
});

test('pruneLowValueWebBookmarks marks unclassified login pages as low-value', async () => {
  await withIsolatedWebDataDir(async () => {
    await buildWebIndex();
    const result = await pruneLowValueWebBookmarks();
    assert.equal(result.total, 1);
    assert.equal(result.loginPages, 1);

    const updated = await getWebBookmarkById('3');
    assert.ok(updated);
    assert.equal(updated.primaryCategory, 'low-value');
    assert.equal(updated.categories, 'login_page');
  });
});
