import test from 'node:test';
import assert from 'node:assert/strict';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_WEB_DATA_DIR' | 'FB_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('webDataDir defaults under FT_DATA_DIR/web', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  delete process.env.FT_WEB_DATA_DIR;
  delete process.env.FB_DATA_DIR;

  try {
    const { webDataDir, bookmarksCachePath, bookmarksIndexPath, bookmarksMetaPath, webMdDir, fetchedPagesDir } = await import('../src/web-paths.js');
    assert.equal(webDataDir(), '/tmp/ft-root/web');
    assert.equal(bookmarksCachePath(), '/tmp/ft-root/web/bookmarks.jsonl');
    assert.equal(bookmarksMetaPath(), '/tmp/ft-root/web/bookmarks-meta.json');
    assert.equal(bookmarksIndexPath(), '/tmp/ft-root/web/bookmarks.db');
    assert.equal(webMdDir(), '/tmp/ft-root/web/md');
    assert.equal(fetchedPagesDir(), '/tmp/ft-root/web/pages');
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});

test('webDataDir honors FT_WEB_DATA_DIR before legacy FB_DATA_DIR', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  process.env.FT_WEB_DATA_DIR = '/tmp/custom-web';
  process.env.FB_DATA_DIR = '/tmp/legacy-web';

  try {
    const { webDataDir } = await import('../src/web-paths.js');
    assert.equal(webDataDir(), '/tmp/custom-web');
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});

test('webDataDir falls back to legacy FB_DATA_DIR when FT_WEB_DATA_DIR is unset', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;
  process.env.FT_DATA_DIR = '/tmp/ft-root';
  delete process.env.FT_WEB_DATA_DIR;
  process.env.FB_DATA_DIR = '/tmp/legacy-web';

  try {
    const { webDataDir } = await import('../src/web-paths.js');
    assert.equal(webDataDir(), '/tmp/legacy-web');
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});
