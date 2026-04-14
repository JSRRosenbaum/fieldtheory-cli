import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  readmeText: '# Example',
  readmeStatus: 'ok',
  categories: 'tool',
  primaryCategory: 'tool',
  domains: 'devtools',
  primaryDomain: 'devtools',
  lastSyncedAt: '2026-04-12T00:10:00.000Z',
  unstarredAt: null,
};

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_STARS_DATA_DIR' | 'FSTAR_DATA_DIR' | 'PATH', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('ft gh-stars namespace is registered with expected subcommands', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const ghStars = program.commands.find((c: any) => c.name() === 'gh-stars');
  assert.ok(ghStars, 'gh-stars command should be registered');
  const names = ghStars.commands.map((c: any) => c.name()).sort();
  assert.deepEqual(names, ['categories', 'classify', 'domains', 'fetch-readmes', 'list', 'md', 'path', 'search', 'show', 'stats', 'status', 'sync']);
});

test('ft gh-stars path prints starsDataDir()', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(os.tmpdir(), 'ft-stars-cli-test');
  delete process.env.FT_STARS_DATA_DIR;
  delete process.env.FSTAR_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const { starsDataDir } = await import('../src/stars-paths.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'gh-stars', 'path']);
    assert.ok(output.includes(starsDataDir()), `expected output to include ${starsDataDir()}`);
  } finally {
    console.log = origLog;
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});

test('ft gh-stars classify is registered and shows LLM-oriented help text', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const ghStars = program.commands.find((c: any) => c.name() === 'gh-stars');
  assert.ok(ghStars, 'gh-stars command should be registered');
  const classify = ghStars.commands.find((c: any) => c.name() === 'classify');
  assert.ok(classify, 'gh-stars classify command should be registered');
  assert.match(classify.description(), /LLM/i);
});

test('ft gh-stars classify prints a helpful message when no Stars data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-cli-empty-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_STARS_DATA_DIR;
  delete process.env.FSTAR_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'gh-stars', 'classify']);
    assert.match(output, /No GitHub stars synced yet/i);
    assert.match(output, /ft gh-stars sync/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});

test('ft gh-stars status reports sync metadata and indexed repo counts when Stars data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-cli-status-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(tmpRoot, 'root');
  process.env.FT_STARS_DATA_DIR = path.join(tmpRoot, 'stars');
  delete process.env.FSTAR_DATA_DIR;

  let output = '';
  const origLog = console.log;

  try {
    const { ensureStarsDataDir, starsCachePath, starsMetaPath } = await import('../src/stars-paths.js');
    const { buildStarsIndex } = await import('../src/stars-db.js');
    ensureStarsDataDir();
    fs.writeFileSync(starsCachePath(), `${JSON.stringify(BASE_STAR)}\n`, 'utf8');
    fs.writeFileSync(starsMetaPath(), JSON.stringify({
      lastSyncedAt: '2026-04-12T00:10:00.000Z',
      totalFromApi: 1,
      added: 1,
      updated: 0,
      unstarred: 0,
    }), 'utf8');
    await buildStarsIndex();

    const { buildCli } = await import('../src/cli.js');
    const program = buildCli();
    console.log = (...args: any[]) => {
      output += `${args.join(' ')}\n`;
    };

    await program.parseAsync(['node', 'ft', 'gh-stars', 'status']);
    assert.match(output, /Data dir:\s+.*stars/i);
    assert.match(output, /Cache file:\s+.*stars\.jsonl/i);
    assert.match(output, /Search index:\s+.*stars\.db/i);
    assert.match(output, /Markdown dir:\s+.*stars[\\/]md/i);
    assert.match(output, /Last sync:\s+2026-04-12/i);
    assert.match(output, /Last sync totals:\s+api=1 added=1 updated=0 unstarred=0/i);
    assert.match(output, /Indexed repos:\s+1 active \(1 classified, 1 with README\)/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});

test('ft gh-stars status reports missing gh as not installed', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-cli-status-missing-gh-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const oldPath = process.env.PATH;
  process.env.FT_DATA_DIR = path.join(tmpRoot, 'root');
  process.env.FT_STARS_DATA_DIR = path.join(tmpRoot, 'stars');
  delete process.env.FSTAR_DATA_DIR;
  process.env.PATH = '';

  let output = '';
  const origLog = console.log;

  try {
    const { buildCli } = await import('../src/cli.js');
    const program = buildCli();
    console.log = (...args: any[]) => {
      output += `${args.join(' ')}\n`;
    };

    await program.parseAsync(['node', 'ft', 'gh-stars', 'status']);
    assert.match(output, /gh auth:\s+not installed/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
    restoreEnv('PATH', oldPath);
  }
});
