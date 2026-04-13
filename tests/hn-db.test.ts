import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('buildHnIndex indexes seeded HN cache and search works', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-db-'));
  const old = process.env.FT_HN_DATA_DIR;
  process.env.FT_HN_DATA_DIR = tmpDir;

  try {
    const { ensureHnDataDir, storiesCachePath } = await import('../src/hn-paths.js');
    const { buildHnIndex, searchHnStories, getHnStats } = await import('../src/hn-db.js');
    ensureHnDataDir();
    fs.writeFileSync(storiesCachePath(), [JSON.stringify({
      id: '1',
      hnUrl: 'https://news.ycombinator.com/item?id=1',
      url: 'https://example.com/post',
      title: 'Example Story',
      author: 'alice',
      score: 42,
      comments: 10,
      time: '2026-04-12T00:00:00.000Z',
      source: 'favorites',
      host: 'example.com',
      fetchedText: null,
      fetchedStatus: null,
      categories: null,
      primaryCategory: null,
      domains: null,
      primaryDomain: null,
      lastSyncedAt: '2026-04-12T00:10:00.000Z'
    }), ''].join('\n'));
    const result = await buildHnIndex();
    assert.equal(result.recordCount, 1);
    assert.equal((await searchHnStories('example', 10)).length, 1);
    assert.equal((await getHnStats()).total, 1);
  } finally {
    process.env.FT_HN_DATA_DIR = old;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
