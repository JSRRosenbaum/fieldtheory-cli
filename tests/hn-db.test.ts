import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, saveDb } from '../src/db.js';
import { storiesIndexPath } from '../src/hn-paths.js';
import {
  buildHnIndex,
  getHnCategoryCounts,
  getHnDomainCounts,
  getHnStats,
  listHnStories,
  searchHnStories,
} from '../src/hn-db.js';
import { ensureHnDataDir, storiesCachePath } from '../src/hn-paths.js';

const BASE_STORIES = [
  {
    id: '1',
    hnUrl: 'https://news.ycombinator.com/item?id=1',
    url: 'https://example.com/alpha',
    title: 'Alpha Launch Notes',
    author: 'alice',
    score: 42,
    comments: 10,
    time: '2026-04-12T00:00:00.000Z',
    source: 'favorites',
    host: 'example.com',
    fetchedText: 'Alpha systems article with deep context about distributed tracing and observability.',
    fetchedStatus: 'ok',
    categories: 'infra,observability',
    primaryCategory: 'infra',
    domains: 'engineering,ops',
    primaryDomain: 'engineering',
    lastSyncedAt: '2026-04-12T00:10:00.000Z',
  },
  {
    id: '2',
    hnUrl: 'https://news.ycombinator.com/item?id=2',
    url: 'https://lab.example.com/beta',
    title: 'Beta Research Update',
    author: 'bob',
    score: 65,
    comments: 23,
    time: '2026-04-13T00:00:00.000Z',
    source: 'favorites',
    host: 'lab.example.com',
    fetchedText: 'This fetched beta research note covers foo bar experiments and careful evaluation.',
    fetchedStatus: 'ok',
    categories: 'research,ai',
    primaryCategory: 'research',
    domains: 'science',
    primaryDomain: 'science',
    lastSyncedAt: '2026-04-13T00:10:00.000Z',
  },
  {
    id: '3',
    hnUrl: 'https://news.ycombinator.com/item?id=3',
    url: 'https://ops.example.net/gamma',
    title: 'Gamma Ops Postmortem',
    author: 'carol',
    score: 15,
    comments: 4,
    time: '2026-04-11T00:00:00.000Z',
    source: 'favorites',
    host: 'ops.example.net',
    fetchedText: null,
    fetchedStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: '2026-04-11T00:10:00.000Z',
  },
];

function restoreEnv(name: string, value: string | undefined): void {
  if (value !== undefined) process.env[name] = value;
  else delete process.env[name];
}

async function withHnDataDir(fn: () => Promise<void>, stories = BASE_STORIES): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-db-'));
  const saved = process.env.FT_HN_DATA_DIR;
  process.env.FT_HN_DATA_DIR = tmpDir;

  try {
    ensureHnDataDir();
    fs.writeFileSync(storiesCachePath(), stories.map((story) => JSON.stringify(story)).join('\n') + '\n');
    await fn();
  } finally {
    restoreEnv('FT_HN_DATA_DIR', saved);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('buildHnIndex indexes seeded HN cache, search uses fetched text snippets, and stats work', async () => {
  await withHnDataDir(async () => {
    const result = await buildHnIndex();
    assert.equal(result.recordCount, 3);

    const results = await searchHnStories('distributed', 10);
    assert.equal(results.length, 1);
    assert.equal(results[0].id, '1');
    assert.match(results[0].snip, /\[distributed\]/i);
    assert.match(results[0].snip, /observability/i);

    const stats = await getHnStats();
    assert.equal(stats.total, 3);
    assert.equal(stats.classified, 2);
  });
});

test('buildHnIndex preserves prior enrichment and classification fields on rebuild', async () => {
  await withHnDataDir(async () => {
    await buildHnIndex();

    const dbPath = storiesIndexPath();
    const db = await openDb(dbPath);
    try {
      db.run(
        `UPDATE stories
         SET fetched_text = ?, fetched_status = ?, categories = ?, primary_category = ?, domains = ?, primary_domain = ?
         WHERE id = ?`,
        [
          'Preserved enriched summary for alpha story.',
          'cached',
          'infra,analysis',
          'analysis',
          'platform,backend',
          'platform',
          '1',
        ]
      );
      saveDb(db, dbPath);
    } finally {
      db.close();
    }

    const rebuiltStories = BASE_STORIES.map((story) =>
      story.id === '1'
        ? {
            ...story,
            title: 'Alpha Launch Notes Updated',
            fetchedText: 'Fresh cache content that should not overwrite preserved enrichment.',
            fetchedStatus: 'ok',
            categories: null,
            primaryCategory: null,
            domains: null,
            primaryDomain: null,
          }
        : story
    );
    fs.writeFileSync(storiesCachePath(), rebuiltStories.map((story) => JSON.stringify(story)).join('\n') + '\n');

    const result = await buildHnIndex();
    assert.equal(result.recordCount, 3);

    const stories = await listHnStories({ host: 'example.com', limit: 5 });
    assert.equal(stories.length, 1);
    assert.equal(stories[0].title, 'Alpha Launch Notes Updated');
    assert.equal(stories[0].primary_category, 'analysis');
    assert.equal(stories[0].primary_domain, 'platform');

    const searchResults = await searchHnStories('preserved', 10);
    assert.equal(searchResults.length, 1);
    assert.equal(searchResults[0].id, '1');
    assert.match(searchResults[0].snip, /\[Preserved\] enriched summary/i);
  });
});

test('listHnStories filters by host, category, and domain while keeping score order', async () => {
  await withHnDataDir(async () => {
    await buildHnIndex();

    const allStories = await listHnStories({ limit: 10 });
    assert.deepEqual(
      allStories.map((story) => story.id),
      ['2', '1', '3']
    );

    const hostStories = await listHnStories({ host: 'lab.example.com', limit: 10 });
    assert.deepEqual(
      hostStories.map((story) => story.id),
      ['2']
    );

    const categoryStories = await listHnStories({ category: 'research', limit: 10 });
    assert.deepEqual(
      categoryStories.map((story) => story.id),
      ['2']
    );

    const domainStories = await listHnStories({ domain: 'engineering', limit: 10 });
    assert.deepEqual(
      domainStories.map((story) => story.id),
      ['1']
    );
  });
});

test('getHnCategoryCounts and getHnDomainCounts aggregate classified stories', async () => {
  await withHnDataDir(async () => {
    await buildHnIndex();

    assert.deepEqual(await getHnCategoryCounts(), {
      infra: 1,
      research: 1,
    });

    assert.deepEqual(await getHnDomainCounts(), {
      engineering: 1,
      science: 1,
    });
  });
});

test('searchHnStories sanitizes malformed or tricky FTS input instead of throwing', async () => {
  await withHnDataDir(async () => {
    await buildHnIndex();

    const malformedResults = await searchHnStories('foo(bar)', 10);
    assert.equal(malformedResults.length, 1);
    assert.equal(malformedResults[0].id, '2');
    assert.match(malformedResults[0].snip, /\[foo\]/i);

    const emptyResults = await searchHnStories('   ', 10);
    assert.deepEqual(emptyResults, []);
  });
});
