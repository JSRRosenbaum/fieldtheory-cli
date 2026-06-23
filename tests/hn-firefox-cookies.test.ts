import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb, saveDb } from '../src/db.js';

async function createFirefoxCookieDb(
  cookies: Array<{ host: string; name: string; value: string }>,
  profileDir?: string,
): Promise<string> {
  const dir = profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-firefox-'));
  const dbPath = path.join(dir, 'cookies.sqlite');
  const db = await createDb();
  db.run(`
    CREATE TABLE moz_cookies (
      id INTEGER PRIMARY KEY,
      host TEXT,
      name TEXT,
      value TEXT,
      path TEXT,
      expiry INTEGER,
      isSecure INTEGER,
      isHttpOnly INTEGER,
      inBrowserElement INTEGER,
      sameSite INTEGER,
      rawSameSite INTEGER,
      schemeMap INTEGER,
      lastAccessed INTEGER,
      creationTime INTEGER
    );
  `);

  for (const [index, cookie] of cookies.entries()) {
    db.run(
      `INSERT INTO moz_cookies
       (id, host, name, value, path, expiry, isSecure, isHttpOnly, inBrowserElement, sameSite, rawSameSite, schemeMap, lastAccessed, creationTime)
       VALUES (?, ?, ?, ?, '/', 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
      [index + 1, cookie.host, cookie.name, cookie.value],
    );
  }

  saveDb(db, dbPath);
  db.close();
  return dir;
}

function firefoxBaseDirForHome(homeDir: string): string {
  switch (process.platform) {
    case 'darwin':
      return path.join(homeDir, 'Library', 'Application Support', 'Firefox');
    case 'win32':
      return path.join(homeDir, 'AppData', 'Roaming', 'Mozilla', 'Firefox');
    default:
      return path.join(homeDir, '.mozilla', 'firefox');
  }
}

function setHomeEnv(homeDir: string): () => void {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;

  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;

  return () => {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }

    if (originalUserProfile === undefined) {
      delete process.env.USERPROFILE;
    } else {
      process.env.USERPROFILE = originalUserProfile;
    }
  };
}

test('extractHnFirefoxUserCookie reads the HN user cookie', async () => {
  const profileDir = await createFirefoxCookieDb([
    { host: '.news.ycombinator.com', name: 'user', value: 'cookie123' },
  ]);

  try {
    const { extractHnFirefoxUserCookie } = await import('../src/hn-firefox-cookies.js');
    assert.equal(extractHnFirefoxUserCookie(profileDir), 'cookie123');
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('extractHnFirefoxUserCookie falls back to host without leading dot', async () => {
  const profileDir = await createFirefoxCookieDb([
    { host: 'news.ycombinator.com', name: 'user', value: 'cookie456' },
  ]);

  try {
    const { extractHnFirefoxUserCookie } = await import('../src/hn-firefox-cookies.js');
    assert.equal(extractHnFirefoxUserCookie(profileDir), 'cookie456');
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('extractHnFirefoxUserCookie returns null when the cookie is absent', async () => {
  const profileDir = await createFirefoxCookieDb([
    { host: '.news.ycombinator.com', name: 'other', value: 'nope' },
  ]);

  try {
    const { extractHnFirefoxUserCookie } = await import('../src/hn-firefox-cookies.js');
    assert.equal(extractHnFirefoxUserCookie(profileDir), null);
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('extractHnFirefoxUserCookie auto-detects the Firefox profile dir when not provided', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-hn-firefox-home-'));
  const firefoxDir = firefoxBaseDirForHome(homeDir);
  const profileDir = path.join(firefoxDir, 'test.default-release');

  fs.mkdirSync(firefoxDir, { recursive: true });
  await createFirefoxCookieDb(
    [{ host: '.news.ycombinator.com', name: 'user', value: 'cookie789' }],
    profileDir,
  );
  fs.writeFileSync(
    path.join(firefoxDir, 'profiles.ini'),
    ['[Profile0]', 'Name=default-release', 'IsRelative=1', 'Path=test.default-release', ''].join('\n'),
  );

  try {
    const { extractHnFirefoxUserCookie } = await import('../src/hn-firefox-cookies.js');
    const restoreHomeEnv = setHomeEnv(homeDir);
    try {
      assert.equal(extractHnFirefoxUserCookie(), 'cookie789');
    } finally {
      restoreHomeEnv();
    }
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('extractHnFirefoxUserCookie exposes only the optional profileDir parameter', async () => {
  const { extractHnFirefoxUserCookie } = await import('../src/hn-firefox-cookies.js');
  assert.equal(extractHnFirefoxUserCookie.length, 1);
});
