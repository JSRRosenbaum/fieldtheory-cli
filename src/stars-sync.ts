import { execFileSync as nodeExecFileSync } from 'node:child_process';
import type { ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeJson, writeJsonLines } from './fs.js';
import { dataDir } from './paths.js';

export interface StarRecord {
  id: string;
  url: string;
  description: string | null;
  language: string | null;
  languagesJson: string | null;
  topics: string | null;
  stars: number;
  forks: number;
  license: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  starredAt: string | null;
  fork: boolean;
  archived: boolean;
  sizeKb: number;
  homepage: string | null;
  openIssues: number;
  defaultBranch: string | null;
  readmeText: string | null;
  readmeStatus: string | null;
  categories: string | null;
  primaryCategory: string | null;
  domains: string | null;
  primaryDomain: string | null;
  lastSyncedAt: string;
  unstarredAt: string | null;
}

interface GitHubStarEntry {
  starred_at: string;
  repo: {
    full_name: string;
    html_url: string;
    description: string | null;
    language: string | null;
    topics?: string[];
    stargazers_count: number;
    forks_count: number;
    license: { spdx_id: string } | null;
    created_at: string | null;
    updated_at: string | null;
    pushed_at: string | null;
    fork: boolean;
    archived: boolean;
    size: number;
    homepage: string | null;
    open_issues_count: number;
    default_branch: string | null;
  };
}

export interface StarsSyncResult {
  total: number;
  added: number;
  updated: number;
  unstarred: number;
  indexed: number;
  elapsedMs: number;
}

interface StarsSyncDependencies {
  now?: () => Date;
  execFileSync?: (
    file: string,
    args: readonly string[],
    options: ExecFileSyncOptionsWithStringEncoding,
  ) => string;
  buildIndex?: () => Promise<{ recordCount: number }>;
}

function starsDataDir(): string {
  return process.env.FT_STARS_DATA_DIR
    ?? process.env.FSTAR_DATA_DIR
    ?? path.join(dataDir(), 'stars');
}

function ensureStarsDataDir(): string {
  const dir = starsDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

function starsCachePath(): string {
  return path.join(starsDataDir(), 'stars.jsonl');
}

function starsMetaPath(): string {
  return path.join(starsDataDir(), 'stars-meta.json');
}

function readStarCache(cachePath: string): StarRecord[] {
  if (!fs.existsSync(cachePath)) return [];

  const records: StarRecord[] = [];
  for (const line of fs.readFileSync(cachePath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as StarRecord);
    } catch {
      continue;
    }
  }
  return records;
}

function parsePaginatedStarsJson(raw: string): GitHubStarEntry[] {
  const entries: GitHubStarEntry[] = [];
  let depth = 0;
  let chunkStart = -1;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === '[') {
      if (depth === 0) chunkStart = index;
      depth += 1;
      continue;
    }

    if (char !== ']') continue;
    if (depth === 0) continue;

    depth -= 1;
    if (depth !== 0 || chunkStart === -1) continue;

    const chunk = raw.slice(chunkStart, index + 1).trim();
    chunkStart = -1;
    if (!chunk) continue;

    try {
      const parsed = JSON.parse(chunk);
      if (Array.isArray(parsed)) entries.push(...parsed);
    } catch {
      continue;
    }
  }

  return entries;
}

function entryToStarRecord(entry: GitHubStarEntry, syncedAt: string): StarRecord {
  const repo = entry.repo;
  return {
    id: repo.full_name,
    url: repo.html_url,
    description: repo.description,
    language: repo.language,
    languagesJson: null,
    topics: repo.topics && repo.topics.length > 0 ? repo.topics.join(',') : null,
    stars: repo.stargazers_count,
    forks: repo.forks_count,
    license: repo.license?.spdx_id ?? null,
    createdAt: repo.created_at,
    updatedAt: repo.updated_at,
    pushedAt: repo.pushed_at,
    starredAt: entry.starred_at,
    fork: repo.fork,
    archived: repo.archived,
    sizeKb: repo.size,
    homepage: repo.homepage ?? null,
    openIssues: repo.open_issues_count,
    defaultBranch: repo.default_branch,
    readmeText: null,
    readmeStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: syncedAt,
    unstarredAt: null,
  };
}

function preserveStarEnrichment(nextRecord: StarRecord, priorRecord: StarRecord): StarRecord {
  return {
    ...nextRecord,
    languagesJson: priorRecord.languagesJson,
    readmeText: priorRecord.readmeText,
    readmeStatus: priorRecord.readmeStatus,
    categories: priorRecord.categories,
    primaryCategory: priorRecord.primaryCategory,
    domains: priorRecord.domains,
    primaryDomain: priorRecord.primaryDomain,
  };
}

function fetchStarsFromApi(
  execFileSync: NonNullable<StarsSyncDependencies['execFileSync']>,
): GitHubStarEntry[] {
  const raw = execFileSync(
    'gh',
    [
      'api',
      'user/starred',
      '--paginate',
      '-H', 'Accept: application/vnd.github.star+json',
    ],
    {
      encoding: 'utf-8',
      timeout: 120_000,
      maxBuffer: 50 * 1024 * 1024,
    },
  );

  return parsePaginatedStarsJson(raw);
}

export function parsePaginatedStarsJsonForTest(raw: string): any[] {
  return parsePaginatedStarsJson(raw);
}

export function entryToStarRecordForTest(entry: any, syncedAt: string): StarRecord {
  return entryToStarRecord(entry as GitHubStarEntry, syncedAt);
}

export async function syncStars(deps: StarsSyncDependencies = {}): Promise<StarsSyncResult> {
  ensureStarsDataDir();

  const now = deps.now ?? (() => new Date());
  const execFileSync = deps.execFileSync ?? nodeExecFileSync;
  const buildIndex = deps.buildIndex ?? (async () => ({ recordCount: readStarCache(starsCachePath()).length }));

  const start = now().getTime();
  const syncedAt = now().toISOString();
  const cachePath = starsCachePath();
  const metaPath = starsMetaPath();

  const existingMap = new Map(readStarCache(cachePath).map((record) => [record.id, record]));
  const entries = fetchStarsFromApi(execFileSync);
  const currentIds = new Set<string>();
  const merged = new Map<string, StarRecord>();

  let added = 0;
  let updated = 0;

  for (const entry of entries) {
    const id = entry.repo.full_name;
    currentIds.add(id);

    const prior = existingMap.get(id);
    const next = entryToStarRecord(entry, syncedAt);
    merged.set(id, prior ? preserveStarEnrichment(next, prior) : next);

    if (prior) updated += 1;
    else added += 1;
  }

  let unstarred = 0;
  for (const [id, prior] of existingMap.entries()) {
    if (currentIds.has(id)) continue;

    merged.set(id, {
      ...prior,
      lastSyncedAt: syncedAt,
      unstarredAt: prior.unstarredAt ?? syncedAt,
    });
    unstarred += 1;
  }

  const records = [...merged.values()];
  await writeJsonLines(cachePath, records);
  await writeJson(metaPath, {
    lastSyncedAt: syncedAt,
    totalFromApi: entries.length,
    added,
    updated,
    unstarred,
  });
  const indexResult = await buildIndex();

  return {
    total: entries.length,
    added,
    updated,
    unstarred,
    indexed: indexResult.recordCount,
    elapsedMs: now().getTime() - start,
  };
}
