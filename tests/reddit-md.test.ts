import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRedditMdForTest, exportRedditMd } from '../src/reddit-md-export.js';
import { createDb, saveDb } from '../src/db.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_REDDIT_DATA_DIR' | 'FREDDIT_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

type RedditRowFixture = {
  id: string;
  kind: string;
  permalink: string;
  url: string | null;
  title: string | null;
  text: string | null;
  author: string | null;
  subreddit: string | null;
  score: number;
  saved_at: string | null;
  host: string | null;
  primary_category?: string | null;
  primary_domain?: string | null;
};

async function withIsolatedRedditDataDir(fn: () => Promise<void>): Promise<void> {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldReddit = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-md-'));
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_REDDIT_DATA_DIR;
  delete process.env.FREDDIT_DATA_DIR;

  try {
    await fn();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldReddit);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
  }
}

async function seedSavedItemsDb(rows: RedditRowFixture[]): Promise<string> {
  const { redditSavedItemsIndexPath } = await import('../src/reddit-paths.js');
  const dbPath = redditSavedItemsIndexPath();
  const db = await createDb();

  try {
    db.run(`
      CREATE TABLE saved_items (
        id               TEXT PRIMARY KEY,
        kind             TEXT NOT NULL,
        permalink        TEXT NOT NULL,
        url              TEXT,
        title            TEXT,
        text             TEXT,
        author           TEXT,
        subreddit        TEXT,
        score            INTEGER NOT NULL DEFAULT 0,
        saved_at         TEXT,
        host             TEXT,
        fetched_text     TEXT,
        fetched_status   TEXT,
        categories       TEXT,
        primary_category TEXT,
        domains          TEXT,
        primary_domain   TEXT,
        last_synced_at   TEXT
      );
    `);

    const stmt = db.prepare(`
      INSERT INTO saved_items (
        id, kind, permalink, url, title, text, author, subreddit, score, saved_at,
        host, primary_category, primary_domain
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (const row of rows) {
        stmt.run([
          row.id,
          row.kind,
          row.permalink,
          row.url,
          row.title,
          row.text,
          row.author,
          row.subreddit,
          row.score,
          row.saved_at,
          row.host,
          row.primary_category ?? null,
          row.primary_domain ?? null,
        ]);
      }
    } finally {
      stmt.free();
    }

    saveDb(db, dbPath);
    return dbPath;
  } finally {
    db.close();
  }
}

const BASE_ROWS: RedditRowFixture[] = [
  {
    id: 't3_abc123',
    kind: 'post',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    url: 'https://example.com/post',
    title: 'Example Post',
    text: 'hello world',
    author: 'alice',
    subreddit: 'programming',
    score: 42,
    saved_at: '2026-04-12T05:00:00.000Z',
    host: 'example.com',
    primary_category: 'tool',
    primary_domain: 'web-dev',
  },
  {
    id: 't1_def456',
    kind: 'comment',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/def456/',
    url: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    title: 'Example Comment',
    text: 'comment body',
    author: 'bob',
    subreddit: 'programming',
    score: 7,
    saved_at: '2026-04-11T05:00:00.000Z',
    host: 'reddit.com',
    primary_category: 'unclassified',
    primary_domain: 'misc',
  },
];

test('buildRedditMdForTest includes frontmatter and notes body', () => {
  const md = buildRedditMdForTest({
    id: 't3_abc123',
    kind: 'post',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    url: 'https://example.com/post',
    title: 'Example Post',
    text: 'hello world',
    author: 'alice',
    subreddit: 'programming',
    score: 42,
    saved_at: '2026-04-12T05:00:00.000Z',
    host: 'example.com',
    primary_category: 'tool',
    primary_domain: 'web-dev',
  });

  assert.match(md, /source: reddit_saved_item/);
  assert.match(md, /# Example Post/);
  assert.match(md, /## Notes/);
  assert.match(md, /hello world/);
});

test('buildRedditMdForTest omits unclassified sentinel metadata from export frontmatter', () => {
  const md = buildRedditMdForTest({
    id: 't1_def456',
    kind: 'comment',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/def456/',
    url: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    title: 'Generic Comment',
    text: 'comment body',
    author: 'bob',
    subreddit: 'programming',
    score: 7,
    saved_at: '2026-04-11T05:00:00.000Z',
    host: 'reddit.com',
    primary_category: 'unclassified',
    primary_domain: 'misc',
  });

  assert.match(md, /primary_category: null/);
  assert.doesNotMatch(md, /unclassified/);
  assert.match(md, /tags: \["reddit","r-programming","misc"\]/);
});

test('exportRedditMd defaults outputDir to redditMdDir()', async () => {
  await withIsolatedRedditDataDir(async () => {
    const { redditMdDir } = await import('../src/reddit-paths.js');
    const result = await exportRedditMd();
    assert.equal(result.outputDir, redditMdDir());
    assert.equal(result.exported, 0);
    assert.equal(result.skipped, 0);
  });
});

test('exportRedditMd exports rows from the Reddit DB and can filter onlyClassified', async () => {
  await withIsolatedRedditDataDir(async () => {
    const { redditMdDir } = await import('../src/reddit-paths.js');
    await seedSavedItemsDb(BASE_ROWS);

    const result = await exportRedditMd();
    assert.equal(result.outputDir, redditMdDir());
    assert.equal(result.exported, 2);
    assert.equal(result.skipped, 0);
    assert.deepEqual(fs.readdirSync(result.outputDir).sort(), ['fr_t1_def456.md', 'fr_t3_abc123.md']);

    const onlyClassifiedDir = path.join(path.dirname(result.outputDir), 'only-classified');
    const filtered = await exportRedditMd({ outputDir: onlyClassifiedDir, onlyClassified: true });
    assert.equal(filtered.exported, 1);
    assert.deepEqual(fs.readdirSync(onlyClassifiedDir), ['fr_t3_abc123.md']);
  });
});
