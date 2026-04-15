import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BookmarkRecord } from '../src/web-db.js';
import { mergeWebBookmarkRecordsForTest, syncWebBookmarks } from '../src/web-sync.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_WEB_DATA_DIR' | 'FB_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function baseRecord(overrides: Partial<BookmarkRecord> = {}): BookmarkRecord {
  return {
    id: 'abc123',
    url: 'https://example.com/post',
    canonicalUrl: 'https://example.com/post',
    host: 'example.com',
    title: 'Example',
    source: 'chrome',
    chromeId: '1',
    firefoxId: null,
    folderPath: 'Bookmarks Bar|Dev',
    chromeFolderPath: 'Bookmarks Bar|Dev',
    firefoxFolderPath: null,
    dateAdded: '2026-01-01T00:00:00.000Z',
    lastSyncedAt: '2026-04-12T00:00:00.000Z',
    fetchedAt: null,
    fetchedStatus: null,
    fetchedTitle: null,
    fetchedText: null,
    fetchedBytes: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    waybackUrl: null,
    waybackStatus: null,
    waybackSnapshotDate: null,
    ...overrides,
  };
}

function makeChromeFixture(filePath: string): void {
  const payload = {
    roots: {
      bookmark_bar: {
        type: 'folder',
        id: 'bar',
        name: 'bar',
        children: [
          {
            type: 'folder',
            id: 'folder-1',
            name: 'Dev',
            children: [
              {
                type: 'url',
                id: '100',
                name: 'Example Article',
                url: 'https://www.example.com/post/?utm_source=test',
                date_added: '13217472000000000',
              },
            ],
          },
        ],
      },
    },
  };
  fs.writeFileSync(filePath, JSON.stringify(payload), 'utf8');
}

async function makeFirefoxProfile(profileDir: string): Promise<void> {
  const { createDb, saveDb } = await import('../src/db.js');
  fs.mkdirSync(profileDir, { recursive: true });
  const db = await createDb();
  try {
    db.run(`
      CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT);
      CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, fk INTEGER, type INTEGER, parent INTEGER, title TEXT, dateAdded INTEGER);
    `);
    db.run(`INSERT INTO moz_bookmarks (id, type, parent, title, dateAdded) VALUES
      (1, 2, 0, '', 0),
      (2, 2, 1, 'menu', 0),
      (3, 2, 1, 'toolbar', 0),
      (4, 2, 1, 'tags', 0),
      (5, 2, 1, 'other', 0),
      (10, 2, 2, 'Research', 0)
    `);
    db.run(`INSERT INTO moz_places (id, url) VALUES (100, 'https://example.com/post')`);
    db.run(`INSERT INTO moz_bookmarks (id, fk, type, parent, title, dateAdded) VALUES (200, 100, 1, 10, 'Example Article Firefox', 1704067200000000)`);
    saveDb(db, path.join(profileDir, 'places.sqlite'));
  } finally {
    db.close();
  }
}

test('mergeWebBookmarkRecordsForTest combines duplicate canonical URLs from Chrome + Firefox', () => {
  const merged = mergeWebBookmarkRecordsForTest(
    baseRecord(),
    baseRecord({
      source: 'firefox',
      chromeId: null,
      firefoxId: 42,
      folderPath: 'Bookmarks Menu|Research',
      chromeFolderPath: null,
      firefoxFolderPath: 'Bookmarks Menu|Research',
      dateAdded: '2025-12-31T00:00:00.000Z',
    })
  );

  assert.equal(merged.source, 'both');
  assert.equal(merged.chromeId, '1');
  assert.equal(merged.firefoxId, 42);
  assert.equal(merged.chromeFolderPath, 'Bookmarks Bar|Dev');
  assert.equal(merged.firefoxFolderPath, 'Bookmarks Menu|Research');
  assert.equal(merged.folderPath, 'Bookmarks Bar|Dev');
  assert.equal(merged.dateAdded, '2025-12-31T00:00:00.000Z');
});

test('syncWebBookmarks writes merged JSONL cache and builds db', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-sync-'));
  const chromeFile = path.join(tmpRoot, 'Bookmarks');
  const firefoxProfile = path.join(tmpRoot, 'firefox.default');
  const oldRoot = process.env.FT_DATA_DIR;
  const oldWeb = process.env.FT_WEB_DATA_DIR;
  const oldLegacy = process.env.FB_DATA_DIR;

  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_WEB_DATA_DIR;
  delete process.env.FB_DATA_DIR;

  makeChromeFixture(chromeFile);
  await makeFirefoxProfile(firefoxProfile);

  try {
    const { bookmarksCachePath, bookmarksIndexPath } = await import('../src/web-paths.js');
    const result = await syncWebBookmarks({ chromeBookmarksFile: chromeFile, firefoxProfilePath: firefoxProfile });
    assert.equal(result.chromeCount, 1);
    assert.equal(result.firefoxCount, 1);
    assert.equal(result.mergedCount, 1);
    assert.equal(result.dedupedFromBoth, 1);
    assert.equal(result.recordsIndexed, 1);
    assert.equal(result.cachePath, bookmarksCachePath());
    assert.equal(result.dbPath, bookmarksIndexPath());

    const lines = fs.readFileSync(bookmarksCachePath(), 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]) as BookmarkRecord;
    assert.equal(record.source, 'both');
    assert.equal(record.chromeFolderPath, 'Bookmarks Bar|Dev');
    assert.equal(record.firefoxFolderPath, 'Bookmarks Menu|Research');
    assert.equal(fs.existsSync(bookmarksIndexPath()), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_WEB_DATA_DIR', oldWeb);
    restoreEnv('FB_DATA_DIR', oldLegacy);
  }
});
