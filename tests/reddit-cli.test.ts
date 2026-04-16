import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_REDDIT_DATA_DIR' | 'FREDDIT_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('ft reddit namespace is registered with expected subcommands', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const reddit = program.commands.find((c: any) => c.name() === 'reddit');
  assert.ok(reddit, 'reddit command should be registered');

  const names = reddit.commands.map((c: any) => c.name()).sort();
  assert.deepEqual(names, ['categories', 'classify', 'domains', 'list', 'md', 'path', 'search', 'stats', 'status', 'sync']);
});

test('ft reddit sync help explains Firefox auto-detect, explicit cookies, and profile override', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const reddit = program.commands.find((c: any) => c.name() === 'reddit');
  assert.ok(reddit, 'reddit command should be registered');
  const sync = reddit.commands.find((c: any) => c.name() === 'sync');
  assert.ok(sync, 'reddit sync command should be registered');

  let output = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  (process.stdout.write as any) = (chunk: any) => {
    output += String(chunk);
    return true;
  };

  try {
    sync.outputHelp();
  } finally {
    (process.stdout.write as any) = origWrite;
  }

  assert.match(output, /reads your Reddit session from Firefox cookies/i);
  assert.match(output, /--firefox-profile-dir/i);
  assert.match(output, /pass cookies explicitly/i);
  assert.match(output, /reddit_session/i);
});

test('ft reddit path prints redditDataDir()', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldReddit = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(os.tmpdir(), 'ft-reddit-cli-test');
  delete process.env.FT_REDDIT_DATA_DIR;
  delete process.env.FREDDIT_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const { redditDataDir } = await import('../src/reddit-paths.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'reddit', 'path']);
    assert.ok(output.includes(redditDataDir()), `expected output to include ${redditDataDir()}`);
  } finally {
    console.log = origLog;
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldReddit);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
  }
});

test('ft reddit status reports paths, sync metadata, and auth expectations when Reddit data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-cli-status-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldReddit = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(tmpRoot, 'root');
  process.env.FT_REDDIT_DATA_DIR = path.join(tmpRoot, 'reddit');
  delete process.env.FREDDIT_DATA_DIR;

  let output = '';
  const origLog = console.log;

  try {
    const { ensureRedditDataDir, redditSavedItemsCachePath, redditSavedItemsMetaPath } = await import('../src/reddit-paths.js');
    const { buildRedditIndex } = await import('../src/reddit-db.js');
    ensureRedditDataDir();
    fs.writeFileSync(redditSavedItemsCachePath(), `${JSON.stringify({
      id: 't3_abc123',
      kind: 'post',
      permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
      url: 'https://example.com/post',
      title: 'Example Post',
      text: 'hello world',
      author: 'alice',
      subreddit: 'programming',
      score: 42,
      savedAt: '2026-04-12T05:00:00.000Z',
      host: 'example.com',
      fetchedText: null,
      fetchedStatus: null,
      categories: 'tool',
      primaryCategory: 'tool',
      domains: null,
      primaryDomain: null,
      lastSyncedAt: '2026-04-12T00:10:00.000Z',
    })}\n`, 'utf8');
    fs.writeFileSync(redditSavedItemsMetaPath(), JSON.stringify({
      lastSyncedAt: '2026-04-12T00:10:00.000Z',
      totalSavedItems: 1,
      indexed: 1,
      authMethod: 'firefox',
      firefoxProfileDir: '/tmp/firefox-profile',
      maxPages: 10,
    }), 'utf8');
    await buildRedditIndex();

    const { buildCli } = await import('../src/cli.js');
    const program = buildCli();
    console.log = (...args: any[]) => {
      output += `${args.join(' ')}\n`;
    };

    await program.parseAsync(['node', 'ft', 'reddit', 'status']);
    assert.match(output, /Data dir:\s+.*reddit/i);
    assert.match(output, /Cache file:\s+.*saved-items\.jsonl/i);
    assert.match(output, /Search index:\s+.*saved-items\.db/i);
    assert.match(output, /Metadata:\s+.*saved-items-meta\.json/i);
    assert.match(output, /Last sync:\s+2026-04-12/i);
    assert.match(output, /Last sync totals:\s+saved=1 indexed=1 pages=10/i);
    assert.match(output, /Saved items:\s+1 \(1 classified\)/i);
    assert.match(output, /Auth:\s+expects Firefox session by default/i);
    assert.match(output, /Profile:\s+\/tmp\/firefox-profile/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldReddit);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
  }
});

test('ft reddit classify is registered and shows LLM-oriented help text', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const reddit = program.commands.find((c: any) => c.name() === 'reddit');
  assert.ok(reddit, 'reddit command should be registered');
  const classify = reddit.commands.find((c: any) => c.name() === 'classify');
  assert.ok(classify, 'reddit classify command should be registered');
  assert.match(classify.description(), /LLM/i);
});

test('ft reddit classify prints a helpful message when no Reddit data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-cli-empty-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldReddit = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_REDDIT_DATA_DIR;
  delete process.env.FREDDIT_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'reddit', 'classify']);
    assert.match(output, /No Reddit saved items synced yet/i);
    assert.match(output, /ft reddit sync/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldReddit);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
  }
});
