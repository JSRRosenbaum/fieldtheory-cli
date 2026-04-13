import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_STARS_DATA_DIR' | 'FSTAR_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('starsDataDir defaults under FT_DATA_DIR/stars', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  delete process.env.FT_STARS_DATA_DIR;
  delete process.env.FSTAR_DATA_DIR;

  try {
    const { starsDataDir, starsCachePath, starsIndexPath, starsMetaPath } = await import('../src/stars-paths.js');
    assert.equal(starsDataDir(), '/tmp/ft-root/stars');
    assert.equal(starsCachePath(), '/tmp/ft-root/stars/stars.jsonl');
    assert.equal(starsIndexPath(), '/tmp/ft-root/stars/stars.db');
    assert.equal(starsMetaPath(), '/tmp/ft-root/stars/stars-meta.json');
  } finally {
    process.env.FT_DATA_DIR = oldRoot;
    process.env.FT_STARS_DATA_DIR = oldStars;
    process.env.FSTAR_DATA_DIR = oldLegacy;
  }
});

test('starsDataDir uses FT_STARS_DATA_DIR override before legacy FSTAR_DATA_DIR', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  const overrideDir = path.join(os.tmpdir(), 'ft-stars-override');
  const legacyDir = path.join(os.tmpdir(), 'legacy-stars-dir');
  process.env.FT_DATA_DIR = root;
  process.env.FT_STARS_DATA_DIR = overrideDir;
  process.env.FSTAR_DATA_DIR = legacyDir;

  try {
    const { starsDataDir, starsCachePath, starsIndexPath, starsMetaPath, starsMdDir } = await import('../src/stars-paths.js');
    assert.equal(starsDataDir(), overrideDir);
    assert.equal(starsCachePath(), path.join(overrideDir, 'stars.jsonl'));
    assert.equal(starsIndexPath(), path.join(overrideDir, 'stars.db'));
    assert.equal(starsMetaPath(), path.join(overrideDir, 'stars-meta.json'));
    assert.equal(starsMdDir(), path.join(overrideDir, 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});

test('starsDataDir falls back to legacy FSTAR_DATA_DIR when FT_STARS_DATA_DIR is unset', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  const legacyDir = path.join(os.tmpdir(), 'legacy-stars-dir');
  process.env.FT_DATA_DIR = root;
  delete process.env.FT_STARS_DATA_DIR;
  process.env.FSTAR_DATA_DIR = legacyDir;

  try {
    const { starsDataDir, starsCachePath, starsIndexPath, starsMetaPath, starsMdDir } = await import('../src/stars-paths.js');
    assert.equal(starsDataDir(), legacyDir);
    assert.equal(starsCachePath(), path.join(legacyDir, 'stars.jsonl'));
    assert.equal(starsIndexPath(), path.join(legacyDir, 'stars.db'));
    assert.equal(starsMetaPath(), path.join(legacyDir, 'stars-meta.json'));
    assert.equal(starsMdDir(), path.join(legacyDir, 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});

test('starsDataDir ignores empty-string overrides', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const root = path.join(os.tmpdir(), 'ft-root');
  process.env.FT_DATA_DIR = root;
  process.env.FT_STARS_DATA_DIR = '';
  process.env.FSTAR_DATA_DIR = '';

  try {
    const { starsDataDir, starsCachePath, starsIndexPath, starsMetaPath, starsMdDir } = await import('../src/stars-paths.js');
    assert.equal(starsDataDir(), path.join(root, 'stars'));
    assert.equal(starsCachePath(), path.join(root, 'stars', 'stars.jsonl'));
    assert.equal(starsIndexPath(), path.join(root, 'stars', 'stars.db'));
    assert.equal(starsMetaPath(), path.join(root, 'stars', 'stars-meta.json'));
    assert.equal(starsMdDir(), path.join(root, 'stars', 'md'));
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});

test('ensureStarsDataDir creates the Stars data directory', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-paths-'));
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_STARS_DATA_DIR;
  delete process.env.FSTAR_DATA_DIR;

  try {
    const { ensureStarsDataDir, starsDataDir } = await import('../src/stars-paths.js');
    const dir = starsDataDir();

    assert.equal(fs.existsSync(dir), false);
    assert.equal(ensureStarsDataDir(), dir);
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.statSync(dir).isDirectory(), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
});
