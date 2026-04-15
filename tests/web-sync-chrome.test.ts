import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findChromeBookmarksFile, syncChromeBookmarks } from '../src/web-sync-chrome.js';

function makeChromeFixture(filePath: string): void {
  const payload = {
    roots: {
      bookmark_bar: {
        type: 'folder',
        id: 'bar',
        name: 'ignored root name',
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
      other: {
        type: 'folder',
        id: 'other',
        name: 'ignored other root',
        children: [
          {
            type: 'url',
            id: '200',
            name: 'Other Bookmark',
            url: 'https://docs.example.org/guide/',
            date_added: '13217472010000000',
          },
        ],
      },
    },
  };
  fs.writeFileSync(filePath, JSON.stringify(payload), 'utf8');
}

test('findChromeBookmarksFile honors explicit path success/failure', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-chrome-'));
  const fixture = path.join(tmpDir, 'Bookmarks');
  makeChromeFixture(fixture);

  try {
    assert.equal(findChromeBookmarksFile(fixture), fixture);
    assert.equal(findChromeBookmarksFile(path.join(tmpDir, 'missing.json')), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('syncChromeBookmarks parses Bookmarks JSON into normalized records with root names', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-chrome-sync-'));
  const fixture = path.join(tmpDir, 'Bookmarks');
  makeChromeFixture(fixture);

  try {
    const result = syncChromeBookmarks(fixture);
    assert.equal(result.bookmarksFile, fixture);
    assert.equal(result.records.length, 2);

    const first = result.records.find((record) => record.chromeId === '100');
    assert.ok(first);
    assert.equal(first.source, 'chrome');
    assert.equal(first.host, 'example.com');
    assert.equal(first.canonicalUrl, 'https://example.com/post');
    assert.equal(first.folderPath, 'Bookmarks Bar|Dev');
    assert.equal(first.chromeFolderPath, 'Bookmarks Bar|Dev');
    assert.match(first.dateAdded ?? '', /^2019-/);

    const second = result.records.find((record) => record.chromeId === '200');
    assert.ok(second);
    assert.equal(second.folderPath, 'Other Bookmarks');
    assert.equal(second.host, 'docs.example.org');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
