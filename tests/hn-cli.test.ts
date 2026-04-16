import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_HN_DATA_DIR' | 'FHN_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('ft hn namespace is registered with expected subcommands', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const hn = program.commands.find((c: any) => c.name() === 'hn');
  assert.ok(hn, 'hn command should be registered');
  const names = hn.commands.map((c: any) => c.name()).sort();
  assert.deepEqual(names, ['categories', 'classify', 'domains', 'list', 'md', 'path', 'search', 'stats', 'status', 'sync']);
});

test('ft hn path prints hnDataDir()', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  process.env.FT_DATA_DIR = path.join(os.tmpdir(), 'ft-hn-cli-test');
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const { hnDataDir } = await import('../src/hn-paths.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'hn', 'path']);
    assert.ok(output.includes(hnDataDir()), `expected output to include ${hnDataDir()}`);
  } finally {
    console.log = origLog;
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});

test('ft hn classify is registered and shows LLM-oriented help text', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const hn = program.commands.find((c: any) => c.name() === 'hn');
  assert.ok(hn, 'hn command should be registered');
  const classify = hn.commands.find((c: any) => c.name() === 'classify');
  assert.ok(classify, 'hn classify command should be registered');
  assert.match(classify.description(), /LLM/i);
});

test('ft hn classify prints a helpful message when no HN data exists', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-cli-empty-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'hn', 'classify']);
    assert.match(output, /No Hacker News stories synced yet/i);
    assert.match(output, /ft hn sync --username/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});

test('ft hn sync help explains public favorites, best-effort upvoted auth, and optional username inference', async () => {
  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  const hn = program.commands.find((c: any) => c.name() === 'hn');
  assert.ok(hn, 'hn command should be registered');
  const sync = hn.commands.find((c: any) => c.name() === 'sync');
  assert.ok(sync, 'hn sync command should be registered');

  const help = sync.helpInformation();
  assert.match(help, /favorites are public/i);
  assert.match(help, /best-effort/i);
  assert.match(help, /--cookie/);
  assert.match(help, /--firefox-profile-dir/);
  assert.doesNotMatch(help, /required option '-u, --username <id>'/i);
  assert.match(help, /Your HN username \(optional when Firefox HN/i);
  assert.match(help, /session can be inferred\)/i);
});

test('ft hn status prints a useful summary even before first sync', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-status-empty-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  const { buildCli } = await import('../src/cli.js');
  const program = buildCli();
  let output = '';
  const origLog = console.log;
  console.log = (...args: any[]) => {
    output += `${args.join(' ')}\n`;
  };

  try {
    await program.parseAsync(['node', 'ft', 'hn', 'status']);
    assert.match(output, /^Hacker News/m);
    assert.match(output, /stories: 0/);
    assert.match(output, /last sync: never/);
    assert.match(output, /cache: missing/);
    assert.match(output, /index: missing/);
    assert.match(output, /favorites are public; upvoted sync is best-effort/i);
  } finally {
    console.log = origLog;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});
