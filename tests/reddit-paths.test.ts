import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_REDDIT_DATA_DIR' | 'FREDDIT_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('redditDataDir prefers FT_REDDIT_DATA_DIR over legacy FREDDIT_DATA_DIR', async () => {
  const tmpFt = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-data-'));
  const tmpLegacy = fs.mkdtempSync(path.join(os.tmpdir(), 'freddit-data-'));
  const oldFt = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  const oldRoot = process.env.FT_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  process.env.FT_REDDIT_DATA_DIR = tmpFt;
  process.env.FREDDIT_DATA_DIR = tmpLegacy;

  try {
    const { redditDataDir } = await import('../src/reddit-paths.js');
    assert.equal(redditDataDir(), tmpFt);
  } finally {
    restoreEnv('FT_REDDIT_DATA_DIR', oldFt);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
    restoreEnv('FT_DATA_DIR', oldRoot);
    fs.rmSync(tmpFt, { recursive: true, force: true });
    fs.rmSync(tmpLegacy, { recursive: true, force: true });
  }
});

test('reddit paths ignore empty-string overrides', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldFt = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  process.env.FT_REDDIT_DATA_DIR = '';
  process.env.FREDDIT_DATA_DIR = '';

  try {
    const { redditDataDir, redditSavedItemsCachePath, redditSavedItemsIndexPath, redditMdDir } = await import('../src/reddit-paths.js');
    assert.equal(redditDataDir(), '/tmp/ft-root/reddit');
    assert.equal(redditSavedItemsCachePath(), '/tmp/ft-root/reddit/saved-items.jsonl');
    assert.equal(redditSavedItemsIndexPath(), '/tmp/ft-root/reddit/saved-items.db');
    assert.equal(redditMdDir(), '/tmp/ft-root/reddit/md');
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldFt);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
  }
});


test('reddit paths default under the main FT data dir', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldFt = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  delete process.env.FT_REDDIT_DATA_DIR;
  delete process.env.FREDDIT_DATA_DIR;

  try {
    const { redditDataDir, redditSavedItemsCachePath, redditSavedItemsIndexPath, redditMdDir } = await import('../src/reddit-paths.js');
    assert.equal(redditDataDir(), '/tmp/ft-root/reddit');
    assert.equal(redditSavedItemsCachePath(), '/tmp/ft-root/reddit/saved-items.jsonl');
    assert.equal(redditSavedItemsIndexPath(), '/tmp/ft-root/reddit/saved-items.db');
    assert.equal(redditMdDir(), '/tmp/ft-root/reddit/md');
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldFt);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
  }
});

test('redditIsFirstRun reflects cache existence', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-first-run-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldFt = process.env.FT_REDDIT_DATA_DIR;
  const oldLegacy = process.env.FREDDIT_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_REDDIT_DATA_DIR;
  delete process.env.FREDDIT_DATA_DIR;

  try {
    const { ensureRedditDataDir, redditSavedItemsCachePath, redditIsFirstRun } = await import('../src/reddit-paths.js');
    ensureRedditDataDir();
    assert.equal(redditIsFirstRun(), true);
    fs.writeFileSync(redditSavedItemsCachePath(), '', 'utf8');
    assert.equal(redditIsFirstRun(), false);
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_REDDIT_DATA_DIR', oldFt);
    restoreEnv('FREDDIT_DATA_DIR', oldLegacy);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
