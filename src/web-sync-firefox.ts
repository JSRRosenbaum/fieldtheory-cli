import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './db.js';
import { canonicalUrl, extractHost, urlHash } from './web-canonical-url.js';
import type { BookmarkRecord } from './web-db.js';

const FIREFOX_ROOT_CANDIDATES = [
  '.mozilla/firefox',
  '.config/mozilla/firefox',
  'Library/Application Support/Firefox',
];

const ROOT_NAMES: Record<number, string> = {
  2: 'Bookmarks Menu',
  3: 'Bookmarks Toolbar',
  5: 'Other Bookmarks',
  6: 'Mobile Bookmarks',
};

const TAGS_ROOT_ID = 4;

interface FolderRow {
  id: number;
  parent: number;
  title: string;
}

interface BookmarkRow {
  id: number;
  parent: number;
  title: string | null;
  url: string;
  date_added: number | null;
}

export interface FirefoxSyncResult {
  profilePath: string | null;
  records: BookmarkRecord[];
}

export function findFirefoxBookmarkProfile(explicitProfilePath?: string): string | null {
  if (explicitProfilePath) {
    return fs.existsSync(path.join(explicitProfilePath, 'places.sqlite')) ? explicitProfilePath : null;
  }

  const home = os.homedir();
  for (const relative of FIREFOX_ROOT_CANDIDATES) {
    const root = path.join(home, relative);
    const iniPath = path.join(root, 'profiles.ini');
    if (!fs.existsSync(iniPath)) continue;

    const profilePath = parseDefaultProfilePath(fs.readFileSync(iniPath, 'utf8'));
    if (profilePath) {
      const absolute = path.isAbsolute(profilePath) ? profilePath : path.join(root, profilePath);
      if (fs.existsSync(path.join(absolute, 'places.sqlite'))) return absolute;
    }

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(root, entry.name);
      if (fs.existsSync(path.join(candidate, 'places.sqlite'))) return candidate;
    }
  }

  return null;
}

function parseDefaultProfilePath(ini: string): string | null {
  const sections = ini.split(/\r?\n\[/).map((section, index) => (index === 0 ? section : `[${section}`));
  let installDefault: string | null = null;
  const defaults: string[] = [];

  for (const section of sections) {
    const lines = section.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const headerMatch = lines[0]?.match(/^\[([^\]]+)\]/);
    if (!headerMatch) continue;

    const values: Record<string, string> = {};
    for (const line of lines.slice(1)) {
      const equals = line.indexOf('=');
      if (equals <= 0) continue;
      values[line.slice(0, equals).trim()] = line.slice(equals + 1).trim();
    }

    if (headerMatch[1].startsWith('Install') && values.Default) {
      installDefault = values.Default;
    } else if (headerMatch[1].startsWith('Profile') && values.Path && values.Default === '1') {
      defaults.push(values.Path);
    }
  }

  return installDefault ?? defaults[0] ?? null;
}

function firefoxDateToIso(value: number | null): string | null {
  if (!value || !Number.isFinite(value)) return null;
  const ms = value / 1000;
  if (ms <= 0) return null;
  return new Date(ms).toISOString();
}

export async function syncFirefoxBookmarks(explicitProfilePath?: string): Promise<FirefoxSyncResult> {
  const profilePath = findFirefoxBookmarkProfile(explicitProfilePath);
  if (!profilePath) {
    return { profilePath: null, records: [] };
  }

  const sourcePath = path.join(profilePath, 'places.sqlite');
  const snapshotPath = path.join(os.tmpdir(), `ft-web-places-${process.pid}-${Date.now()}.sqlite`);
  fs.copyFileSync(sourcePath, snapshotPath);

  try {
    const db = await openDb(snapshotPath);
    try {
      const folders: FolderRow[] = [];
      const folderRows = db.exec(`SELECT id, parent, COALESCE(title, '') AS title FROM moz_bookmarks WHERE type = 2`);
      for (const row of folderRows[0]?.values ?? []) {
        folders.push({ id: row[0] as number, parent: row[1] as number, title: row[2] as string });
      }
      const folderById = new Map(folders.map((folder) => [folder.id, folder]));

      const bookmarks: BookmarkRow[] = [];
      const bookmarkRows = db.exec(`
        SELECT b.id, b.parent, b.title, p.url, b.dateAdded
        FROM moz_bookmarks b
        JOIN moz_places p ON p.id = b.fk
        WHERE b.type = 1 AND p.url IS NOT NULL
      `);
      for (const row of bookmarkRows[0]?.values ?? []) {
        bookmarks.push({
          id: row[0] as number,
          parent: row[1] as number,
          title: row[2] as string | null,
          url: row[3] as string,
          date_added: row[4] as number | null,
        });
      }

      const syncedAt = new Date().toISOString();
      const records: BookmarkRecord[] = [];

      for (const bookmark of bookmarks) {
        const segments: string[] = [];
        let cursor = bookmark.parent;
        let underTags = false;
        let safety = 50;

        while (cursor && cursor !== 1 && safety-- > 0) {
          if (cursor === TAGS_ROOT_ID) {
            underTags = true;
            break;
          }
          const folder = folderById.get(cursor);
          if (!folder) break;
          if (ROOT_NAMES[folder.id]) {
            segments.unshift(ROOT_NAMES[folder.id]);
            break;
          }
          if (folder.title) segments.unshift(folder.title);
          cursor = folder.parent;
        }

        if (underTags) continue;

        const canonical = canonicalUrl(bookmark.url);
        const host = extractHost(canonical);
        if (!host) continue;

        const folderPath = segments.length > 0 ? segments.join('|') : null;
        records.push({
          id: urlHash(canonical),
          url: bookmark.url,
          canonicalUrl: canonical,
          host,
          title: bookmark.title || null,
          source: 'firefox',
          chromeId: null,
          firefoxId: bookmark.id,
          folderPath,
          chromeFolderPath: null,
          firefoxFolderPath: folderPath,
          dateAdded: firefoxDateToIso(bookmark.date_added),
          lastSyncedAt: syncedAt,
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
        });
      }

      return { profilePath, records };
    } finally {
      db.close();
    }
  } finally {
    try {
      fs.unlinkSync(snapshotPath);
    } catch {
      // ignore
    }
  }
}
