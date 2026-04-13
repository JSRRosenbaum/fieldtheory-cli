import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual(names, ['categories', 'classify', 'domains', 'list', 'md', 'path', 'search', 'stats', 'sync']);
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
