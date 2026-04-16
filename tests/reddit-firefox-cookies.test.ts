import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb, saveDb } from '../src/db.js';

async function createFirefoxProfile(
  cookies: Array<{ host: string; name: string; value: string }>,
  profileDir?: string,
): Promise<string> {
  const dir = profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-firefox-'));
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
       VALUES (?, ?, ?, ?, '/', 0, 0, 0, 0, 0, 0, 0, ?, ?);`,
      [index + 1, cookie.host, cookie.name, cookie.value, Date.now() + index, Date.now() + index],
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
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;

    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
  };
}

test('extractRedditFirefoxCookieHeader reads the required reddit cookies in stable order', async () => {
  const profileDir = await createFirefoxProfile([
    { host: '.reddit.com', name: 'loid', value: 'loidv' },
    { host: '.reddit.com', name: 'token_v2', value: 'tokv' },
    { host: '.reddit.com', name: 'reddit_session', value: 'sessjwt' },
    { host: '.reddit.com', name: 'session_tracker', value: 'sessv' },
    { host: '.reddit.com', name: 'csv', value: '2' },
    { host: '.reddit.com', name: 'over18', value: 'true' },
  ]);

  try {
    const { extractRedditFirefoxCookieHeader } = await import('../src/reddit-firefox-cookies.js');
    const header = extractRedditFirefoxCookieHeader(profileDir);
    assert.equal(header, 'token_v2=tokv; reddit_session=sessjwt; loid=loidv; session_tracker=sessv; csv=2; over18=true');
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test('extractRedditFirefoxCookieHeader auto-detects Firefox profile dir when not provided', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-firefox-home-'));
  const firefoxDir = path.join(homeDir, '.config', 'mozilla', 'firefox');
  const profileDir = path.join(firefoxDir, 'test.default-release');
  fs.mkdirSync(firefoxDir, { recursive: true });
  await createFirefoxProfile([
    { host: '.reddit.com', name: 'token_v2', value: 'tokv' },
    { host: '.reddit.com', name: 'reddit_session', value: 'sessjwt' },
  ], profileDir);
  fs.writeFileSync(
    path.join(firefoxDir, 'profiles.ini'),
    [
      '[InstallTEST]',
      'Default=test.default-release',
      'Locked=1',
      '',
      '[Profile0]',
      'Name=default-release',
      'IsRelative=1',
      'Path=test.default-release',
      '',
    ].join('\n'),
    'utf8',
  );

  try {
    const { extractRedditFirefoxCookieHeader } = await import('../src/reddit-firefox-cookies.js');
    const restore = setHomeEnv(homeDir);
    try {
      assert.equal(extractRedditFirefoxCookieHeader(), 'token_v2=tokv; reddit_session=sessjwt');
    } finally {
      restore();
    }
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('extractRedditFirefoxCookieHeader prefers install-default profile over another root with stale cookies', async () => {
  if (process.platform !== 'linux') return;

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reddit-firefox-alt-home-'));
  const legacyRoot = path.join(homeDir, '.mozilla', 'firefox');
  const configRoot = path.join(homeDir, '.config', 'mozilla', 'firefox');
  fs.mkdirSync(legacyRoot, { recursive: true });
  fs.mkdirSync(configRoot, { recursive: true });

  await createFirefoxProfile([
    { host: '.reddit.com', name: 'token_v2', value: 'wrongtok' },
  ], path.join(legacyRoot, 'wrong.default'));
  fs.writeFileSync(
    path.join(legacyRoot, 'profiles.ini'),
    ['[Profile0]', 'Name=default', 'IsRelative=1', 'Path=wrong.default', 'Default=1', ''].join('\n'),
    'utf8',
  );

  await createFirefoxProfile([
    { host: '.reddit.com', name: 'token_v2', value: 'tokv' },
    { host: '.reddit.com', name: 'reddit_session', value: 'sessjwt' },
  ], path.join(configRoot, 'chosen.default-release'));
  fs.writeFileSync(
    path.join(configRoot, 'profiles.ini'),
    [
      '[InstallTEST]',
      'Default=chosen.default-release',
      'Locked=1',
      '',
      '[Profile0]',
      'Name=default-release',
      'IsRelative=1',
      'Path=chosen.default-release',
      '',
    ].join('\n'),
    'utf8',
  );

  try {
    const { extractRedditFirefoxCookieHeader } = await import('../src/reddit-firefox-cookies.js');
    const restore = setHomeEnv(homeDir);
    try {
      assert.equal(extractRedditFirefoxCookieHeader(), 'token_v2=tokv; reddit_session=sessjwt');
    } finally {
      restore();
    }
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
