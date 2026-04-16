import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildStarsMdForTest, exportStarsMd } from '../src/stars-md-export.js';
import { createDb, saveDb } from '../src/db.js';

function restoreEnv(name: 'FT_DATA_DIR' | 'FT_STARS_DATA_DIR' | 'FSTAR_DATA_DIR', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

type StarMdFixture = {
  id: string;
  url: string;
  description: string | null;
  language: string | null;
  languages_json?: string | null;
  topics: string | null;
  stars: number;
  forks: number;
  license: string | null;
  created_at: string | null;
  pushed_at: string | null;
  starred_at: string | null;
  fork: number;
  archived: number;
  size_kb: number;
  homepage: string | null;
  open_issues: number;
  default_branch: string | null;
  readme_text?: string | null;
  readme_status?: string | null;
  categories?: string | null;
  primary_category?: string | null;
  domains?: string | null;
  primary_domain?: string | null;
  last_synced_at?: string | null;
  unstarred_at?: string | null;
};

async function withIsolatedStarsDataDir(fn: () => Promise<void>): Promise<void> {
  const oldRoot = process.env.FT_DATA_DIR;
  const oldStars = process.env.FT_STARS_DATA_DIR;
  const oldLegacy = process.env.FSTAR_DATA_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stars-md-'));
  process.env.FT_DATA_DIR = tmpRoot;
  delete process.env.FT_STARS_DATA_DIR;
  delete process.env.FSTAR_DATA_DIR;

  try {
    await fn();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    restoreEnv('FT_DATA_DIR', oldRoot);
    restoreEnv('FT_STARS_DATA_DIR', oldStars);
    restoreEnv('FSTAR_DATA_DIR', oldLegacy);
  }
}

async function seedStarsDb(rows: StarMdFixture[]): Promise<string> {
  const { starsIndexPath } = await import('../src/stars-paths.js');
  const dbPath = starsIndexPath();
  const db = await createDb();

  try {
    db.run(`
      CREATE TABLE stars (
        id               TEXT PRIMARY KEY,
        url              TEXT NOT NULL,
        description      TEXT,
        language         TEXT,
        languages_json   TEXT,
        topics           TEXT,
        stars            INTEGER NOT NULL DEFAULT 0,
        forks            INTEGER NOT NULL DEFAULT 0,
        license          TEXT,
        created_at       TEXT,
        pushed_at        TEXT,
        starred_at       TEXT,
        fork             INTEGER NOT NULL DEFAULT 0,
        archived         INTEGER NOT NULL DEFAULT 0,
        size_kb          INTEGER NOT NULL DEFAULT 0,
        homepage         TEXT,
        open_issues      INTEGER NOT NULL DEFAULT 0,
        default_branch   TEXT,
        readme_text      TEXT,
        readme_status    TEXT,
        categories       TEXT,
        primary_category TEXT,
        domains          TEXT,
        primary_domain   TEXT,
        last_synced_at   TEXT,
        unstarred_at     TEXT
      );
    `);

    const stmt = db.prepare(`
      INSERT INTO stars (
        id, url, description, language, languages_json, topics,
        stars, forks, license, created_at, pushed_at, starred_at,
        fork, archived, size_kb, homepage, open_issues, default_branch,
        readme_text, readme_status, categories, primary_category,
        domains, primary_domain, last_synced_at, unstarred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (const row of rows) {
        stmt.run([
          row.id,
          row.url,
          row.description,
          row.language,
          row.languages_json ?? null,
          row.topics,
          row.stars,
          row.forks,
          row.license,
          row.created_at,
          row.pushed_at,
          row.starred_at,
          row.fork,
          row.archived,
          row.size_kb,
          row.homepage,
          row.open_issues,
          row.default_branch,
          row.readme_text ?? null,
          row.readme_status ?? null,
          row.categories ?? null,
          row.primary_category ?? null,
          row.domains ?? null,
          row.primary_domain ?? null,
          row.last_synced_at ?? null,
          row.unstarred_at ?? null,
        ]);
      }
    } finally {
      stmt.free();
    }

    saveDb(db, dbPath);
    return dbPath;
  } finally {
    db.close();
  }
}

async function seedLegacyStarsDb(rows: StarMdFixture[]): Promise<string> {
  const { starsIndexPath } = await import('../src/stars-paths.js');
  const dbPath = starsIndexPath();
  const db = await createDb();

  try {
    db.run(`
      CREATE TABLE stars (
        id             TEXT PRIMARY KEY,
        url            TEXT NOT NULL,
        description    TEXT,
        language       TEXT,
        topics         TEXT,
        stars          INTEGER NOT NULL DEFAULT 0,
        forks          INTEGER NOT NULL DEFAULT 0,
        license        TEXT,
        created_at     TEXT,
        pushed_at      TEXT,
        starred_at     TEXT,
        fork           INTEGER NOT NULL DEFAULT 0,
        archived       INTEGER NOT NULL DEFAULT 0,
        size_kb        INTEGER NOT NULL DEFAULT 0,
        homepage       TEXT,
        open_issues    INTEGER NOT NULL DEFAULT 0,
        default_branch TEXT,
        last_synced_at TEXT,
        unstarred_at   TEXT
      );
    `);

    const stmt = db.prepare(`
      INSERT INTO stars (
        id, url, description, language, topics,
        stars, forks, license, created_at, pushed_at, starred_at,
        fork, archived, size_kb, homepage, open_issues, default_branch,
        last_synced_at, unstarred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (const row of rows) {
        stmt.run([
          row.id,
          row.url,
          row.description,
          row.language,
          row.topics,
          row.stars,
          row.forks,
          row.license,
          row.created_at,
          row.pushed_at,
          row.starred_at,
          row.fork,
          row.archived,
          row.size_kb,
          row.homepage,
          row.open_issues,
          row.default_branch,
          row.last_synced_at ?? null,
          row.unstarred_at ?? null,
        ]);
      }
    } finally {
      stmt.free();
    }

    saveDb(db, dbPath);
    return dbPath;
  } finally {
    db.close();
  }
}

const BASE_STAR: StarMdFixture = {
  id: 'owner/repo',
  url: 'https://github.com/owner/repo',
  description: 'Example repo',
  language: 'TypeScript',
  languages_json: '{"TypeScript":900,"JavaScript":100}',
  topics: 'cli,tools',
  stars: 100,
  forks: 5,
  license: 'MIT',
  created_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-04-11T00:00:00.000Z',
  starred_at: '2026-04-12T00:00:00.000Z',
  fork: 0,
  archived: 0,
  size_kb: 123,
  homepage: 'https://example.com',
  open_issues: 2,
  default_branch: 'main',
  readme_text: '# Example\nHello\n\n![img][shot]\n\n[shot]: ./docs/image.png\n\n## Sponsors\nIgnore me',
  readme_status: 'cached',
  categories: 'tool,cli',
  primary_category: 'tool',
  domains: 'devops,developer-tools',
  primary_domain: 'devops',
  last_synced_at: '2026-04-12T00:10:00.000Z',
  unstarred_at: null,
};

test('buildStarsMdForTest includes repo metadata and heading', () => {
  const md = buildStarsMdForTest({
    id: 'owner/repo',
    url: 'https://github.com/owner/repo',
    description: 'Example repo',
    language: 'TypeScript',
    languages_json: '{"TypeScript":900,"JavaScript":100}',
    topics: 'cli,tools',
    stars: 100,
    forks: 5,
    license: 'MIT',
    starred_at: '2026-04-12T00:00:00.000Z',
    pushed_at: '2026-04-11T00:00:00.000Z',
    archived: 0,
    fork: 0,
    primary_category: 'tool',
    primary_domain: 'devops',
    readme_text: '# Example\nHello\n\n![img][shot]\n\n[shot]: ./docs/image.png\n\n## Sponsors\nIgnore me'
  });
  assert.match(md, /source: fstar_repo|source: stars_repo/);
  assert.match(md, /# owner\/repo/);
  assert.match(md, /## README/);
  assert.match(md, /\*\*Languages:\*\* TypeScript 90%, JavaScript 10%/);
  assert.match(md, /!\[img\]\(https:\/\/raw\.githubusercontent\.com\/owner\/repo\/HEAD\/docs\/image\.png\)/);
  assert.doesNotMatch(md, /Sponsors/);
});

test('exportStarsMd defaults outputDir to starsMdDir()', async () => {
  await withIsolatedStarsDataDir(async () => {
    const { starsMdDir } = await import('../src/stars-paths.js');
    const result = await exportStarsMd();
    assert.equal(result.outputDir, starsMdDir());
    assert.equal(result.exported, 0);
    assert.equal(result.skipped, 0);
    assert.equal(fs.existsSync(result.outputDir), true);
  });
});

test('exportStarsMd writes markdown files from a seeded stars DB', async () => {
  await withIsolatedStarsDataDir(async () => {
    await seedStarsDb([
      BASE_STAR,
      {
        ...BASE_STAR,
        id: 'owner/another',
        url: 'https://github.com/owner/another',
        description: 'Another repo',
        language: 'Rust',
        languages_json: '{"Rust":100}',
        topics: 'terminal',
        stars: 50,
        forks: 1,
        license: 'Apache-2.0',
        starred_at: '2026-04-10T00:00:00.000Z',
        pushed_at: '2026-04-09T00:00:00.000Z',
        homepage: null,
        primary_category: 'library',
        primary_domain: 'infra',
        readme_text: '# Another\nHi'
      }
    ]);

    const { starsMdDir } = await import('../src/stars-paths.js');
    const outputDir = starsMdDir();
    const result = await exportStarsMd();
    const repoPath = path.join(outputDir, 'fstar_owner_repo.md');
    const repoMd = fs.readFileSync(repoPath, 'utf8');

    assert.deepEqual(result, { exported: 2, skipped: 0, outputDir });
    assert.equal(fs.existsSync(repoPath), true);
    assert.match(repoMd, /^source: fstar_repo$/m);
    assert.match(repoMd, /# owner\/repo/);
    assert.match(repoMd, /\*\*Languages:\*\* TypeScript 90%, JavaScript 10%/);
    assert.match(repoMd, /\*\*Category:\*\* tool · \*\*Domain:\*\* devops/);
    assert.match(repoMd, /## README/);
    assert.doesNotMatch(repoMd, /Sponsors/);
  });
});

test('exportStarsMd handles legacy stars.db files missing enrichment columns', async () => {
  await withIsolatedStarsDataDir(async () => {
    await seedLegacyStarsDb([BASE_STAR]);

    const { starsMdDir } = await import('../src/stars-paths.js');
    const outputDir = starsMdDir();
    const result = await exportStarsMd();
    const filePath = path.join(outputDir, 'fstar_owner_repo.md');
    const repoMd = fs.readFileSync(filePath, 'utf8');

    assert.deepEqual(result, { exported: 1, skipped: 0, outputDir });
    assert.equal(fs.existsSync(filePath), true);
    assert.match(repoMd, /# owner\/repo/);
    assert.match(repoMd, /primary_category: null/);
    assert.match(repoMd, /primary_domain: null/);
    assert.doesNotMatch(repoMd, /## README/);
  });
});

test('exportStarsMd skips existing files unless overwrite is set', async () => {
  await withIsolatedStarsDataDir(async () => {
    await seedStarsDb([BASE_STAR]);

    const { starsMdDir } = await import('../src/stars-paths.js');
    const outputDir = starsMdDir();
    const filePath = path.join(outputDir, 'fstar_owner_repo.md');

    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(filePath, 'sentinel content', 'utf8');

    const skippedResult = await exportStarsMd();
    assert.deepEqual(skippedResult, { exported: 0, skipped: 1, outputDir });
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'sentinel content');

    const overwriteResult = await exportStarsMd({ overwrite: true });
    assert.deepEqual(overwriteResult, { exported: 1, skipped: 0, outputDir });
    assert.notEqual(fs.readFileSync(filePath, 'utf8'), 'sentinel content');
    assert.match(fs.readFileSync(filePath, 'utf8'), /# owner\/repo/);
  });
});

test('exportStarsMd onlyClassified excludes null, blank, unclassified, and unstarred repos', async () => {
  await withIsolatedStarsDataDir(async () => {
    await seedStarsDb([
      BASE_STAR,
      {
        ...BASE_STAR,
        id: 'owner/blank',
        url: 'https://github.com/owner/blank',
        primary_category: '   ',
        primary_domain: 'misc'
      },
      {
        ...BASE_STAR,
        id: 'owner/unclassified',
        url: 'https://github.com/owner/unclassified',
        primary_category: 'unclassified',
        primary_domain: 'misc'
      },
      {
        ...BASE_STAR,
        id: 'owner/nullcat',
        url: 'https://github.com/owner/nullcat',
        primary_category: null,
        primary_domain: 'ops'
      },
      {
        ...BASE_STAR,
        id: 'owner/gone',
        url: 'https://github.com/owner/gone',
        primary_category: 'tool',
        primary_domain: 'devops',
        unstarred_at: '2026-04-13T00:00:00.000Z'
      }
    ]);

    const { starsMdDir } = await import('../src/stars-paths.js');
    const outputDir = starsMdDir();
    const result = await exportStarsMd({ onlyClassified: true });

    assert.deepEqual(result, { exported: 1, skipped: 0, outputDir });
    assert.equal(fs.existsSync(path.join(outputDir, 'fstar_owner_repo.md')), true);
    assert.equal(fs.existsSync(path.join(outputDir, 'fstar_owner_blank.md')), false);
    assert.equal(fs.existsSync(path.join(outputDir, 'fstar_owner_unclassified.md')), false);
    assert.equal(fs.existsSync(path.join(outputDir, 'fstar_owner_nullcat.md')), false);
    assert.equal(fs.existsSync(path.join(outputDir, 'fstar_owner_gone.md')), false);
  });
});
