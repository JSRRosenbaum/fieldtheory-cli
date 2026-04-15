import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, saveDb } from '../src/db.js';

const BASE_RECORDS = [
  {
    id: 't3_abc123',
    kind: 'post',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    url: 'https://example.com/post',
    title: 'Example Post',
    text: 'hello world about distributed systems',
    author: 'alice',
    subreddit: 'programming',
    score: 42,
    savedAt: '2026-04-12T05:00:00.000Z',
    host: 'example.com',
    fetchedText: 'Preserved article body about distributed tracing and observability.',
    fetchedStatus: 'ok',
    categories: 'tool',
    primaryCategory: 'tool',
    domains: 'systems',
    primaryDomain: 'systems',
    lastSyncedAt: '2026-04-12T05:10:00.000Z',
  },
  {
    id: 't1_def456',
    kind: 'comment',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/def456/',
    url: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    title: 'Example Post',
    text: 'comment body',
    author: 'bob',
    subreddit: 'programming',
    score: 7,
    savedAt: '2026-04-12T05:01:00.000Z',
    host: 'reddit.com',
    fetchedText: null,
    fetchedStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: '2026-04-12T05:10:00.000Z',
  },
];

function restoreEnv(name: string, value: string | undefined): void {
  if (value !== undefined) process.env[name] = value;
  else delete process.env[name];
}

async function withRedditDataDir(fn: () => Promise<void>, rows = BASE_RECORDS): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-db-'));
  const old = process.env.FT_REDDIT_DATA_DIR;
  process.env.FT_REDDIT_DATA_DIR = tmpDir;

  try {
    const { ensureRedditDataDir, redditSavedItemsCachePath } = await import('../src/reddit-paths.js');
    ensureRedditDataDir();
    fs.writeFileSync(redditSavedItemsCachePath(), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    await fn();
  } finally {
    restoreEnv('FT_REDDIT_DATA_DIR', old);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function seedLegacyDb(): Promise<void> {
  const { redditSavedItemsIndexPath } = await import('../src/reddit-paths.js');
  const db = await openDb(redditSavedItemsIndexPath());
  try {
    db.run(`
      CREATE TABLE saved_items (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        permalink TEXT NOT NULL,
        url TEXT,
        title TEXT,
        text TEXT,
        author TEXT,
        subreddit TEXT,
        score INTEGER NOT NULL DEFAULT 0,
        saved_at TEXT,
        host TEXT
      );
    `);
    db.run(`
      INSERT INTO saved_items (id, kind, permalink, url, title, text, author, subreddit, score, saved_at, host)
      VALUES ('legacy', 'post', 'https://www.reddit.com/r/test/comments/legacy/x/', 'https://example.com/legacy', 'Legacy Reddit Post', 'legacy body', 'carol', 'test', 3, '2026-04-10T00:00:00.000Z', 'example.com');
    `);
    db.run(`
      CREATE VIRTUAL TABLE saved_items_fts USING fts5(
        title, text, subreddit, host,
        content='saved_items', content_rowid='rowid',
        tokenize='porter unicode61'
      );
    `);
    db.run("INSERT INTO saved_items_fts(saved_items_fts) VALUES('rebuild')");
    saveDb(db, redditSavedItemsIndexPath());
  } finally {
    db.close();
  }
}

test('reddit buildRedditIndex indexes cached records and preserves searchability', async () => {
  await withRedditDataDir(async () => {
    const { buildRedditIndex, searchRedditSavedItems, getRedditStats } = await import('../src/reddit-db.js');
    const result = await buildRedditIndex();
    assert.equal(result.recordCount, 2);

    const hits = await searchRedditSavedItems('distributed', 10);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, 't3_abc123');
    assert.match(hits[0].snippet ?? hits[0].snip, /\[distributed\]/i);

    const stats = await getRedditStats();
    assert.equal(stats.total, 2);
    assert.equal(stats.classified, 1);
  });
});

test('buildRedditIndex preserves prior enrichment and classification fields on rebuild', async () => {
  await withRedditDataDir(async () => {
    const { buildRedditIndex, searchRedditSavedItems, listRedditSavedItems } = await import('../src/reddit-db.js');
    const { redditSavedItemsIndexPath, redditSavedItemsCachePath } = await import('../src/reddit-paths.js');

    await buildRedditIndex();
    const db = await openDb(redditSavedItemsIndexPath());
    try {
      db.run(
        `UPDATE saved_items
         SET fetched_text = ?, fetched_status = ?, categories = ?, primary_category = ?, domains = ?, primary_domain = ?
         WHERE id = ?`,
        [
          'Preserved enriched summary for reddit post.',
          'cached',
          'analysis,tool',
          'analysis',
          'platform,backend',
          'platform',
          't3_abc123',
        ],
      );
      saveDb(db, redditSavedItemsIndexPath());
    } finally {
      db.close();
    }

    const rebuiltRows = BASE_RECORDS.map((row) =>
      row.id === 't3_abc123'
        ? { ...row, title: 'Example Post Updated', fetchedText: 'fresh text', fetchedStatus: 'ok', categories: null, primaryCategory: null, domains: null, primaryDomain: null }
        : row,
    );
    fs.writeFileSync(redditSavedItemsCachePath(), rebuiltRows.map((row) => JSON.stringify(row)).join('\n') + '\n');

    const result = await buildRedditIndex();
    assert.equal(result.recordCount, 2);

    const listed = await listRedditSavedItems({ host: 'example.com', limit: 5 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].title, 'Example Post Updated');
    assert.equal(listed[0].primary_category, 'analysis');
    assert.equal(listed[0].primary_domain, 'platform');

    const hits = await searchRedditSavedItems('preserved', 10);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, 't3_abc123');
  });
});

test('open/search/rebuild migrate legacy reddit db files with missing newer columns', async () => {
  await withRedditDataDir(async () => {
    const { listRedditSavedItems, searchRedditSavedItems, buildRedditIndex } = await import('../src/reddit-db.js');
    const { redditSavedItemsIndexPath } = await import('../src/reddit-paths.js');

    await seedLegacyDb();

    const listed = await listRedditSavedItems({ limit: 10 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'legacy');
    assert.equal(listed[0].primary_category, null);

    const hits = await searchRedditSavedItems('legacy', 10);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, 'legacy');

    const rebuilt = await buildRedditIndex();
    assert.equal(rebuilt.recordCount, 2);

    const migratedDb = await openDb(redditSavedItemsIndexPath());
    try {
      const columns = migratedDb.exec('PRAGMA table_info(saved_items)');
      const columnNames = new Set((columns[0]?.values ?? []).map((row) => row[1]));
      assert.ok(columnNames.has('fetched_text'));
      assert.ok(columnNames.has('primary_domain'));
      assert.ok(columnNames.has('last_synced_at'));
    } finally {
      migratedDb.close();
    }
  });
});

test('listRedditSavedItems filters by host, category, domain, and subreddit', async () => {
  await withRedditDataDir(async () => {
    const { buildRedditIndex, listRedditSavedItems } = await import('../src/reddit-db.js');
    await buildRedditIndex();

    assert.deepEqual((await listRedditSavedItems({ limit: 10 })).map((row) => row.id), ['t1_def456', 't3_abc123']);
    assert.deepEqual((await listRedditSavedItems({ host: 'example.com', limit: 10 })).map((row) => row.id), ['t3_abc123']);
    assert.deepEqual((await listRedditSavedItems({ category: 'tool', limit: 10 })).map((row) => row.id), ['t3_abc123']);
    assert.deepEqual((await listRedditSavedItems({ domain: 'systems', limit: 10 })).map((row) => row.id), ['t3_abc123']);
    assert.deepEqual((await listRedditSavedItems({ subreddit: 'programming', limit: 10 })).map((row) => row.id), ['t1_def456', 't3_abc123']);
  });
});

test('getRedditCategoryCounts and getRedditDomainCounts report populated distributions', async () => {
  await withRedditDataDir(async () => {
    const { buildRedditIndex, getRedditCategoryCounts, getRedditDomainCounts } = await import('../src/reddit-db.js');
    await buildRedditIndex();
    assert.deepEqual(await getRedditCategoryCounts(), { tool: 1 });
    assert.deepEqual(await getRedditDomainCounts(), { systems: 1 });
  });
});
