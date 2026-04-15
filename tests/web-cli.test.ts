import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WEB_FIXTURE = {
  id: 'bookmark-1',
  url: 'https://example.com/article',
  canonicalUrl: 'https://example.com/article',
  host: 'example.com',
  title: 'Example Article',
  source: 'chrome',
  chromeId: 'chrome-1',
  firefoxId: null,
  folderPath: 'Bookmarks Bar|Reading',
  chromeFolderPath: 'Bookmarks Bar|Reading',
  firefoxFolderPath: null,
  dateAdded: '2024-01-01T00:00:00.000Z',
  lastSyncedAt: '2026-04-12T00:00:00.000Z',
  fetchedAt: '2026-04-12T00:01:00.000Z',
  fetchedStatus: 'ok',
  fetchedTitle: 'Example Article',
  fetchedText: 'Distributed systems article text',
  fetchedBytes: 256,
  categories: 'article',
  primaryCategory: 'article',
  domains: 'systems',
  primaryDomain: 'systems',
  waybackUrl: null,
  waybackStatus: null,
  waybackSnapshotDate: null,
};

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_WEB_DATA_DIR' | 'FB_DATA_DIR' | 'PATH', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('ft web namespace is registered with expected Layer A + B subcommands', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const web = program.commands.find((c: any) => c.name() === 'web');
  assert.ok(web, 'web command should be registered');
  const names = web.commands.map((c: any) => c.name()).sort();
  assert.deepEqual(names, [
    'categories',
    'classify',
    'classify-domains',
    'domains',
    'export',
    'fetch-pages',
    'fetch-wayback',
    'list',
    'md',
    'path',
    'prune',
    'sample',
    'search',
    'show',
    'simplify',
    'stats',
    'status',
    'sync',
  ]);
});

test('ft web path prints webDataDir()', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(os.tmpdir(), 'ft-web-cli-test');
  delete process.env.FT_WEB_DATA_DIR;
  delete process.env.FB_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const { webDataDir } = await import('../src/web-paths.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'web', 'path']);
    assert.ok(output.includes(webDataDir()), `expected output to include ${webDataDir()}`);
  } finally {
    console.log = origLog;
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});

test('ft web classify is registered and shows LLM-oriented help text', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const web = program.commands.find((c: any) => c.name() === 'web');
  assert.ok(web, 'web command should be registered');
  const classify = web.commands.find((c: any) => c.name() === 'classify');
  assert.ok(classify, 'web classify command should be registered');
  assert.match(classify.description(), /LLM/i);
});

test('ft web classify prints a helpful message when no Web data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-cli-empty-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_WEB_DATA_DIR;
  delete process.env.FB_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'web', 'classify']);
    assert.match(output, /No browser bookmarks synced yet/i);
    assert.match(output, /ft web sync/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});

test('ft web status reports sync metadata and indexed bookmark counts when Web data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-cli-status-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(tmpRoot, 'root');
  process.env.FT_WEB_DATA_DIR = path.join(tmpRoot, 'web');
  delete process.env.FB_DATA_DIR;

  let output = '';
  const origLog = console.log;

  try {
    const { ensureWebDataDir, bookmarksCachePath, bookmarksMetaPath } = await import('../src/web-paths.js');
    const { buildWebIndex } = await import('../src/web-db.js');
    ensureWebDataDir();
    fs.writeFileSync(bookmarksCachePath(), `${JSON.stringify(WEB_FIXTURE)}\n`, 'utf8');
    fs.writeFileSync(bookmarksMetaPath(), JSON.stringify({
      lastSyncedAt: '2026-04-12T00:10:00.000Z',
      chromeCount: 1,
      firefoxCount: 0,
      mergedCount: 1,
      dedupedFromBoth: 0,
    }), 'utf8');
    await buildWebIndex();

    const { buildCli } = await import('../src/cli.js');
    const program = buildCli();
    console.log = (...args: any[]) => {
      output += `${args.join(' ')}\n`;
    };

    await program.parseAsync(['node', 'ft', 'web', 'status']);
    assert.match(output, /Data dir:\s+.*web/i);
    assert.match(output, /Cache file:\s+.*bookmarks\.jsonl/i);
    assert.match(output, /Search index:\s+.*bookmarks\.db/i);
    assert.match(output, /Markdown dir:\s+.*web[\\/]md/i);
    assert.match(output, /Last sync:\s+2026-04-12/i);
    assert.match(output, /Last sync totals:\s+chrome=1 firefox=0 merged=1 both=0/i);
    assert.match(output, /Indexed bookmarks:\s+1 \(1 classified, 1 fetched\)/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});

test('ft web status reports missing Lightpanda as optional, not installed', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-cli-status-missing-lightpanda-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  const oldPath = process.env.PATH;
  process.env.FT_DATA_DIR = path.join(tmpRoot, 'root');
  process.env.FT_WEB_DATA_DIR = path.join(tmpRoot, 'web');
  delete process.env.FB_DATA_DIR;
  process.env.PATH = '';

  let output = '';
  const origLog = console.log;

  try {
    const { buildCli } = await import('../src/cli.js');
    const program = buildCli();
    console.log = (...args: any[]) => {
      output += `${args.join(' ')}\n`;
    };

    await program.parseAsync(['node', 'ft', 'web', 'status']);
    assert.match(output, /Lightpanda:\s+optional, not installed/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
    restoreEnv('PATH', oldPath);
  }
});
