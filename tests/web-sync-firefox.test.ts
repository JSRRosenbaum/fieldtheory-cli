import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb, saveDb } from '../src/db.js';
import { findFirefoxBookmarkProfile, syncFirefoxBookmarks } from '../src/web-sync-firefox.js';

async function makeFirefoxProfile(profileDir: string): Promise<void> {
  fs.mkdirSync(profileDir, { recursive: true });
  const db = await createDb();
  try {
    db.run(`
      CREATE TABLE moz_places (
        id INTEGER PRIMARY KEY,
        url TEXT
      );
      CREATE TABLE moz_bookmarks (
        id INTEGER PRIMARY KEY,
        fk INTEGER,
        type INTEGER,
        parent INTEGER,
        title TEXT,
        dateAdded INTEGER
      );
    `);

    db.run(`INSERT INTO moz_bookmarks (id, type, parent, title, dateAdded) VALUES
      (1, 2, 0, '', 0),
      (2, 2, 1, 'menu', 0),
      (3, 2, 1, 'toolbar', 0),
      (4, 2, 1, 'tags', 0),
      (5, 2, 1, 'other', 0),
      (10, 2, 2, 'Research', 0),
      (11, 2, 4, 'Tagged Stuff', 0)
    `);

    db.run(`INSERT INTO moz_places (id, url) VALUES
      (100, 'https://www.example.com/article/?utm_medium=mail'),
      (101, 'https://developer.mozilla.org/en-US/docs/Web/JavaScript#Examples'),
      (102, 'https://tagged.example.com/')
    `);

    db.run(`INSERT INTO moz_bookmarks (id, fk, type, parent, title, dateAdded) VALUES
      (200, 100, 1, 10, 'Example Article', 1704067200000000),
      (201, 101, 1, 3, 'MDN JS', 1704153600000000),
      (202, 102, 1, 11, 'Tagged Bookmark', 1704240000000000)
    `);

    saveDb(db, path.join(profileDir, 'places.sqlite'));
  } finally {
    db.close();
  }
}

test('findFirefoxBookmarkProfile honors explicit profile path success/failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-firefox-find-'));
  const profile = path.join(tmpDir, 'profile.default');
  await makeFirefoxProfile(profile);

  try {
    assert.equal(findFirefoxBookmarkProfile(profile), profile);
    assert.equal(findFirefoxBookmarkProfile(path.join(tmpDir, 'missing-profile')), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('syncFirefoxBookmarks parses synthetic places.sqlite with root naming and skips tags', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-firefox-sync-'));
  const profile = path.join(tmpDir, 'profile.default');
  await makeFirefoxProfile(profile);

  try {
    const result = await syncFirefoxBookmarks(profile);
    assert.equal(result.profilePath, profile);
    assert.equal(result.records.length, 2);

    const article = result.records.find((record) => record.firefoxId === 200);
    assert.ok(article);
    assert.equal(article.source, 'firefox');
    assert.equal(article.folderPath, 'Bookmarks Menu|Research');
    assert.equal(article.host, 'example.com');
    assert.equal(article.canonicalUrl, 'https://example.com/article');
    assert.match(article.dateAdded ?? '', /^2024-/);

    const mdn = result.records.find((record) => record.firefoxId === 201);
    assert.ok(mdn);
    assert.equal(mdn.folderPath, 'Bookmarks Toolbar');
    assert.equal(mdn.canonicalUrl, 'https://developer.mozilla.org/en-US/docs/Web/JavaScript#Examples');

    assert.equal(result.records.some((record) => record.firefoxId === 202), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
