import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.js';

function ensureDirSync(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

export function starsDataDir(): string {
  const override = process.env.FT_STARS_DATA_DIR;
  if (override) return override;

  const legacyOverride = process.env.FSTAR_DATA_DIR;
  if (legacyOverride) return legacyOverride;

  return path.join(dataDir(), 'stars');
}

export function ensureStarsDataDir(): string {
  const dir = starsDataDir();
  ensureDirSync(dir);
  return dir;
}

export function starsCachePath(): string {
  return path.join(starsDataDir(), 'stars.jsonl');
}

export function starsMetaPath(): string {
  return path.join(starsDataDir(), 'stars-meta.json');
}

export function starsIndexPath(): string {
  return path.join(starsDataDir(), 'stars.db');
}

export function starsMdDir(): string {
  return path.join(starsDataDir(), 'md');
}
