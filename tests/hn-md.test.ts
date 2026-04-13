import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHnMdForTest, exportHnMd } from '../src/hn-md-export.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_HN_DATA_DIR' | 'FHN_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('buildHnMdForTest includes HN metadata and title', () => {
  const md = buildHnMdForTest({
    id: '1',
    hn_url: 'https://news.ycombinator.com/item?id=1',
    url: 'https://example.com/post',
    title: 'Example Story',
    author: 'alice',
    score: 42,
    comments: 10,
    time: '2026-04-12T00:00:00.000Z',
    host: 'example.com',
    primary_category: 'article',
    primary_domain: 'web-dev'
  });
  assert.match(md, /source: hn_story|source: fhn_story/);
  assert.match(md, /# Example Story/);
  assert.match(md, /HN Discussion:/);
});

test('exportHnMd defaults outputDir to hnMdDir()', async () => {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-md-'));
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  try {
    const { hnMdDir } = await import('../src/hn-paths.js');
    const result = await exportHnMd();
    assert.equal(result.outputDir, hnMdDir());
    assert.equal(result.exported, 0);
    assert.equal(result.skipped, 0);
    assert.equal(fs.existsSync(result.outputDir), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
  }
});
