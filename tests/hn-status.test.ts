import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeJsonLines } from '../src/fs.js';
import { formatHnStatus, getHnStatusView } from '../src/hn-status.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_HN_DATA_DIR' | 'FHN_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('formatHnStatus produces a multi-source style summary with auth caveats', () => {
  const text = formatHnStatus({
    storyCount: 12,
    favoriteStoryCount: 10,
    upvotedStoryCount: 4,
    overlappingStoryCount: 2,
    lastSync: '2026-04-14T12:34:56Z',
    dataDir: '/tmp/ft/hn',
    cachePath: '/tmp/ft/hn/stories.jsonl',
    cacheExists: true,
    indexPath: '/tmp/ft/hn/stories.db',
    indexExists: true,
  });

  assert.match(text, /^Hacker News/);
  assert.match(text, /stories:\s+12/);
  assert.match(text, /favorites:\s+10/);
  assert.match(text, /upvoted:\s+4/);
  assert.match(text, /overlap:\s+2/);
  assert.match(text, /last sync:\s+2026-04-14T12:34:56Z/);
  assert.match(text, /data dir:\s+\/tmp\/ft\/hn/);
  assert.match(text, /cache:\s+present \(\/tmp\/ft\/hn\/stories\.jsonl\)/);
  assert.match(text, /index:\s+present \(\/tmp\/ft\/hn\/stories\.db\)/);
  assert.match(text, /favorites are public; upvoted sync is best-effort via Firefox cookie or --cookie/);
  assert.match(text, /pass --firefox-profile-dir if Firefox uses a non-default profile/);
});

test('getHnStatusView summarizes cache records when HN data exists', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ft-hn-status-'));
  const oldRoot = process.env.FT_DATA_DIR;
  const oldHn = process.env.FT_HN_DATA_DIR;
  const oldLegacy = process.env.FHN_DATA_DIR;
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_HN_DATA_DIR;
  delete process.env.FHN_DATA_DIR;

  try {
    const hnDir = path.join(tmpRoot, 'hn');
    fs.mkdirSync(hnDir, { recursive: true });
    await writeJsonLines(path.join(hnDir, 'stories.jsonl'), [
      {
        id: '1',
        hnUrl: 'https://news.ycombinator.com/item?id=1',
        url: 'https://example.com/1',
        title: 'Favorite only',
        author: 'alice',
        score: 1,
        comments: 0,
        time: '2026-04-10T00:00:00.000Z',
        source: 'favorites',
        host: 'example.com',
        fetchedText: null,
        fetchedStatus: null,
        categories: null,
        primaryCategory: null,
        domains: null,
        primaryDomain: null,
        lastSyncedAt: '2026-04-10T10:00:00.000Z',
      },
      {
        id: '2',
        hnUrl: 'https://news.ycombinator.com/item?id=2',
        url: 'https://example.com/2',
        title: 'Both',
        author: 'bob',
        score: 2,
        comments: 0,
        time: '2026-04-11T00:00:00.000Z',
        source: 'both',
        host: 'example.com',
        fetchedText: null,
        fetchedStatus: null,
        categories: null,
        primaryCategory: null,
        domains: null,
        primaryDomain: null,
        lastSyncedAt: '2026-04-11T10:00:00.000Z',
      },
      {
        id: '3',
        hnUrl: 'https://news.ycombinator.com/item?id=3',
        url: 'https://example.com/3',
        title: 'Upvoted only',
        author: 'carol',
        score: 3,
        comments: 0,
        time: '2026-04-12T00:00:00.000Z',
        source: 'upvoted',
        host: 'example.com',
        fetchedText: null,
        fetchedStatus: null,
        categories: null,
        primaryCategory: null,
        domains: null,
        primaryDomain: null,
        lastSyncedAt: '2026-04-12T10:00:00.000Z',
      },
    ]);

    const view = await getHnStatusView();
    assert.equal(view.storyCount, 3);
    assert.equal(view.favoriteStoryCount, 2);
    assert.equal(view.upvotedStoryCount, 2);
    assert.equal(view.overlappingStoryCount, 1);
    assert.equal(view.lastSync, '2026-04-12T10:00:00.000Z');
    assert.equal(view.cacheExists, true);
    assert.equal(view.indexExists, false);
    assert.equal(view.dataDir, hnDir);
  } finally {
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_HN_DATA_DIR', oldHn);
    restoreEnv('FHN_DATA_DIR', oldLegacy);
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
