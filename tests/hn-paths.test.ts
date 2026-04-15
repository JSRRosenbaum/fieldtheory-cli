import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_HN_DATA_DIR' | 'FHN_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('hnDataDir defaults under FT_DATA_DIR/hn', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  process.env.FT_DATA_DIR = root;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  try {
    const { hnDataDir, storiesCachePath, storiesIndexPath, hnMdDir } = await import('../src/hn-paths.js');
    assert.equal(hnDataDir(), path.join(root, 'hn'));
    assert.equal(storiesCachePath(), path.join(root, 'hn', 'stories.jsonl'));
    assert.equal(storiesIndexPath(), path.join(root, 'hn', 'stories.db'));
    assert.equal(hnMdDir(), path.join(root, 'hn', 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});

test('hnDataDir uses FT_HN_DATA_DIR override before legacy FHN_DATA_DIR', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  const overrideDir = path.join(os.tmpdir(), 'ft-hn-override');
  const legacyDir = path.join(os.tmpdir(), 'legacy-hn-dir');
  process.env.FT_DATA_DIR = root;
  process.env.FT_HN_DATA_DIR = overrideDir;
  process.env.FHN_DATA_DIR = legacyDir;

  try {
    const { hnDataDir, storiesCachePath, storiesIndexPath, hnMdDir } = await import('../src/hn-paths.js');
    assert.equal(hnDataDir(), overrideDir);
    assert.equal(storiesCachePath(), path.join(overrideDir, 'stories.jsonl'));
    assert.equal(storiesIndexPath(), path.join(overrideDir, 'stories.db'));
    assert.equal(hnMdDir(), path.join(overrideDir, 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});

test('hnDataDir falls back to legacy FHN_DATA_DIR when FT_HN_DATA_DIR is unset', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  const legacyDir = path.join(os.tmpdir(), 'legacy-hn-dir');
  process.env.FT_DATA_DIR = root;
  delete process.env.FT_HN_DATA_DIR;
  process.env.FHN_DATA_DIR = legacyDir;

  try {
    const { hnDataDir, storiesCachePath, storiesIndexPath, hnMdDir } = await import('../src/hn-paths.js');
    assert.equal(hnDataDir(), legacyDir);
    assert.equal(storiesCachePath(), path.join(legacyDir, 'stories.jsonl'));
    assert.equal(storiesIndexPath(), path.join(legacyDir, 'stories.db'));
    assert.equal(hnMdDir(), path.join(legacyDir, 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});

test('hnDataDir ignores empty-string overrides', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  process.env.FT_DATA_DIR = root;
  process.env.FT_HN_DATA_DIR = '';
  process.env.FHN_DATA_DIR = '';

  try {
    const { hnDataDir, storiesCachePath, storiesIndexPath, hnMdDir } = await import('../src/hn-paths.js');
    assert.equal(hnDataDir(), path.join(root, 'hn'));
    assert.equal(storiesCachePath(), path.join(root, 'hn', 'stories.jsonl'));
    assert.equal(storiesIndexPath(), path.join(root, 'hn', 'stories.db'));
    assert.equal(hnMdDir(), path.join(root, 'hn', 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});

test('ensureHnDataDir creates the HN data directory', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-paths-'));
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  try {
    const { ensureHnDataDir, hnDataDir } = await import('../src/hn-paths.js');
    const dir = hnDataDir();

    assert.equal(fs.existsSync(dir), false);
    assert.equal(ensureHnDataDir(), dir);
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.statSync(dir).isDirectory(), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});
