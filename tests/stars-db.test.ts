import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, saveDb } from '../src/db.js';

const BASE_STAR = {
  id: 'owner/repo',
  url: 'https://github.com/owner/repo',
  description: 'Example repo',
  language: 'TypeScript',
  languagesJson: null,
  topics: 'cli,tools',
  stars: 100,
  forks: 5,
  license: 'MIT',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  pushedAt: '2026-01-03T00:00:00.000Z',
  starredAt: '2026-04-12T00:00:00.000Z',
  fork: false,
  archived: false,
  sizeKb: 123,
  homepage: null,
  openIssues: 0,
  defaultBranch: 'master',
  readmeText: null,
  readmeStatus: null,
  categories: null,
  primaryCategory: null,
  domains: null,
  primaryDomain: null,
  lastSyncedAt: '2026-04-12T00:10:00.000Z',
  unstarredAt: null,
};

function restoreEnv(name: string, value: string | undefined): void {
  if (value !== undefined) process.env[name] = value;
  else delete process.env[name];
}

async function withStarsDataDir(fn: () => Promise<void>, rows: unknown[]): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-db-'));
  const old = process.env.FT_STARS_DATA_DIR;
  process.env.FT_STARS_DATA_DIR = tmpDir;

  try {
    const { ensureStarsDataDir, starsCachePath } = await import('../src/stars-paths.js');
    ensureStarsDataDir();
    fs.writeFileSync(starsCachePath(), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    await fn();
  } finally {
    restoreEnv('FT_STARS_DATA_DIR', old);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('buildStarsIndex indexes seeded cache and search/list/stats work', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-db-'));
  const old = process.env.FT_STARS_DATA_DIR;
  process.env.FT_STARS_DATA_DIR = tmpDir;

  try {
    const { ensureStarsDataDir, starsCachePath } = await import('../src/stars-paths.js');
    const { buildStarsIndex, searchStars, listStars, getStarsStats } = await import('../src/stars-db.js');
    ensureStarsDataDir();
    fs.writeFileSync(starsCachePath(), [JSON.stringify({
      id: 'owner/repo',
      url: 'https://github.com/owner/repo',
      description: 'Example repo',
      language: 'TypeScript',
      languagesJson: null,
      topics: 'cli,tools',
      stars: 100,
      forks: 5,
      license: 'MIT',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      pushedAt: '2026-01-03T00:00:00.000Z',
      starredAt: '2026-04-12T00:00:00.000Z',
      fork: false,
      archived: false,
      sizeKb: 123,
      homepage: null,
      openIssues: 0,
      defaultBranch: 'master',
      readmeText: null,
      readmeStatus: null,
      categories: null,
      primaryCategory: null,
      domains: null,
      primaryDomain: null,
      lastSyncedAt: '2026-04-12T00:10:00.000Z',
      unstarredAt: null
    }), ''].join('\n'));
    assert.equal((await buildStarsIndex()).recordCount, 1);
    assert.equal((await searchStars({ query: 'example' })).length, 1);
    assert.equal((await listStars({ limit: 10 })).length, 1);
    assert.equal((await getStarsStats()).total, 1);
  } finally {
    process.env.FT_STARS_DATA_DIR = old;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildStarsIndex preserves prior enrichment fields when rebuilding', async () => {
  await withStarsDataDir(async () => {
    const { starsIndexPath, starsCachePath } = await import('../src/stars-paths.js');
    const { buildStarsIndex, getStarById, searchStars } = await import('../src/stars-db.js');

    assert.equal((await buildStarsIndex()).recordCount, 1);

    const db = await openDb(starsIndexPath());
    try {
      db.run(
        `UPDATE stars
         SET readme_text = ?, readme_status = ?, categories = ?, primary_category = ?, domains = ?, primary_domain = ?
         WHERE id = ?`,
        [
          'Preserved README text about observability pipelines.',
          'cached',
          'infra,analysis',
          'analysis',
          'platform,backend',
          'platform',
          'owner/repo',
        ]
      );
      saveDb(db, starsIndexPath());
    } finally {
      db.close();
    }

    fs.writeFileSync(
      starsCachePath(),
      [
        JSON.stringify({
          ...BASE_STAR,
          description: 'Example repo updated from cache',
          readmeText: null,
          readmeStatus: null,
          categories: null,
          primaryCategory: null,
          domains: null,
          primaryDomain: null,
        }),
        '',
      ].join('\n')
    );

    assert.equal((await buildStarsIndex()).recordCount, 1);

    const record = await getStarById('owner/repo');
    assert.ok(record);
    assert.equal(record.description, 'Example repo updated from cache');
    assert.equal(record.readmeText, 'Preserved README text about observability pipelines.');
    assert.equal(record.readmeStatus, 'cached');
    assert.equal(record.primaryCategory, 'analysis');
    assert.equal(record.primaryDomain, 'platform');

    const results = await searchStars({ query: 'preserved' });
    assert.equal(results.length, 1);
    assert.equal(results[0].id, 'owner/repo');
    assert.match(results[0].snippet, /\[Preserved\] README text/i);
  }, [BASE_STAR]);
});

test('buildStarsIndex keeps previously unstarred repos when absent from a later cache rebuild', async () => {
  await withStarsDataDir(async () => {
    const { starsCachePath } = await import('../src/stars-paths.js');
    const { buildStarsIndex, getStarById, listStars, searchStars } = await import('../src/stars-db.js');

    assert.equal((await buildStarsIndex()).recordCount, 2);

    fs.writeFileSync(
      starsCachePath(),
      [
        JSON.stringify(BASE_STAR),
        '',
      ].join('\n')
    );

    assert.equal((await buildStarsIndex()).recordCount, 1);
    assert.deepEqual(
      (await listStars({ limit: 10 })).map((item) => item.id),
      ['owner/repo']
    );
    assert.equal((await searchStars({ query: 'vanished' })).length, 0);

    const preserved = await getStarById('gone/repo');
    assert.ok(preserved);
    assert.equal(preserved.unstarredAt, '2026-04-13T00:00:00.000Z');
  }, [
    BASE_STAR,
    {
      ...BASE_STAR,
      id: 'gone/repo',
      url: 'https://github.com/gone/repo',
      description: 'Repo that vanished from a later cache rebuild',
      unstarredAt: '2026-04-13T00:00:00.000Z',
      lastSyncedAt: '2026-04-13T00:10:00.000Z',
    },
  ]);
});

test('unstarred repos remain inspectable but are filtered out of active search/list/stats views', async () => {
  await withStarsDataDir(
    async () => {
      const {
        buildStarsIndex,
        getStarById,
        getStarsCategoryCounts,
        getStarsDomainCounts,
        getStarsStats,
        listStars,
        searchStars,
      } = await import('../src/stars-db.js');

      assert.equal((await buildStarsIndex()).recordCount, 2);

      const listed = await listStars({ limit: 10 });
      assert.deepEqual(
        listed.map((item) => item.id),
        ['owner/repo']
      );

      assert.equal((await searchStars({ query: 'retired' })).length, 0);

      const stats = await getStarsStats();
      assert.equal(stats.total, 1);
      assert.deepEqual(await getStarsCategoryCounts(), { infra: 1 });
      assert.deepEqual(await getStarsDomainCounts(), { engineering: 1 });

      const unstarred = await getStarById('gone/repo');
      assert.ok(unstarred);
      assert.equal(unstarred.unstarredAt, '2026-04-13T00:00:00.000Z');
    },
    [
      { ...BASE_STAR, categories: 'infra', primaryCategory: 'infra', domains: 'engineering', primaryDomain: 'engineering' },
      {
        ...BASE_STAR,
        id: 'gone/repo',
        url: 'https://github.com/gone/repo',
        description: 'Retired repo that should remain inspectable',
        language: 'Rust',
        topics: 'archived,retired',
        primaryCategory: 'deprecated',
        categories: 'deprecated',
        primaryDomain: 'legacy',
        domains: 'legacy',
        lastSyncedAt: '2026-04-13T00:10:00.000Z',
        unstarredAt: '2026-04-13T00:00:00.000Z',
      },
    ]
  );
});
