import fs from 'node:fs';
import { openDb } from './db.js';
import { hnDataDir, storiesCachePath, storiesIndexPath } from './hn-paths.js';
import type { StoryRecord } from './hn-sync.js';

export interface HnStatusView {
  storyCount: number;
  favoriteStoryCount: number;
  upvotedStoryCount: number;
  overlappingStoryCount: number;
  lastSync: string | null;
  dataDir: string;
  cachePath: string;
  cacheExists: boolean;
  indexPath: string;
  indexExists: boolean;
}

interface HnStatusCounts {
  storyCount: number;
  favoriteStoryCount: number;
  upvotedStoryCount: number;
  overlappingStoryCount: number;
  lastSync: string | null;
}

const EMPTY_COUNTS: HnStatusCounts = {
  storyCount: 0,
  favoriteStoryCount: 0,
  upvotedStoryCount: 0,
  overlappingStoryCount: 0,
  lastSync: null,
};

function readHnCacheRecords(cachePath: string): Array<Pick<StoryRecord, 'source' | 'lastSyncedAt'>> {
  if (!fs.existsSync(cachePath)) return [];

  const records: Array<Pick<StoryRecord, 'source' | 'lastSyncedAt'>> = [];
  for (const line of fs.readFileSync(cachePath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as Partial<StoryRecord>;
      records.push({
        source: typeof record.source === 'string' ? record.source as StoryRecord['source'] : 'favorites',
        lastSyncedAt: typeof record.lastSyncedAt === 'string' ? record.lastSyncedAt : '',
      });
    } catch {
      continue;
    }
  }

  return records;
}

function summarizeHnRecords(records: Array<Pick<StoryRecord, 'source' | 'lastSyncedAt'>>): HnStatusCounts {
  let lastSync: string | null = null;
  let favoriteStoryCount = 0;
  let upvotedStoryCount = 0;
  let overlappingStoryCount = 0;

  for (const record of records) {
    if (record.source === 'favorites' || record.source === 'both') favoriteStoryCount += 1;
    if (record.source === 'upvoted' || record.source === 'both') upvotedStoryCount += 1;
    if (record.source === 'both') overlappingStoryCount += 1;
    if (record.lastSyncedAt && (!lastSync || record.lastSyncedAt > lastSync)) {
      lastSync = record.lastSyncedAt;
    }
  }

  return {
    storyCount: records.length,
    favoriteStoryCount,
    upvotedStoryCount,
    overlappingStoryCount,
    lastSync,
  };
}

async function readHnIndexCounts(indexPath: string): Promise<HnStatusCounts | null> {
  if (!fs.existsSync(indexPath)) return null;

  const db = await openDb(indexPath);
  try {
    const rows = db.exec(`
      SELECT
        COUNT(*) AS story_count,
        SUM(CASE WHEN source IN ('favorites', 'both') THEN 1 ELSE 0 END) AS favorite_story_count,
        SUM(CASE WHEN source IN ('upvoted', 'both') THEN 1 ELSE 0 END) AS upvoted_story_count,
        SUM(CASE WHEN source = 'both' THEN 1 ELSE 0 END) AS overlapping_story_count,
        MAX(last_synced_at) AS last_sync
      FROM stories
    `);
    const row = rows[0]?.values?.[0];
    if (!row) return null;

    return {
      storyCount: Number(row[0] ?? 0),
      favoriteStoryCount: Number(row[1] ?? 0),
      upvotedStoryCount: Number(row[2] ?? 0),
      overlappingStoryCount: Number(row[3] ?? 0),
      lastSync: typeof row[4] === 'string' && row[4] ? row[4] : null,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function getHnStatusView(): Promise<HnStatusView> {
  const dataDir = hnDataDir();
  const cachePath = storiesCachePath();
  const indexPath = storiesIndexPath();
  const cacheExists = fs.existsSync(cachePath);
  const indexExists = fs.existsSync(indexPath);

  const counts = cacheExists
    ? summarizeHnRecords(readHnCacheRecords(cachePath))
    : (await readHnIndexCounts(indexPath)) ?? EMPTY_COUNTS;

  return {
    ...counts,
    dataDir,
    cachePath,
    cacheExists,
    indexPath,
    indexExists,
  };
}

export function formatHnStatus(view: HnStatusView): string {
  return [
    'Hacker News',
    `  stories: ${view.storyCount}`,
    `  favorites: ${view.favoriteStoryCount}`,
    `  upvoted: ${view.upvotedStoryCount}`,
    `  overlap: ${view.overlappingStoryCount}`,
    `  last sync: ${view.lastSync ?? 'never'}`,
    `  data dir: ${view.dataDir}`,
    `  cache: ${view.cacheExists ? 'present' : 'missing'} (${view.cachePath})`,
    `  index: ${view.indexExists ? 'present' : 'missing'} (${view.indexPath})`,
    '  auth: favorites are public; upvoted sync is best-effort via Firefox cookie or --cookie',
    '  hint: pass --firefox-profile-dir if Firefox uses a non-default profile',
  ].join('\n');
}
