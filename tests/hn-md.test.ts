import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHnMdForTest, exportHnMd } from '../src/hn-md-export.js';
import { createDb, saveDb } from '../src/db.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_HN_DATA_DIR' | 'FHN_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

type HnStoryFixture = {
  id: string;
  hn_url: string;
  url: string | null;
  title: string;
  author: string | null;
  score: number;
  comments: number;
  time: string;
  source?: string;
  host?: string | null;
  categories?: string | null;
  primary_category?: string | null;
  domains?: string | null;
  primary_domain?: string | null;
};

async function withIsolatedHnDataDir(fn: () => Promise<void>): Promise<void> {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-md-'));
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  try {
    await fn();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
}

async function seedStoriesDb(stories: HnStoryFixture[]): Promise<string> {
  const { storiesIndexPath } = await import('../src/hn-paths.js');
  const dbPath = storiesIndexPath();
  const db = await createDb();

  try {
    db.run(`
      CREATE TABLE stories (
        id               TEXT PRIMARY KEY,
        hn_url           TEXT NOT NULL,
        url              TEXT,
        title            TEXT NOT NULL,
        author           TEXT,
        score            INTEGER NOT NULL DEFAULT 0,
        comments         INTEGER NOT NULL DEFAULT 0,
        time             TEXT,
        source           TEXT NOT NULL DEFAULT 'favorites',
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
      INSERT INTO stories (
        id, hn_url, url, title, author, score, comments, time,
        source, host, categories, primary_category, domains, primary_domain
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (const story of stories) {
        stmt.run([
          story.id,
          story.hn_url,
          story.url,
          story.title,
          story.author ?? null,
          story.score,
          story.comments,
          story.time,
          story.source ?? 'favorites',
          story.host ?? null,
          story.categories ?? null,
          story.primary_category ?? null,
          story.domains ?? null,
          story.primary_domain ?? null,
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

async function seedLegacyStoriesDb(stories: HnStoryFixture[]): Promise<string> {
  const { storiesIndexPath } = await import('../src/hn-paths.js');
  const dbPath = storiesIndexPath();
  const db = await createDb();

  try {
    db.run(`
      CREATE TABLE stories (
        id         TEXT PRIMARY KEY,
        hn_url     TEXT NOT NULL,
        url        TEXT,
        title      TEXT NOT NULL,
        author     TEXT,
        score      INTEGER NOT NULL DEFAULT 0,
        comments   INTEGER NOT NULL DEFAULT 0,
        time       TEXT,
        source     TEXT NOT NULL DEFAULT 'favorites',
        host       TEXT,
        fetched_text   TEXT,
        fetched_status TEXT
      );
    `);

    const stmt = db.prepare(`
      INSERT INTO stories (
        id, hn_url, url, title, author, score, comments, time,
        source, host
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (const story of stories) {
        stmt.run([
          story.id,
          story.hn_url,
          story.url,
          story.title,
          story.author ?? null,
          story.score,
          story.comments,
          story.time,
          story.source ?? 'favorites',
          story.host ?? null,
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

const SEEDED_STORIES: HnStoryFixture[] = [
  {
    id: '101',
    hn_url: 'https://news.ycombinator.com/item?id=101',
    url: 'https://example.com/classified-story',
    title: 'Classified Story',
    author: 'alice',
    score: 42,
    comments: 10,
    time: '2026-04-12T10:00:00.000Z',
    host: 'example.com',
    categories: 'article',
    primary_category: 'article',
    domains: 'web-dev',
    primary_domain: 'web-dev'
  },
  {
    id: '102',
    hn_url: 'https://news.ycombinator.com/item?id=102',
    url: 'https://example.com/unclassified-story',
    title: 'Unclassified Story',
    author: 'bob',
    score: 5,
    comments: 1,
    time: '2026-04-11T10:00:00.000Z',
    host: 'example.com',
    primary_category: 'unclassified',
    primary_domain: 'misc'
  },
  {
    id: '103',
    hn_url: 'https://news.ycombinator.com/item?id=103',
    url: 'https://example.com/no-category',
    title: 'No Category Story',
    author: 'cara',
    score: 8,
    comments: 3,
    time: '2026-04-10T10:00:00.000Z',
    host: 'example.com',
    primary_category: null,
    primary_domain: 'ops'
  }
];

test('buildHnMdForTest includes HN metadata and title', () => {
  const md = buildHnMdForTest({
    id: '1',
    hn_url: 'https://news.ycombinator.com/item?id=1',
    url: 'https://example.com/post',
    title: 'Example Story',
    author: 'alice',
    score: 42,
    comments: 10,
    time: '2026-04-12T00:00:00.000Z',
    host: 'example.com',
    primary_category: 'article',
    primary_domain: 'web-dev'
  });
  assert.match(md, /^source: hn_story$/m);
  assert.match(md, /primary_category: "article"/);
  assert.match(md, /primary_domain: "web-dev"/);
  assert.match(md, /tags: \["hn","web-dev","article"\]/);
  assert.match(md, /# Example Story/);
  assert.match(md, /HN Discussion:/);
});

test('buildHnMdForTest omits unclassified sentinel metadata from export frontmatter', () => {
  const md = buildHnMdForTest({
    id: '2',
    hn_url: 'https://news.ycombinator.com/item?id=2',
    url: 'https://example.com/post',
    title: 'Generic Story',
    author: 'bob',
    score: 3,
    comments: 0,
    time: '2026-04-12T00:00:00.000Z',
    host: 'example.com',
    primary_category: 'unclassified',
    primary_domain: 'misc'
  });

  assert.match(md, /primary_category: null/);
  assert.doesNotMatch(md, /unclassified/);
  assert.match(md, /tags: \["hn","misc"\]/);
});

test('exportHnMd defaults outputDir to hnMdDir()', async () => {
  await withIsolatedHnDataDir(async () => {
    const { hnMdDir } = await import('../src/hn-paths.js');
    const result = await exportHnMd();
    assert.equal(result.outputDir, hnMdDir());
    assert.equal(result.exported, 0);
    assert.equal(result.skipped, 0);
    assert.equal(fs.existsSync(result.outputDir), true);
  });
});

test('exportHnMd writes markdown files from a seeded stories DB', async () => {
  await withIsolatedHnDataDir(async () => {
    await seedStoriesDb(SEEDED_STORIES);

    const { hnMdDir } = await import('../src/hn-paths.js');
    const result = await exportHnMd();
    const outputDir = hnMdDir();
    const newestStoryPath = path.join(outputDir, 'fhn_101.md');
    const newestStory = fs.readFileSync(newestStoryPath, 'utf8');

    assert.deepEqual(result, { exported: 3, skipped: 0, outputDir });
    assert.equal(fs.existsSync(newestStoryPath), true);
    assert.match(newestStory, /^source: hn_story$/m);
    assert.match(newestStory, /# Classified Story/);
    assert.match(newestStory, /primary_category: "article"/);
    assert.match(newestStory, /primary_domain: "web-dev"/);
    assert.match(newestStory, /tags: \["hn","web-dev","article"\]/);
    assert.match(newestStory, /\*\*Link:\*\* https:\/\/example\.com\/classified-story/);
    assert.match(newestStory, /\*\*HN Discussion:\*\* https:\/\/news\.ycombinator\.com\/item\?id=101/);
  });
});

test('exportHnMd handles legacy stories.db files missing classification columns', async () => {
  await withIsolatedHnDataDir(async () => {
    await seedLegacyStoriesDb([SEEDED_STORIES[0]]);

    const { hnMdDir } = await import('../src/hn-paths.js');
    const outputDir = hnMdDir();
    const result = await exportHnMd();
    const filePath = path.join(outputDir, 'fhn_101.md');
    const story = fs.readFileSync(filePath, 'utf8');
    const classifiedOnlyResult = await exportHnMd({ onlyClassified: true });

    assert.deepEqual(result, { exported: 1, skipped: 0, outputDir });
    assert.deepEqual(classifiedOnlyResult, { exported: 0, skipped: 0, outputDir });
    assert.equal(fs.existsSync(filePath), true);
    assert.match(story, /# Classified Story/);
    assert.match(story, /primary_category: null/);
    assert.match(story, /primary_domain: null/);
    assert.match(story, /tags: \["hn"\]/);
  });
});

test('exportHnMd skips existing files unless overwrite is set', async () => {
  await withIsolatedHnDataDir(async () => {
    await seedStoriesDb([SEEDED_STORIES[0]]);

    const { hnMdDir } = await import('../src/hn-paths.js');
    const outputDir = hnMdDir();
    const filePath = path.join(outputDir, 'fhn_101.md');

    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(filePath, 'sentinel content', 'utf8');

    const skippedResult = await exportHnMd();
    assert.deepEqual(skippedResult, { exported: 0, skipped: 1, outputDir });
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'sentinel content');

    const overwriteResult = await exportHnMd({ overwrite: true });
    assert.deepEqual(overwriteResult, { exported: 1, skipped: 0, outputDir });
    assert.notEqual(fs.readFileSync(filePath, 'utf8'), 'sentinel content');
    assert.match(fs.readFileSync(filePath, 'utf8'), /# Classified Story/);
  });
});

test('exportHnMd onlyClassified excludes null, blank, and unclassified categories', async () => {
  await withIsolatedHnDataDir(async () => {
    await seedStoriesDb([
      ...SEEDED_STORIES,
      {
        id: '104',
        hn_url: 'https://news.ycombinator.com/item?id=104',
        url: 'https://example.com/blank-category',
        title: 'Blank Category Story',
        author: 'dina',
        score: 13,
        comments: 2,
        time: '2026-04-09T10:00:00.000Z',
        host: 'example.com',
        primary_category: '   ',
        primary_domain: 'infra'
      }
    ]);

    const { hnMdDir } = await import('../src/hn-paths.js');
    const outputDir = hnMdDir();
    const result = await exportHnMd({ onlyClassified: true });

    assert.deepEqual(result, { exported: 1, skipped: 0, outputDir });
    assert.equal(fs.existsSync(path.join(outputDir, 'fhn_101.md')), true);
    assert.equal(fs.existsSync(path.join(outputDir, 'fhn_102.md')), false);
    assert.equal(fs.existsSync(path.join(outputDir, 'fhn_103.md')), false);
    assert.equal(fs.existsSync(path.join(outputDir, 'fhn_104.md')), false);
  });
});
