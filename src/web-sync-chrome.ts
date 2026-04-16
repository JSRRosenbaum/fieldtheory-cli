import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalUrl, extractHost, urlHash } from './web-canonical-url.js';
import type { BookmarkRecord } from './web-db.js';

interface ChromeNode {
  type: 'url' | 'folder';
  id: string;
  name: string;
  url?: string;
  date_added?: string;
  children?: ChromeNode[];
}

interface ChromeBookmarksFile {
  roots?: Record<string, ChromeNode | undefined>;
}

const DEFAULT_PROFILE_PATHS = [
  '.config/google-chrome/Default/Bookmarks',
  '.config/google-chrome-beta/Default/Bookmarks',
  '.config/chromium/Default/Bookmarks',
  '.config/BraveSoftware/Brave-Browser/Default/Bookmarks',
  '.config/microsoft-edge/Default/Bookmarks',
  '.config/vivaldi/Default/Bookmarks',
  'Library/Application Support/Google/Chrome/Default/Bookmarks',
  'Library/Application Support/BraveSoftware/Brave-Browser/Default/Bookmarks',
];

const ROOT_NAMES: Record<string, string> = {
  bookmark_bar: 'Bookmarks Bar',
  other: 'Other Bookmarks',
  synced: 'Mobile Bookmarks',
};

export interface ChromeSyncResult {
  bookmarksFile: string | null;
  records: BookmarkRecord[];
}

export function findChromeBookmarksFile(explicit?: string): string | null {
  if (explicit) {
    return fs.existsSync(explicit) ? explicit : null;
  }

  const home = os.homedir();
  for (const relative of DEFAULT_PROFILE_PATHS) {
    const candidate = path.join(home, relative);
    if (fs.existsSync(candidate)) return candidate;
  }

  return null;
}

function chromeDateToIso(value: string | undefined): string | null {
  if (!value) return null;
  const micros = Number(value);
  if (!Number.isFinite(micros) || micros <= 0) return null;
  const ms = micros / 1000 - 11644473600 * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function walkChromeNode(node: ChromeNode | undefined, syncedAt: string, pathStack: string[], out: BookmarkRecord[]): void {
  if (!node) return;

  if (node.type === 'url' && node.url) {
    const canonical = canonicalUrl(node.url);
    const host = extractHost(canonical);
    if (!host) return;

    const folderPath = pathStack.length > 0 ? pathStack.join('|') : null;
    out.push({
      id: urlHash(canonical),
      url: node.url,
      canonicalUrl: canonical,
      host,
      title: node.name || null,
      source: 'chrome',
      chromeId: node.id,
      firefoxId: null,
      folderPath,
      chromeFolderPath: folderPath,
      firefoxFolderPath: null,
      dateAdded: chromeDateToIso(node.date_added),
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
    return;
  }

  if (node.type === 'folder' && Array.isArray(node.children)) {
    pathStack.push(node.name || '');
    for (const child of node.children) {
      walkChromeNode(child, syncedAt, pathStack, out);
    }
    pathStack.pop();
  }
}

export function syncChromeBookmarks(explicitPath?: string): ChromeSyncResult {
  const bookmarksFile = findChromeBookmarksFile(explicitPath);
  if (!bookmarksFile) {
    return { bookmarksFile: null, records: [] };
  }

  const parsed = JSON.parse(fs.readFileSync(bookmarksFile, 'utf8')) as ChromeBookmarksFile;
  const syncedAt = new Date().toISOString();
  const records: BookmarkRecord[] = [];

  for (const [key, node] of Object.entries(parsed.roots ?? {})) {
    if (!node || node.type !== 'folder' || !Array.isArray(node.children)) continue;
    const rootName = ROOT_NAMES[key] ?? key;
    for (const child of node.children) {
      walkChromeNode(child, syncedAt, [rootName], records);
    }
  }

  return { bookmarksFile, records };
}
