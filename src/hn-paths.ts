import path from 'node:path';
import { ensureNamespaceDataDir, resolveNamespaceDataDir } from './namespace-paths.js';

export function hnDataDir(): string {
  return resolveNamespaceDataDir('FT_HN_DATA_DIR', 'FHN_DATA_DIR', 'hn');
}

export function ensureHnDataDir(): string {
  return ensureNamespaceDataDir(hnDataDir());
}

export function storiesCachePath(): string {
  return path.join(hnDataDir(), 'stories.jsonl');
}

export function storiesIndexPath(): string {
  return path.join(hnDataDir(), 'stories.db');
}

export function hnMdDir(): string {
  return path.join(hnDataDir(), 'md');
}
