import type { Command } from 'commander';
import type { CliHelpers } from './cli-context.js';
import { resolveEngine } from './engine.js';
import { syncHn } from './hn-sync.js';
import {
  getHnStats,
  searchHnStories,
  listHnStories,
  getHnCategoryCounts,
  getHnDomainCounts,
} from './hn-db.js';
import { exportHnMd } from './hn-md-export.js';
import { hnDataDir } from './hn-paths.js';
import { classifyHnCategoriesWithLlm, classifyHnDomainsWithLlm } from './hn-classify-llm.js';
import { getHnStatusView, formatHnStatus } from './hn-status.js';

export interface RegisterHnCommandsDeps {
  program: Command;
  helpers: CliHelpers;
  requireHnData: () => boolean;
  printHnDistribution: (counts: Record<string, number>) => void;
}

export function registerHnCommands({
  program,
  helpers,
  requireHnData,
  printHnDistribution,
}: RegisterHnCommandsDeps): void {
  const { safe, registerPathCommand, registerDistributionCommand } = helpers;

  const hn = program
    .command('hn')
    .description('Hacker News commands');

  hn
    .command('sync')
    .description('Sync Hacker News favorites and, when auth is available, upvoted stories')
    .option('-u, --username <id>', 'Your HN username (optional when Firefox HN session can be inferred)')
    .option('--cookie <value>', 'HN user cookie for authenticated upvoted sync (favorites are public)')
    .option('--firefox-profile-dir <path>', 'Firefox profile directory to read the HN cookie from')
    .option('--no-upvoted', 'Skip upvoted stories (best-effort by default)')
    .option('--no-favorites', 'Skip favorites (favorites are public)')
    .addHelpText('after', `

Auth:
  Favorites are public and always sync without a cookie.
  Upvoted stories are best-effort: ft first checks Firefox for the HN user cookie,
  or you can pass it directly with --cookie.
  If Firefox uses a non-default profile, pass --firefox-profile-dir.
  If no cookie is available, sync still succeeds and skips upvoted stories.
`)
    .action(safe(async (options) => {
      const result = await syncHn({
        username: options.username,
        cookie: options.cookie,
        firefoxProfileDir: options.firefoxProfileDir,
        skipUpvoted: options.upvoted === false,
        skipFavorites: options.favorites === false,
        onProgress: (msg) => process.stderr.write(`  ${msg}\n`),
      });

      console.log('');
      console.log(`  Favorites:  ${result.favoritesCount}`);
      console.log(`  Upvoted:    ${result.upvotedCount}`);
      console.log(`  Total:      ${result.totalStories} unique stories`);
      console.log(`  Enriched:   ${result.enriched} (${result.failed} failed)`);
      console.log(`  Took:       ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  hn
    .command('status')
    .description('Show Hacker News sync status and data location')
    .action(safe(async () => {
      const view = await getHnStatusView();
      console.log(formatHnStatus(view));
    }));

  hn
    .command('stats')
    .description('Show Hacker News story stats')
    .action(safe(async () => {
      if (!requireHnData()) return;
      const stats = await getHnStats();
      console.log(`\n  Total: ${stats.total}  Classified: ${stats.classified}  Avg score: ${stats.avgScore}`);
      console.log(`  Range: ${stats.oldest?.slice(0, 10) ?? '?'} → ${stats.newest?.slice(0, 10) ?? '?'}`);
      console.log('\n  Top hosts:');
      for (const host of stats.topHosts) console.log(`    ${host.host.padEnd(35)} ${host.count}`);
      console.log('\n  Top submitters you upvoted:');
      for (const author of stats.topAuthors) console.log(`    ${author.author.padEnd(25)} ${author.count}`);
    }));

  hn
    .command('search <query...>')
    .description('Full-text search Hacker News stories')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 25)
    .action(safe(async (parts: string[], options) => {
      if (!requireHnData()) return;
      const results = await searchHnStories(parts.join(' '), options.limit);
      console.log(`\n  ${results.length} results\n`);
      for (const result of results) {
        console.log(`  ▲${result.score} ${result.title}`);
        console.log(`    ${result.url || result.hn_url}  [${result.host}] ${result.author ?? ''}`);
        if (result.primary_category || result.primary_domain) {
          console.log(`    ${result.primary_category ?? '—'} · ${result.primary_domain ?? '—'}`);
        }
        if (result.snip) console.log(`    ${result.snip}`);
        console.log('');
      }
    }));

  hn
    .command('list')
    .description('List Hacker News stories')
    .option('--host <h>', 'Filter by host')
    .option('--category <c>', 'Filter by primary category')
    .option('--domain <d>', 'Filter by primary domain')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 50)
    .action(safe(async (options) => {
      if (!requireHnData()) return;
      const items = await listHnStories(options);
      console.log(`\n  ${items.length} stories\n`);
      for (const item of items) {
        console.log(`  ▲${item.score} ${item.title}  [${item.host}]`);
        console.log(`    ${item.url || item.hn_url}`);
        if (item.primary_category || item.primary_domain) {
          console.log(`    ${item.primary_category ?? '—'} · ${item.primary_domain ?? '—'}`);
        }
        console.log('');
      }
    }));

  hn
    .command('classify')
    .description('Classify Hacker News stories by category and domain using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify N stories', (v: string) => Number(v))
    .option('--all', 'Re-classify everything', false)
    .action(safe(async (options) => {
      if (!requireHnData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

      const catStart = Date.now();
      process.stderr.write('Classifying HN categories with LLM (batches of 30)...\n');
      const catResult = await classifyHnCategoriesWithLlm({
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
      process.stderr.write('\nClassifying HN domains with LLM (batches of 30)...\n');
      const domResult = await classifyHnDomainsWithLlm({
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

  registerDistributionCommand(
    hn,
    'categories',
    'Show Hacker News category distribution',
    requireHnData,
    () => getHnCategoryCounts(),
    printHnDistribution,
  );

  registerDistributionCommand(
    hn,
    'domains',
    'Show Hacker News domain distribution',
    requireHnData,
    () => getHnDomainCounts(),
    printHnDistribution,
  );

  hn
    .command('md')
    .description('Export Hacker News stories as markdown notes')
    .option('-o, --output <dir>', 'Output directory')
    .option('--overwrite', 'Overwrite existing notes', false)
    .option('--only-classified', 'Only export classified stories', false)
    .action(safe(async (options) => {
      const result = await exportHnMd({
        outputDir: options.output,
        overwrite: options.overwrite,
        onlyClassified: options.onlyClassified,
      });
      console.log(`\n  Exported ${result.exported} notes (${result.skipped} skipped)`);
      console.log(`  Output:  ${result.outputDir}`);
    }));

  registerPathCommand(hn, 'Print the Hacker News data directory path', hnDataDir);
}
