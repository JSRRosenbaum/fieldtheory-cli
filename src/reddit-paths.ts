import fs from 'node:fs';
import path from 'node:path';
import { ensureNamespaceDataDir, resolveNamespaceDataDir } from './namespace-paths.js';

export function redditDataDir(): string {
  return resolveNamespaceDataDir('FT_REDDIT_DATA_DIR', 'FREDDIT_DATA_DIR', 'reddit');
}

export function ensureRedditDataDir(): string {
  return ensureNamespaceDataDir(redditDataDir());
}

export function redditSavedItemsCachePath(): string {
  return path.join(redditDataDir(), 'saved-items.jsonl');
}

export function redditSavedItemsIndexPath(): string {
  return path.join(redditDataDir(), 'saved-items.db');
}

export function redditSavedItemsMetaPath(): string {
  return path.join(redditDataDir(), 'saved-items-meta.json');
}

export function redditMdDir(): string {
  return path.join(redditDataDir(), 'md');
}

export function redditIsFirstRun(): boolean {
  return !fs.existsSync(redditSavedItemsCachePath());
}
