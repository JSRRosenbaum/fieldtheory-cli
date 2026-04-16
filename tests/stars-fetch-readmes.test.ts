import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildStarsIndex, getStarById, searchStars } from '../src/stars-db.js';
import { ensureStarsDataDir, starsCachePath } from '../src/stars-paths.js';
import { cleanStarsReadmeForTest, fetchStarsReadmes } from '../src/stars-fetch-readmes.js';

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
  defaultBranch: 'main',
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

async function withStarsDataDir(rows: unknown[], fn: () => Promise<void>): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-readmes-'));
  const old = process.env.FT_STARS_DATA_DIR;
  process.env.FT_STARS_DATA_DIR = tmpDir;

  try {
    ensureStarsDataDir();
    fs.writeFileSync(starsCachePath(), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    await buildStarsIndex();
    await fn();
  } finally {
    restoreEnv('FT_STARS_DATA_DIR', old);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('cleanStarsReadmeForTest removes comments and badge noise', () => {
  const cleaned = cleanStarsReadmeForTest('<!-- x -->\n![badge](https://img.shields.io/x)\n# Title\nBody');
  assert.match(cleaned, /# Title/);
  assert.doesNotMatch(cleaned, /img\.shields\.io/);
});

test('fetchStarsReadmes stores full cleaned README text, optionally fetches languages, and rebuilds FTS', { concurrency: false }, async () => {
  await withStarsDataDir([BASE_STAR], async () => {
    const calls: string[] = [];
    const longSection = `## Deep Dive\n${'A'.repeat(7000)}\nneedle-token`;
    const rawReadme = `<!-- hidden -->\n![badge](https://img.shields.io/x)\n# Title\n${longSection}`;

    const result = await fetchStarsReadmes({
      ghApiRaw: async (endpoint) => {
        calls.push(`raw:${endpoint}`);
        return rawReadme;
      },
      ghApiJson: async (endpoint) => {
        calls.push(`json:${endpoint}`);
        return '{"TypeScript":7000,"Shell":10}';
      },
    });

    assert.deepEqual(calls, [
      'raw:repos/owner/repo/readme',
      'json:repos/owner/repo/languages',
    ]);
    assert.deepEqual(result, {
      total: 1,
      ok: 1,
      noReadme: 0,
      fail: 0,
      elapsedMs: result.elapsedMs,
    });
    assert.equal(result.elapsedMs >= 0, true);

    const record = await getStarById('owner/repo');
    assert.ok(record);
    assert.match(record.readmeText ?? '', /# Title/);
    assert.doesNotMatch(record.readmeText ?? '', /img\.shields\.io/);
    assert.equal(record.readmeText?.includes('needle-token'), true);
    assert.equal(record.readmeText?.includes('A'.repeat(7000)), true);
    assert.equal(record.readmeStatus, 'ok');
    assert.equal(record.languagesJson, '{"TypeScript":7000,"Shell":10}');

    const matches = await searchStars({ query: 'needle-token' });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, 'owner/repo');
  });
});

test('fetchStarsReadmes skips language fetch when disabled and marks repos with no README', { concurrency: false }, async () => {
  await withStarsDataDir([BASE_STAR], async () => {
    const calls: string[] = [];

    const result = await fetchStarsReadmes({
      fetchLanguages: false,
      ghApiRaw: async (endpoint) => {
        calls.push(endpoint);
        return '';
      },
      ghApiJson: async () => {
        throw new Error('languages endpoint should not be called');
      },
    });

    assert.deepEqual(calls, ['repos/owner/repo/readme']);
    assert.equal(result.total, 1);
    assert.equal(result.ok, 0);
    assert.equal(result.noReadme, 1);
    assert.equal(result.fail, 0);

    const record = await getStarById('owner/repo');
    assert.ok(record);
    assert.equal(record.readmeText, null);
    assert.equal(record.readmeStatus, 'no_readme');
    assert.equal(record.languagesJson, null);
  });
});

test('fetchStarsReadmes flushes queued writes serially under concurrency', { concurrency: false }, async () => {
  await withStarsDataDir([
    BASE_STAR,
    { ...BASE_STAR, id: 'owner/two', url: 'https://github.com/owner/two', description: 'Second repo' },
    { ...BASE_STAR, id: 'owner/three', url: 'https://github.com/owner/three', description: 'Third repo' },
  ], async () => {
    let activeFlushes = 0;
    let maxActiveFlushes = 0;

    const result = await fetchStarsReadmes({
      concurrency: 3,
      flushEvery: 1,
      ghApiRaw: async (endpoint) => `# ${endpoint}\nconcurrency-proof`,
      ghApiJson: async () => '{"TypeScript":1}',
      onWriteBatch: async () => {
        activeFlushes += 1;
        maxActiveFlushes = Math.max(maxActiveFlushes, activeFlushes);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeFlushes -= 1;
      },
    });

    assert.equal(result.total, 3);
    assert.equal(result.ok, 3);
    assert.equal(maxActiveFlushes, 1);

    const matches = await searchStars({ query: 'concurrency-proof' });
    assert.equal(matches.length, 3);
  });
});
