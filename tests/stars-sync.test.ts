import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import {
  entryToStarRecordForTest,
  parsePaginatedStarsJsonForTest,
  syncStars,
} from '../src/stars-sync.js';

function makeEntry(fullName: string, overrides: Partial<any> = {}): any {
  const repoOverrides = overrides.repo ?? {};
  return {
    starred_at: '2026-04-12T00:00:00.000Z',
    ...overrides,
    repo: {
      full_name: fullName,
      html_url: `https://github.com/${fullName}`,
      description: `${fullName} description`,
      language: 'TypeScript',
      topics: ['cli', 'tools'],
      stargazers_count: 123,
      forks_count: 7,
      license: { spdx_id: 'MIT' },
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-02-01T00:00:00.000Z',
      pushed_at: '2026-03-01T00:00:00.000Z',
      fork: false,
      archived: false,
      size: 42,
      homepage: 'https://example.com',
      open_issues_count: 3,
      default_branch: 'main',
      ...repoOverrides,
    },
  };
}

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_STARS_DATA_DIR' | 'FSTAR_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('parsePaginatedStarsJsonForTest parses concatenated paginated arrays', () => {
  const raw = `${JSON.stringify([makeEntry('owner/one')])}\n${JSON.stringify([makeEntry('owner/two')])}${JSON.stringify([makeEntry('owner/three')])}`;

  const parsed = parsePaginatedStarsJsonForTest(raw);

  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((entry) => entry.repo.full_name), ['owner/one', 'owner/two', 'owner/three']);
});

test('entryToStarRecordForTest maps GitHub star payload fields to local record shape', () => {
  const record = entryToStarRecordForTest(
    makeEntry('owner/repo', {
      starred_at: '2026-04-10T00:00:00.000Z',
      repo: {
        description: null,
        language: null,
        topics: [],
        license: null,
        homepage: null,
        default_branch: 'master',
      },
    }),
    '2026-04-12T12:34:56.000Z',
  );

  assert.deepEqual(record, {
    id: 'owner/repo',
    url: 'https://github.com/owner/repo',
    description: null,
    language: null,
    languagesJson: null,
    topics: null,
    stars: 123,
    forks: 7,
    license: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    pushedAt: '2026-03-01T00:00:00.000Z',
    starredAt: '2026-04-10T00:00:00.000Z',
    fork: false,
    archived: false,
    sizeKb: 42,
    homepage: null,
    openIssues: 3,
    defaultBranch: 'master',
    readmeText: null,
    readmeStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: '2026-04-12T12:34:56.000Z',
    unstarredAt: null,
  });
});

test('syncStars preserves enrichment, marks unstarred repos, writes cache/meta, and rebuilds after writes', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-sync-'));
  process.env.FT_STARS_DATA_DIR = tmpDir;
  delete process.env.FSTAR_DATA_DIR;

  const cachePath = path.join(tmpDir, 'stars.jsonl');
  const metaPath = path.join(tmpDir, 'stars-meta.json');
  const syncedAt = '2026-04-12T12:00:00.000Z';

  const priorKeep = {
    ...entryToStarRecordForTest(makeEntry('owner/keep'), '2026-04-11T00:00:00.000Z'),
    readmeText: '# Keep README',
    readmeStatus: 'ok',
    languagesJson: '{"TypeScript":100}',
    categories: 'tooling,cli',
    primaryCategory: 'tooling',
    domains: 'developer-tools',
    primaryDomain: 'developer-tools',
  };
  const priorGone = {
    ...entryToStarRecordForTest(makeEntry('owner/gone'), '2026-04-11T00:00:00.000Z'),
    readmeText: '# Gone README',
    readmeStatus: 'ok',
  };
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(cachePath, `${JSON.stringify(priorKeep)}\n${JSON.stringify(priorGone)}\n`);

  const raw = `${JSON.stringify([makeEntry('owner/keep')])}${JSON.stringify([makeEntry('owner/new', { repo: { language: 'Rust', topics: ['terminal'] } })])}`;
  const ghCalls: Array<{ file: string; args: readonly string[]; options: ExecFileSyncOptionsWithStringEncoding }> = [];
  let buildIndexSawCache = false;
  let buildIndexSawMeta = false;
  let buildIndexRecords: any[] = [];

  try {
    const result = await syncStars({
      now: () => new Date(syncedAt),
      execFileSync: (file, args, options) => {
        ghCalls.push({ file, args, options });
        return raw;
      },
      buildIndex: async () => {
        buildIndexSawCache = fs.existsSync(cachePath);
        buildIndexSawMeta = fs.existsSync(metaPath);
        buildIndexRecords = fs.readFileSync(cachePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        return { recordCount: buildIndexRecords.length };
      },
    });

    assert.equal(ghCalls.length, 1);
    assert.equal(ghCalls[0].file, 'gh');
    assert.deepEqual(ghCalls[0].args, [
      'api',
      'user/starred',
      '--paginate',
      '-H', 'Accept: application/vnd.github.star+json',
    ]);

    assert.equal(buildIndexSawCache, true);
    assert.equal(buildIndexSawMeta, true);
    assert.equal(buildIndexRecords.length, 3);

    const keep = buildIndexRecords.find((record) => record.id === 'owner/keep');
    const added = buildIndexRecords.find((record) => record.id === 'owner/new');
    const gone = buildIndexRecords.find((record) => record.id === 'owner/gone');

    assert.equal(keep?.readmeText, '# Keep README');
    assert.equal(keep?.readmeStatus, 'ok');
    assert.equal(keep?.languagesJson, '{"TypeScript":100}');
    assert.equal(keep?.primaryCategory, 'tooling');
    assert.equal(keep?.primaryDomain, 'developer-tools');
    assert.equal(keep?.unstarredAt, null);
    assert.equal(keep?.lastSyncedAt, syncedAt);

    assert.equal(added?.id, 'owner/new');
    assert.equal(added?.language, 'Rust');
    assert.equal(added?.topics, 'terminal');
    assert.equal(added?.unstarredAt, null);

    assert.equal(gone?.readmeText, '# Gone README');
    assert.equal(gone?.unstarredAt, syncedAt);
    assert.equal(gone?.lastSyncedAt, syncedAt);

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(meta, {
      lastSyncedAt: syncedAt,
      totalFromApi: 2,
      added: 1,
      updated: 1,
      unstarred: 1,
    });

    assert.deepEqual(result, {
      total: 2,
      added: 1,
      updated: 1,
      unstarred: 1,
      indexed: 3,
      elapsedMs: 0,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});
