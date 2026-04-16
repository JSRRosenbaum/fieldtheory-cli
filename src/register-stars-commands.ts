import type { Command } from 'commander';
import type { CliHelpers } from './cli-context.js';
import { resolveEngine } from './engine.js';
import { syncStars } from './stars-sync.js';
import { fetchStarsReadmes } from './stars-fetch-readmes.js';
import { classifyStarsCategoriesWithLlm, classifyStarsDomainsWithLlm } from './stars-classify-llm.js';
import {
  buildStarsIndex,
  searchStars,
  listStars,
  getStarById,
  getStarsStats,
  getStarsCategoryCounts,
  getStarsDomainCounts,
} from './stars-db.js';
import { exportStarsMd } from './stars-md-export.js';
import { starsDataDir, starsCachePath, starsIndexPath, starsMdDir } from './stars-paths.js';
import fs from 'node:fs';

export interface RegisterStarsCommandsDeps {
  program: Command;
  helpers: CliHelpers;
  requireStarsData: () => boolean;
  printStarsDistribution: (counts: Record<string, number>) => void;
  formatStarsDate: (value: string | null | undefined) => string;
  formatStarsNumber: (value: number) => string;
  summarizeTopics: (value: string | null | undefined, limit?: number) => string;
  readStarsMeta: () => Record<string, any> | null;
  ghAuthSummary: () => string;
}

export function registerStarsCommands({
  program,
  helpers,
  requireStarsData,
  printStarsDistribution,
  formatStarsDate,
  formatStarsNumber,
  summarizeTopics,
  readStarsMeta,
  ghAuthSummary,
}: RegisterStarsCommandsDeps): void {
  const { safe, registerPathCommand, registerDistributionCommand } = helpers;

  const ghStars = program
    .command('gh-stars')
    .description('GitHub stars commands');

  ghStars
    .command('sync')
    .description('Sync your GitHub stars into the local Stars cache and index (requires gh auth)')
    .action(safe(async () => {
      process.stderr.write('Syncing GitHub stars with gh api...\n');
      const result = await syncStars({
        buildIndex: buildStarsIndex,
      });
      console.log('');
      console.log(`  Total from GitHub: ${formatStarsNumber(result.total)}`);
      console.log(`  Added:             ${formatStarsNumber(result.added)}`);
      console.log(`  Updated:           ${formatStarsNumber(result.updated)}`);
      console.log(`  Unstarred:         ${formatStarsNumber(result.unstarred)}`);
      console.log(`  Indexed:           ${formatStarsNumber(result.indexed)}`);
      console.log(`  Took:              ${(result.elapsedMs / 1000).toFixed(1)}s`);
      console.log(`  Data:              ${starsDataDir()}`);
    }));

  ghStars
    .command('fetch-readmes')
    .description('Fetch README text and language data for synced GitHub stars (requires gh auth)')
    .option('--limit <n>', 'Only fetch up to N repos', (v: string) => Number(v))
    .option('--concurrency <n>', 'Parallel GitHub API requests', (v: string) => Number(v), 4)
    .option('--force', 'Re-fetch repos even when readme_status is already set', false)
    .option('--no-languages', 'Skip GitHub languages endpoint enrichment')
    .action(safe(async (options) => {
      if (!requireStarsData()) return;
      const result = await fetchStarsReadmes({
        limit: Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined,
        concurrency: Number.isFinite(options.concurrency) && options.concurrency > 0 ? options.concurrency : undefined,
        force: Boolean(options.force),
        fetchLanguages: options.languages !== false,
        onProgress: (done, total, id, status) => {
          process.stderr.write(`  ${done}/${total} ${id} (${status})\n`);
        },
      });
      console.log('');
      console.log(`  Total:      ${formatStarsNumber(result.total)}`);
      console.log(`  README ok:  ${formatStarsNumber(result.ok)}`);
      console.log(`  No README:  ${formatStarsNumber(result.noReadme)}`);
      console.log(`  Failed:     ${formatStarsNumber(result.fail)}`);
      console.log(`  Took:       ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  ghStars
    .command('classify')
    .description('Classify starred GitHub repos by category and domain using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify up to N repos', (v: string) => Number(v))
    .option('--all', 'Re-classify repos that already have values', false)
    .action(safe(async (options) => {
      if (!requireStarsData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

      const catStart = Date.now();
      process.stderr.write('Classifying starred repo categories with LLM (batches of 25)...\n');
      const catResult = await classifyStarsCategoriesWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - catStart) / 1000);
          process.stderr.write(`  Categories: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nEngine: ${catResult.engine}`);
      console.log(`Categories: ${catResult.classified}/${catResult.total} classified${catResult.failed ? ` (${catResult.failed} failed)` : ''}`);

      const domStart = Date.now();
      process.stderr.write('\nClassifying starred repo domains with LLM (batches of 25)...\n');
      const domResult = await classifyStarsDomainsWithLlm({
        engine,
        all: options.all ?? false,
        limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - domStart) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`Domains: ${domResult.classified}/${domResult.total} classified${domResult.failed ? ` (${domResult.failed} failed)` : ''}`);
    }));

  ghStars
    .command('search <query...>')
    .description('Full-text search starred GitHub repos')
    .option('--language <name>', 'Filter by primary language')
    .option('--topic <slug>', 'Filter by repo topic')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 25)
    .action(safe(async (parts: string[], options) => {
      if (!requireStarsData()) return;
      const results = await searchStars({
        query: parts.join(' '),
        language: options.language,
        topic: options.topic,
        category: options.category,
        domain: options.domain,
        limit: options.limit,
      });
      console.log(`\n  ${results.length} results\n`);
      for (const result of results) {
        console.log(`  ★${formatStarsNumber(result.stars)} ${result.id}`);
        console.log(`    ${result.url}`);
        console.log(`    ${result.language ?? '—'} · ${result.primaryCategory ?? '—'} · ${result.primaryDomain ?? '—'}`);
        if (result.description) console.log(`    ${result.description}`);
        if (result.snippet) console.log(`    ${result.snippet}`);
        console.log('');
      }
    }));

  ghStars
    .command('list')
    .description('List starred GitHub repos with filters')
    .option('--query <query>', 'Text query')
    .option('--language <name>', 'Filter by primary language')
    .option('--topic <slug>', 'Filter by repo topic')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--archived', 'Only archived repos')
    .option('--fork', 'Only forked repos')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 50)
    .option('--offset <n>', 'Offset into results', (v: string) => Number(v), 0)
    .option('--json', 'JSON output')
    .action(safe(async (options) => {
      if (!requireStarsData()) return;
      const items = await listStars({
        query: options.query,
        language: options.language,
        topic: options.topic,
        category: options.category,
        domain: options.domain,
        archived: options.archived ? true : undefined,
        fork: options.fork ? true : undefined,
        limit: options.limit,
        offset: options.offset,
      });
      if (options.json) {
        console.log(JSON.stringify(items, null, 2));
        return;
      }
      console.log(`\n  ${items.length} repos\n`);
      for (const item of items) {
        const flags = [item.archived ? 'archived' : '', item.fork ? 'fork' : '', item.readmeStatus ? `readme:${item.readmeStatus}` : '']
          .filter(Boolean)
          .join(' · ');
        console.log(`  ★${formatStarsNumber(item.stars)} ${item.id}`);
        console.log(`    ${item.language ?? '—'} · ${item.primaryCategory ?? '—'} · ${item.primaryDomain ?? '—'}`);
        if (item.description) console.log(`    ${item.description}`);
        if (item.topics) console.log(`    topics: ${summarizeTopics(item.topics)}`);
        console.log(`    starred ${formatStarsDate(item.starredAt)} · pushed ${formatStarsDate(item.pushedAt)}${flags ? ` · ${flags}` : ''}`);
        console.log(`    ${item.url}`);
        console.log('');
      }
    }));

  ghStars
    .command('show <repo>')
    .description('Show one starred GitHub repo in detail')
    .option('--json', 'JSON output')
    .action(safe(async (repo: string, options) => {
      if (!requireStarsData()) return;
      const item = await getStarById(repo);
      if (!item) {
        console.log(`  Repo not found: ${repo}`);
        process.exitCode = 1;
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(item, null, 2));
        return;
      }
      console.log(`${item.id} · ${item.url}`);
      if (item.description) console.log(item.description);
      console.log(`language: ${item.language ?? '—'}`);
      console.log(`stars: ${formatStarsNumber(item.stars)} · forks: ${formatStarsNumber(item.forks)} · open issues: ${formatStarsNumber(item.openIssues)}`);
      console.log(`license: ${item.license ?? '—'} · homepage: ${item.homepage ?? '—'}`);
      console.log(`category: ${item.primaryCategory ?? '—'} · domain: ${item.primaryDomain ?? '—'}`);
      console.log(`starred: ${formatStarsDate(item.starredAt)} · pushed: ${formatStarsDate(item.pushedAt)} · synced: ${formatStarsDate(item.lastSyncedAt)}`);
      if (item.topics) console.log(`topics: ${item.topics}`);
      if (item.languagesJson) console.log(`languages_json: ${item.languagesJson}`);
      if (item.readmeStatus) console.log(`readme_status: ${item.readmeStatus}`);
      if (item.unstarredAt) console.log(`unstarred_at: ${item.unstarredAt}`);
      if (item.readmeText) {
        console.log('\nREADME\n');
        console.log(item.readmeText);
      }
    }));

  ghStars
    .command('stats')
    .description('Show aggregate stats for your starred GitHub repos')
    .action(safe(async () => {
      if (!requireStarsData()) return;
      const stats = await getStarsStats();
      console.log(`\n  Total: ${formatStarsNumber(stats.total)}  Classified: ${formatStarsNumber(stats.classified)}  README ok: ${formatStarsNumber(stats.withReadme)}`);
      console.log(`  Active: ${formatStarsNumber(stats.active)}  Archived: ${formatStarsNumber(stats.archived)}  Forked: ${formatStarsNumber(stats.forked)}`);
      console.log(`  Range: ${formatStarsDate(stats.oldest)} → ${formatStarsDate(stats.newest)}`);
      console.log('\n  Top languages:');
      for (const entry of stats.topLanguages) console.log(`    ${entry.language.padEnd(20)} ${entry.count}`);
      console.log('\n  Top topics:');
      for (const entry of stats.topTopics) console.log(`    ${entry.topic.padEnd(20)} ${entry.count}`);
    }));

  registerDistributionCommand(
    ghStars,
    'categories',
    'Show starred GitHub repo category distribution',
    requireStarsData,
    () => getStarsCategoryCounts(),
    printStarsDistribution,
  );

  registerDistributionCommand(
    ghStars,
    'domains',
    'Show starred GitHub repo domain distribution',
    requireStarsData,
    () => getStarsDomainCounts(),
    printStarsDistribution,
  );

  ghStars
    .command('md')
    .description('Export starred GitHub repos as markdown notes')
    .option('-o, --output <dir>', 'Output directory')
    .option('--overwrite', 'Overwrite existing notes', false)
    .option('--only-classified', 'Only export classified repos', false)
    .action(safe(async (options) => {
      const result = await exportStarsMd({
        outputDir: options.output,
        overwrite: options.overwrite,
        onlyClassified: options.onlyClassified,
      });
      console.log(`\n  Exported ${result.exported} notes (${result.skipped} skipped)`);
      console.log(`  Output:  ${result.outputDir}`);
    }));

  registerPathCommand(ghStars, 'Print the Stars data directory', starsDataDir);

  ghStars
    .command('status')
    .description('Show Stars data, cache/index paths, and sync status')
    .action(safe(async () => {
      const hasData = fs.existsSync(starsCachePath()) || fs.existsSync(starsIndexPath());
      const meta = readStarsMeta();
      const stats = hasData ? await getStarsStats() : null;
      console.log(`\n  Data dir:      ${starsDataDir()}`);
      console.log(`  Cache file:    ${fs.existsSync(starsCachePath()) ? starsCachePath() : '(missing)'}`);
      console.log(`  Search index:  ${fs.existsSync(starsIndexPath()) ? starsIndexPath() : '(missing)'}`);
      console.log(`  Markdown dir:  ${starsMdDir()}`);
      console.log(`  gh auth:      ${ghAuthSummary()}`);
      console.log(`  Last sync:     ${formatStarsDate((meta?.lastSyncedAt as string | undefined) ?? null)}`);
      if (meta) {
        console.log(`  Last sync totals: api=${formatStarsNumber(Number(meta.totalFromApi ?? 0))} added=${formatStarsNumber(Number(meta.added ?? 0))} updated=${formatStarsNumber(Number(meta.updated ?? 0))} unstarred=${formatStarsNumber(Number(meta.unstarred ?? 0))}`);
      }
      if (stats) {
        console.log(`  Indexed repos: ${formatStarsNumber(stats.total)} active (${formatStarsNumber(stats.classified)} classified, ${formatStarsNumber(stats.withReadme)} with README)`);
      } else {
        console.log('  Indexed repos: 0 active');
      }
    }));
}
