import path from 'node:path';
import { ensureNamespaceDataDir, resolveNamespaceDataDir } from './namespace-paths.js';

export function webDataDir(): string {
  return resolveNamespaceDataDir('FT_WEB_DATA_DIR', 'FB_DATA_DIR', 'web');
}

export function ensureWebDataDir(): string {
  return ensureNamespaceDataDir(webDataDir());
}

export function bookmarksCachePath(): string {
  return path.join(webDataDir(), 'bookmarks.jsonl');
}

export function bookmarksMetaPath(): string {
  return path.join(webDataDir(), 'bookmarks-meta.json');
}

export function bookmarksIndexPath(): string {
  return path.join(webDataDir(), 'bookmarks.db');
}

export function webMdDir(): string {
  return path.join(webDataDir(), 'md');
}

export function fetchedPagesDir(): string {
  return path.join(webDataDir(), 'pages');
}
