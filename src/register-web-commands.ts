import type { Command } from 'commander';
import type { CliHelpers } from './cli-context.js';
import { resolveEngine } from './engine.js';
import { syncWebBookmarks } from './web-sync.js';
import {
  getWebStats,
  listWebBookmarks,
  countWebBookmarks,
  searchWebBookmarks,
  getWebBookmarkById,
  getWebCategoryCounts,
  getWebDomainCounts,
  sampleWebByCategory,
  pruneLowValueWebBookmarks,
} from './web-db.js';
import { classifyWebCategoriesWithLlm, classifyWebDomainsWithLlm } from './web-classify-llm.js';
import { exportWebMd } from './web-md-export.js';
import { fetchWebPages } from './web-fetch-pages.js';
import { fetchWebWayback } from './web-fetch-wayback.js';
import { analyzeWebBookmarks, formatWebSimplifyReportForTest } from './web-simplify.js';
import { exportWebHtml } from './web-export-html.js';
import { webDataDir, bookmarksCachePath, bookmarksIndexPath, webMdDir } from './web-paths.js';
import fs from 'node:fs';

export interface RegisterWebCommandsDeps {
  program: Command;
  helpers: CliHelpers;
  requireWebData: () => boolean;
  printWebDistribution: (counts: Record<string, number>) => void;
  readWebMeta: () => Record<string, any> | null;
  lightpandaSummary: () => string;
  formatStarsDate: (value: string | null | undefined) => string;
}

export function registerWebCommands({
  program,
  helpers,
  requireWebData,
  printWebDistribution,
  readWebMeta,
  lightpandaSummary,
  formatStarsDate,
}: RegisterWebCommandsDeps): void {
  const { safe, registerPathCommand, registerDistributionCommand } = helpers;

  const web = program
    .command('web')
    .description('Browser bookmarks commands');

  web
    .command('sync')
    .description('Sync browser bookmarks into the local Web cache and index')
    .action(safe(async () => {
      const start = Date.now();
      process.stderr.write('Syncing browser bookmarks...\n');
      const result = await syncWebBookmarks({});
      console.log('');
      console.log(`  Chrome:    ${result.chromeFile ? `${result.chromeCount} bookmarks (${result.chromeFile})` : 'no bookmarks file found — skipped'}`);
      console.log(`  Firefox:   ${result.firefoxProfile ? `${result.firefoxCount} bookmarks (${result.firefoxProfile})` : 'no profile found — skipped'}`);
      console.log(`  Merged:    ${result.mergedCount} unique URLs (${result.dedupedFromBoth} present in both)`);
      console.log(`  Indexed:   ${result.recordsIndexed} → ${result.dbPath}`);
      console.log(`  Cache:     ${result.cachePath}`);
      console.log(`  Took:      ${((Date.now() - start) / 1000).toFixed(1)}s`);
    }));

  web
    .command('stats')
    .description('Show aggregate stats for your synced browser bookmarks')
    .action(safe(async () => {
      if (!requireWebData()) return;
      const stats = await getWebStats();
      console.log(`\n  Total: ${stats.total}  Classified: ${stats.classified}  Unique hosts: ${stats.uniqueHosts}`);
      console.log(`  Fetch: ok=${stats.fetchedOk} fail=${stats.fetchedFail} unfetched=${stats.unfetched}`);
      console.log(`  Range: ${formatStarsDate(stats.oldest)} → ${formatStarsDate(stats.newest)}`);
      console.log('\n  By source:');
      for (const [source, count] of Object.entries(stats.bySource)) {
        console.log(`    ${source.padEnd(10)} ${count}`);
      }
      console.log('\n  Top hosts:');
      for (const entry of stats.topHosts) {
        console.log(`    ${entry.host.padEnd(35)} ${entry.count}`);
      }
    }));

  web
    .command('list')
    .description('List synced browser bookmarks with filters')
    .option('-q, --query <text>', 'Substring match on title, fetched text, or URL')
    .option('--host <host>', 'Filter by host')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--source <src>', 'chrome | firefox | both')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 50)
    .option('--offset <n>', 'Offset into results', (v: string) => Number(v), 0)
    .option('--json', 'JSON output')
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const items = await listWebBookmarks({
        query: options.query,
        host: options.host,
        category: options.category,
        domain: options.domain,
        source: options.source,
        limit: options.limit,
        offset: options.offset,
      });
      const total = await countWebBookmarks({
        query: options.query,
        host: options.host,
        category: options.category,
        domain: options.domain,
        source: options.source,
      });
      if (options.json) {
        console.log(JSON.stringify({ total, items }, null, 2));
        return;
      }
      console.log(`\n  Showing ${items.length} of ${total} matching bookmarks\n`);
      for (const item of items) {
        const tag = [item.primaryCategory, item.primaryDomain].filter(Boolean).join('/');
        console.log(`  • ${item.title || '(untitled)'}`);
        console.log(`    ${item.url}`);
        console.log(`    [${item.source}] ${item.host}${tag ? ' · ' + tag : ''}${item.folderPath ? ' · ' + item.folderPath : ''}`);
        console.log('');
      }
    }));

  web
    .command('search <query...>')
    .description('Full-text search across bookmark titles and fetched page content')
    .option('--host <host>', 'Filter by host')
    .option('--category <slug>', 'Filter by primary category')
    .option('--domain <slug>', 'Filter by primary domain')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 25)
    .option('--json', 'JSON output')
    .action(safe(async (parts: string[], options) => {
      if (!requireWebData()) return;
      const query = parts.join(' ');
      const results = await searchWebBookmarks({
        query,
        host: options.host,
        category: options.category,
        domain: options.domain,
        limit: options.limit,
      });
      if (results.length === 0 && !options.json) {
        console.log(`\n  No results for "${query}"\n`);
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }
      console.log(`\n  ${results.length} results for "${query}"\n`);
      for (const result of results) {
        console.log(`  • ${result.title || '(untitled)'}`);
        console.log(`    ${result.url}`);
        console.log(`    [${result.source}] ${result.host}${result.folderPath ? ' · ' + result.folderPath : ''}`);
        if (result.primaryCategory || result.primaryDomain) {
          console.log(`    ${result.primaryCategory ?? '—'} · ${result.primaryDomain ?? '—'}`);
        }
        if (result.snippet) console.log(`    ${result.snippet}`);
        console.log('');
      }
    }));

  web
    .command('show <id>')
    .description('Show one bookmark in detail')
    .option('--json', 'JSON output')
    .action(safe(async (id: string, options) => {
      if (!requireWebData()) return;
      const item = await getWebBookmarkById(id);
      if (!item) {
        console.log(`  Bookmark not found: ${id}`);
        process.exitCode = 1;
        return;
      }
      if (options.json) {
        console.log(JSON.stringify(item, null, 2));
        return;
      }
      console.log(`${item.title || '(untitled)'} · ${item.url}`);
      console.log(`id: ${item.id}`);
      console.log(`source: ${item.source}`);
      console.log(`host: ${item.host}`);
      console.log(`folder: ${item.folderPath ?? '—'}`);
      console.log(`date_added: ${item.dateAdded ?? '—'}`);
      console.log(`fetched: ${item.fetchedStatus ?? 'never'}${item.fetchedAt ? ' @ ' + item.fetchedAt : ''}`);
      console.log(`category: ${item.primaryCategory ?? '—'}`);
      console.log(`domain: ${item.primaryDomain ?? '—'}`);
      if (item.waybackUrl) console.log(`wayback: ${item.waybackUrl}`);
      if (item.fetchedTitle) console.log(`page_title: ${item.fetchedTitle}`);
      if (item.fetchedText) console.log(`page_excerpt: ${item.fetchedText.slice(0, 240).replace(/\s+/g, ' ')}${item.fetchedText.length > 240 ? '…' : ''}`);
    }));

  registerDistributionCommand(
    web,
    'categories',
    'Show browser bookmark category distribution',
    requireWebData,
    () => getWebCategoryCounts(),
    printWebDistribution,
  );

  registerDistributionCommand(
    web,
    'domains',
    'Show browser bookmark domain distribution',
    requireWebData,
    () => getWebDomainCounts(),
    printWebDistribution,
  );

  web
    .command('sample <category>')
    .description('Sample bookmarks from a category')
    .option('--limit <n>', 'Max results', (v: string) => Number(v), 10)
    .action(safe(async (category: string, options) => {
      if (!requireWebData()) return;
      const items = await sampleWebByCategory(category, options.limit);
      if (items.length === 0) {
        console.log(`  No bookmarks with category "${category}".`);
        return;
      }
      for (const item of items) {
        console.log(`  • ${item.title || '(untitled)'}  [${item.host}]`);
        console.log(`    ${item.url}`);
      }
    }));

  web
    .command('classify')
    .description('Classify browser bookmarks by category and domain using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify N bookmarks', (v: string) => Number(v))
    .option('--all', 'Re-classify everything', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;

      const catStart = Date.now();
      process.stderr.write('Classifying browser bookmark categories with LLM (batches of 30)...\n');
      const catResult = await classifyWebCategoriesWithLlm({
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
      process.stderr.write('\nClassifying browser bookmark domains with LLM...\n');
      const domResult = await classifyWebDomainsWithLlm({
        engine,
        all: options.all ?? false,
        selectIds: catResult.classifiedIds.length > 0 ? catResult.classifiedIds : undefined,
        limit: catResult.classifiedIds.length > 0 ? undefined : limit,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - domStart) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`Domains: ${domResult.classified}/${domResult.total} classified${domResult.failed ? ` (${domResult.failed} failed)` : ''}`);
    }));

  web
    .command('classify-domains')
    .description('Classify browser bookmarks by subject domain only using LLM (requires claude or codex CLI)')
    .option('--limit <n>', 'Only classify N bookmarks', (v: string) => Number(v))
    .option('--all', 'Re-classify everything', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const engine = await resolveEngine();
      const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;
      const start = Date.now();
      process.stderr.write('Classifying browser bookmark domains with LLM...\n');
      const result = await classifyWebDomainsWithLlm({
        engine,
        limit,
        all: options.all ?? false,
        onBatch: (done: number, total: number) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          const elapsed = Math.round((Date.now() - start) / 1000);
          process.stderr.write(`  Domains: ${done}/${total} (${pct}%) │ ${elapsed}s elapsed\n`);
        },
      });
      console.log(`\nEngine: ${result.engine}`);
      console.log(`Domains: ${result.classified}/${result.total} classified${result.failed ? ` (${result.failed} failed)` : ''}`);
    }));

  web
    .command('md')
    .description('Export browser bookmarks as markdown notes')
    .option('-o, --output <dir>', 'Output directory')
    .option('--overwrite', 'Overwrite existing notes', false)
    .option('--only-classified', 'Only export classified bookmarks', false)
    .option('--skip-low-value', 'Skip low-value bookmarks', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const result = await exportWebMd({
        outputDir: options.output,
        overwrite: options.overwrite,
        onlyClassified: options.onlyClassified,
        skipLowValue: options.skipLowValue,
      });
      console.log(`\n  Exported ${result.exported} notes (${result.skipped} skipped)`);
      console.log(`  Output:  ${result.outputDir}`);
    }));

  web
    .command('fetch-pages')
    .description('Fetch bookmark pages via Lightpanda and store extracted text')
    .option('--limit <n>', 'Maximum bookmarks to fetch this run', (v: string) => Number(v))
    .option('--concurrency <n>', 'Parallel Lightpanda processes', (v: string) => Number(v), 4)
    .option('--timeout <ms>', 'Per-page timeout in milliseconds', (v: string) => Number(v), 30000)
    .option('--host <host>', 'Only fetch bookmarks from this host')
    .option('--force', 'Re-fetch even bookmarks that already have content', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const start = Date.now();
      let lastReport = start;
      const result = await fetchWebPages({
        limit: options.limit,
        concurrency: options.concurrency,
        timeoutMs: options.timeout,
        hostFilter: options.host,
        force: Boolean(options.force),
        onProgress: (done, total, url, status) => {
          const now = Date.now();
          if (now - lastReport >= 1000 || done === total) {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const elapsed = Math.round((now - start) / 1000);
            process.stderr.write(`  ${done}/${total} (${pct}%) | ${elapsed}s | ${status} | ${url.slice(0, 60)}\n`);
            lastReport = now;
          }
        },
      });
      console.log('');
      console.log(`  Fetched: ${result.ok}/${result.total} ok, ${result.fail} failed, ${result.timeout} timed out`);
      console.log(`  Took:    ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  web
    .command('fetch-wayback')
    .description('Recover dead bookmark content via the Wayback Machine')
    .option('--limit <n>', 'Maximum bookmarks to attempt', (v: string) => Number(v))
    .option('--concurrency <n>', 'Parallel workers', (v: string) => Number(v), 2)
    .option('--timeout <ms>', 'Per-page timeout in milliseconds', (v: string) => Number(v), 30000)
    .option('--max-age-days <n>', 'Skip snapshots older than N days', (v: string) => Number(v))
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const start = Date.now();
      let lastReport = start;
      const result = await fetchWebWayback({
        limit: options.limit,
        concurrency: options.concurrency,
        timeoutMs: options.timeout,
        maxAgeDays: options.maxAgeDays,
        onProgress: (done, total, url, status) => {
          const now = Date.now();
          if (now - lastReport >= 2000 || done === total) {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const elapsed = Math.round((now - start) / 1000);
            process.stderr.write(`  ${done}/${total} (${pct}%) | ${elapsed}s | ${status} | ${url.slice(0, 55)}\n`);
            lastReport = now;
          }
        },
      });
      console.log('');
      console.log(`  Recovered:    ${result.recovered}/${result.total} via Wayback snapshots`);
      console.log(`  No snapshot:  ${result.noSnapshot}`);
      console.log(`  Failed:       ${result.failed}`);
      console.log(`  Took:         ${(result.elapsedMs / 1000).toFixed(1)}s`);
    }));

  web
    .command('prune')
    .description('Mark low-value browser bookmarks so classify can skip them')
    .action(safe(async () => {
      if (!requireWebData()) return;
      const result = await pruneLowValueWebBookmarks();
      console.log('');
      console.log(`  Pruned ${result.total} low-value bookmarks:`);
      console.log(`    login pages:    ${result.loginPages}`);
      console.log(`    dashboards:     ${result.dashboards}`);
      console.log(`    untitled:       ${result.untitled}`);
      console.log(`    junk hosts:     ${result.junkHosts}`);
      console.log(`    craigslist:     ${result.craigslist}`);
      console.log(`    empty content:  ${result.emptyContent}`);
    }));

  web
    .command('simplify')
    .description('Analyze your browser bookmark library: dead links, duplicates, low-value, reorganization ideas')
    .option('--propose-taxonomy', 'Use LLM to propose a folder hierarchy', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const engine = options.proposeTaxonomy ? await resolveEngine() : undefined;
      process.stderr.write('Analyzing browser bookmarks...\n');
      const report = await analyzeWebBookmarks({
        proposeTaxonomy: options.proposeTaxonomy,
        engine,
      });
      console.log(formatWebSimplifyReportForTest(report));
    }));

  web
    .command('export')
    .description('Export browser bookmarks as Netscape HTML organized by the current taxonomy mapping')
    .option('-o, --output <path>', 'Output file path', 'bookmarks-reorganized.html')
    .option('--prune-dead', 'Exclude dead links', false)
    .option('--prune-low-value', 'Exclude low-value bookmarks', false)
    .option('--include-wayback', 'Use Wayback URLs for recovered dead links', false)
    .option('--keep-originals', 'Also include bookmarks under their original browser folders', false)
    .action(safe(async (options) => {
      if (!requireWebData()) return;
      const result = await exportWebHtml({
        pruneDead: options.pruneDead,
        pruneLowValue: options.pruneLowValue,
        includeWayback: options.includeWayback,
        keepOriginalFolders: options.keepOriginals,
      });
      fs.writeFileSync(options.output, result.html, 'utf8');
      console.log(`\n  Exported ${result.count} bookmarks → ${options.output}`);
    }));

  registerPathCommand(web, 'Print the Web data directory', webDataDir);

  web
    .command('status')
    .description('Show Web data, cache/index paths, and sync status')
    .action(safe(async () => {
      const hasData = fs.existsSync(bookmarksCachePath()) || fs.existsSync(bookmarksIndexPath());
      const meta = readWebMeta();
      const stats = hasData ? await getWebStats() : null;
      console.log(`\n  Data dir:           ${webDataDir()}`);
      console.log(`  Cache file:         ${fs.existsSync(bookmarksCachePath()) ? bookmarksCachePath() : '(missing)'}`);
      console.log(`  Search index:       ${fs.existsSync(bookmarksIndexPath()) ? bookmarksIndexPath() : '(missing)'}`);
      console.log(`  Markdown dir:       ${webMdDir()}`);
      console.log(`  Lightpanda:         ${lightpandaSummary()}`);
      console.log(`  Last sync:          ${formatStarsDate((meta?.lastSyncedAt as string | undefined) ?? null)}`);
      if (meta) {
        console.log(`  Last sync totals:   chrome=${Number(meta.chromeCount ?? 0)} firefox=${Number(meta.firefoxCount ?? 0)} merged=${Number(meta.mergedCount ?? 0)} both=${Number(meta.dedupedFromBoth ?? 0)}`);
      }
      console.log(`  Indexed bookmarks:  ${stats ? `${stats.total} (${stats.classified} classified, ${stats.fetchedOk} fetched)` : '0'}`);
    }));
}
