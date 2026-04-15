import fs from 'node:fs';
import { writeJson } from './fs.js';
import { buildWebIndex, type BookmarkRecord } from './web-db.js';
import {
  bookmarksCachePath,
  bookmarksMetaPath,
  ensureWebDataDir,
  bookmarksIndexPath,
} from './web-paths.js';
import { syncChromeBookmarks, type ChromeSyncResult } from './web-sync-chrome.js';
import { syncFirefoxBookmarks, type FirefoxSyncResult } from './web-sync-firefox.js';

export interface WebSyncOptions {
  chromeBookmarksFile?: string;
  firefoxProfilePath?: string;
  skipChrome?: boolean;
  skipFirefox?: boolean;
}

export interface WebSyncSummary {
  chromeFile: string | null;
  firefoxProfile: string | null;
  chromeCount: number;
  firefoxCount: number;
  mergedCount: number;
  dedupedFromBoth: number;
  cachePath: string;
  dbPath: string;
  recordsIndexed: number;
}

export function mergeWebBookmarkRecordsForTest(existing: BookmarkRecord, incoming: BookmarkRecord): BookmarkRecord {
  const sameSource = existing.source === incoming.source;
  const merged: BookmarkRecord = {
    ...existing,
    source: sameSource ? existing.source : 'both',
    chromeId: existing.chromeId ?? incoming.chromeId ?? null,
    firefoxId: existing.firefoxId ?? incoming.firefoxId ?? null,
    title: existing.title ?? incoming.title,
    chromeFolderPath: existing.chromeFolderPath ?? incoming.chromeFolderPath ?? null,
    firefoxFolderPath: existing.firefoxFolderPath ?? incoming.firefoxFolderPath ?? null,
    fetchedAt: existing.fetchedAt ?? incoming.fetchedAt ?? null,
    fetchedStatus: existing.fetchedStatus ?? incoming.fetchedStatus ?? null,
    fetchedTitle: existing.fetchedTitle ?? incoming.fetchedTitle ?? null,
    fetchedText: existing.fetchedText ?? incoming.fetchedText ?? null,
    fetchedBytes: existing.fetchedBytes ?? incoming.fetchedBytes ?? null,
    categories: existing.categories ?? incoming.categories ?? null,
    primaryCategory: existing.primaryCategory ?? incoming.primaryCategory ?? null,
    domains: existing.domains ?? incoming.domains ?? null,
    primaryDomain: existing.primaryDomain ?? incoming.primaryDomain ?? null,
    waybackUrl: existing.waybackUrl ?? incoming.waybackUrl ?? null,
    waybackStatus: existing.waybackStatus ?? incoming.waybackStatus ?? null,
    waybackSnapshotDate: existing.waybackSnapshotDate ?? incoming.waybackSnapshotDate ?? null,
  };

  merged.folderPath = merged.chromeFolderPath ?? merged.firefoxFolderPath ?? existing.folderPath ?? incoming.folderPath ?? null;

  if (existing.dateAdded && incoming.dateAdded) {
    merged.dateAdded = existing.dateAdded < incoming.dateAdded ? existing.dateAdded : incoming.dateAdded;
  } else {
    merged.dateAdded = existing.dateAdded ?? incoming.dateAdded ?? null;
  }

  return merged;
}

export async function syncWebBookmarks(opts: WebSyncOptions = {}): Promise<WebSyncSummary> {
  ensureWebDataDir();

  let chromeRes: ChromeSyncResult = { bookmarksFile: null, records: [] };
  let firefoxRes: FirefoxSyncResult = { profilePath: null, records: [] };

  if (!opts.skipChrome) {
    chromeRes = syncChromeBookmarks(opts.chromeBookmarksFile);
  }
  if (!opts.skipFirefox) {
    firefoxRes = await syncFirefoxBookmarks(opts.firefoxProfilePath);
  }

  const merged = new Map<string, BookmarkRecord>();
  for (const record of chromeRes.records) {
    merged.set(record.id, record);
  }
  for (const record of firefoxRes.records) {
    const prior = merged.get(record.id);
    merged.set(record.id, prior ? mergeWebBookmarkRecordsForTest(prior, record) : record);
  }

  const mergedRecords = Array.from(merged.values()).sort((a, b) => a.id.localeCompare(b.id));
  const dedupedFromBoth = mergedRecords.filter((record) => record.source === 'both').length;
  const cachePath = bookmarksCachePath();
  const tmpCachePath = cachePath + '.tmp';
  const jsonl = mergedRecords.map((record) => JSON.stringify(record)).join('\n');
  fs.writeFileSync(tmpCachePath, jsonl + (mergedRecords.length > 0 ? '\n' : ''), 'utf8');
  fs.renameSync(tmpCachePath, cachePath);

  const lastSyncedAt = new Date().toISOString();
  await writeJson(bookmarksMetaPath(), {
    lastSyncedAt,
    chromeFile: chromeRes.bookmarksFile,
    firefoxProfile: firefoxRes.profilePath,
    chromeCount: chromeRes.records.length,
    firefoxCount: firefoxRes.records.length,
    mergedCount: mergedRecords.length,
    dedupedFromBoth,
  }, { mode: 0o600 });

  const indexResult = await buildWebIndex();
  return {
    chromeFile: chromeRes.bookmarksFile,
    firefoxProfile: firefoxRes.profilePath,
    chromeCount: chromeRes.records.length,
    firefoxCount: firefoxRes.records.length,
    mergedCount: mergedRecords.length,
    dedupedFromBoth,
    cachePath,
    dbPath: indexResult.dbPath ?? bookmarksIndexPath(),
    recordsIndexed: indexResult.recordCount,
  };
}
