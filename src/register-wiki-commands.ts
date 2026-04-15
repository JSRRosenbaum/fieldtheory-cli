import type { Command, Option } from 'commander';
import type { CliHelpers } from './cli-context.js';
import { exportBookmarks } from './md-export.js';
import { compileMd } from './md.js';
import { cleanWikiFences } from './md-fence.js';
import { askMd } from './md-ask.js';
import { lintMd, fixLintIssues } from './md-lint.js';
import { mdDir } from './paths.js';

export interface RegisterWikiCommandsDeps {
  program: Command;
  helpers: CliHelpers;
  engineOption: () => Option;
  requireIndex: () => boolean;
}

export function registerWikiCommands({
  program,
  helpers,
  engineOption,
  requireIndex,
}: RegisterWikiCommandsDeps): void {
  const { safe, createSpinner } = helpers;

  program
    .command('md')
    .description('Export bookmarks as individual markdown files')
    .option('--force', 'Re-export all bookmarks (overwrite existing files)')
    .action(safe(async (options) => {
      if (!requireIndex()) return;
      let lastLine = '';
      const spinner = createSpinner(() => lastLine);
      const result = await exportBookmarks({
        force: options.force,
        onProgress: (s) => {
          lastLine = s;
          spinner.update();
        },
      });
      spinner.stop();
      const skippedNote = result.skipped > 0 ? ` (${result.skipped} already existed)` : '';
      console.log(`Exported ${result.exported}/${result.total} bookmarks${skippedNote}`);
      console.log(`  ${result.elapsed}s elapsed`);
      console.log(`\n  Open in your markdown viewer:\n  ${mdDir()}`);
    }));

  program
    .command('wiki')
    .description('Compile Karpathy-style markdown wiki from bookmarks (requires claude or codex CLI on PATH)')
    .option('--full', 'Recompile all pages (ignore incremental cache)')
    .option('--clean', 'Strip leftover LLM code fences from existing wiki pages (no compile)')
    .addOption(engineOption())
    .action(safe(async (options) => {
      if (!requireIndex()) return;

      if (options.clean) {
        const fence = await cleanWikiFences({ backup: true });
        if (fence.fixed === 0) {
          console.log(`  ✓ All ${fence.scanned} wiki pages are clean. Nothing to fix.`);
          return;
        }
        console.log(`  ✓ Tidied ${fence.fixed} of ${fence.scanned} wiki pages`);
        if (fence.backupDir) {
          console.log(`  Backups: ${fence.backupDir}`);
        }
        console.log('  Fixed files:');
        for (const f of fence.fixedFiles) console.log(`    ${f}`);
        return;
      }

      const start = Date.now();
      const onSigint = () => {
        console.log('\n  Interrupted. Your data is safe — progress has been saved.');
        console.log('  Run the same command again to pick up where you left off.\n');
        process.exit(0);
      };
      process.once('SIGINT', onSigint);
      try {
        const result = await compileMd({
          full: options.full,
          engineOverride: options.engine ? String(options.engine) : undefined,
          onProgress: (s) => process.stderr.write(s + '\n'),
        });
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        const failed = result.pagesFailed > 0 ? ` failed=${result.pagesFailed}` : '';
        if (result.aborted) {
          console.log(`Aborted (${elapsed}s) — engine=${result.engine} created=${result.pagesCreated} updated=${result.pagesUpdated}${failed}`);
          console.log(`\n  Too many consecutive failures. Check that \`${result.engine}\` is authenticated and not rate-limited, then rerun \`ft wiki\`.`);
          process.exitCode = 1;
        } else {
          console.log(`Done (${elapsed}s) — engine=${result.engine} created=${result.pagesCreated} updated=${result.pagesUpdated} skipped=${result.pagesSkipped}${failed} total=${result.totalPages}`);
          if (result.pagesFailed > 0) {
            console.log(`\n  ${result.pagesFailed} page(s) failed — re-run ft wiki to retry them.`);
          }
        }
        console.log(`\n  Open in your markdown viewer:\n  ${mdDir()}`);
      } finally {
        process.removeListener('SIGINT', onSigint);
      }
    }));

  program
    .command('ask')
    .description('Ask a question against the markdown knowledge base')
    .argument('<question>', 'The question to answer')
    .option('--save', 'Save the answer as a concept page')
    .option('--json', 'Output JSON instead of text')
    .action(safe(async (question, options) => {
      if (!requireIndex()) return;
      let lastLine = '';
      const spinner = createSpinner(() => lastLine);
      const result = await askMd(question, {
        save: options.save,
        onProgress: (s) => {
          lastLine = s;
          spinner.update();
        },
      });
      spinner.stop();

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`\n${result.answer}`);
        if (result.pagesRead.length > 0) {
          console.log(`\nSources: ${result.pagesRead.join(', ')}`);
        }
        if (result.wikiUpdates.length > 0) {
          console.log('\nSuggested updates:');
          for (const u of result.wikiUpdates) console.log(`  - ${u}`);
        }
        if (result.savedAs) {
          console.log(`\nSaved to: ${result.savedAs}`);
        }
      }
    }));

  program
    .command('lint')
    .description('Health-check the markdown knowledge base')
    .option('--fix', 'Auto-fix fixable issues with targeted recompile')
    .option('--json', 'Output JSON instead of text')
    .action(safe(async (options) => {
      if (!requireIndex()) return;
      const result = await lintMd();

      if (options.fix && result.issues.some((i) => i.fixable)) {
        console.log('Fixing issues...');
        const fixed = await fixLintIssues(result.issues);
        console.log(`Fixed ${fixed} pages.`);
        return;
      }

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      console.log(`Pages: ${result.stats.totalPages}  Links: ${result.stats.totalLinks}  Health: ${result.stats.healthScore}%`);
      if (result.issues.length === 0) {
        console.log('No issues found.');
      } else {
        for (const issue of result.issues) {
          const page = issue.page ? ` ${issue.page}` : '';
          const fix = issue.fixable ? ' (fixable)' : '';
          console.log(`  [${issue.type}]${page}: ${issue.detail}${fix}`);
        }
      }
    }));
}
