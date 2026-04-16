# FT CLI Structure Refactor Plan

> **For Hermes:** Use direct, visible work in small chunks. Prefer targeted edits and focused verification over opaque delegation. Keep commits small and branch-safe.

**Goal:** Split FT’s oversized CLI and adjacent hotspots into smaller registration modules so the codebase is easier to reason about, change, and review without altering user-facing behavior.

**Architecture:** Keep `src/cli.ts` as a thin bootstrap/composition root. Move command registration into focused modules that receive a shared dependency/context object instead of reaching into globals. Do this incrementally, preserving the current on-core architecture (`extensions-core` + source extensions) and verifying each extraction with existing CLI tests.

**Tech Stack:** TypeScript, Commander, Node.js, tsx test runner, existing namespace modules (`hn`, `gh-stars`, `web`, and parallel `reddit`).

---

## Scope and sequencing

This plan is intentionally phased:

1. Shrink `src/cli.ts` without changing behavior.
2. Extract only registration/orchestration first, not business logic.
3. Reuse current test coverage (`tests/*-cli.test.ts`) as the guardrail.
4. Only after the CLI is split cleanly, consider deeper module splits (`graphql-bookmarks.ts`, `bookmarks-db.ts`).

Primary implementation basis:
- `/home/joseph/git/fieldtheory-cli-web-on-core`

Parallel follow-up branch once the pattern is proven:
- `/home/joseph/git/fieldtheory-cli-reddit-on-core`

---

## Phase 1: Create a thin CLI composition pattern on web-on-core

### Task 1: Add a CLI context type file

**Objective:** Define a shared typed context for command registration modules so extracted files do not depend on hidden globals.

**Files:**
- Create: `src/cli-context.ts`
- Modify later: `src/cli.ts`
- Test: existing CLI tests only

**Step 1: Create the context file**

Create `src/cli-context.ts` with exported interfaces only. Start small — just what the first extracted module needs.

Suggested shape:

```ts
import type { Command, Option } from 'commander';

export interface CliHelpers {
  safe: (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>;
  registerPathCommand: (namespace: Command, description: string, getPath: () => string) => void;
  registerDistributionCommand: (
    namespace: Command,
    name: 'categories' | 'domains',
    description: string,
    requireData: () => boolean,
    loadCounts: () => Promise<Record<string, number>>,
    printCounts: (counts: Record<string, number>) => void,
  ) => void;
}

export interface CliSharedFormatting {
  formatStarsDate: (value: string | null | undefined) => string;
  formatStarsNumber: (value: number | null | undefined) => string;
}

export interface CliSharedOptions {
  engineOption: () => Option;
}
```

Do not over-generalize yet. Add only the fields needed by the first extracted modules.

**Step 2: Build**

Run:

```bash
npm run build
```

Expected: pass.

**Step 3: Commit**

```bash
git add src/cli-context.ts
git commit -m "refactor: add cli registration context types"
```

---

### Task 2: Extract HN command registration module

**Objective:** Prove the extraction pattern on the smallest mature namespace.

**Files:**
- Create: `src/register-hn-commands.ts`
- Modify: `src/cli.ts`
- Test: `tests/hn-cli.test.ts`

**Step 1: Create the registration module**

Create `src/register-hn-commands.ts`.

Move only the HN registration block currently starting around:
- `src/cli.ts:1636` (`// ── hn ──`)

Export a function like:

```ts
export interface RegisterHnCommandsDeps {
  program: Command;
  helpers: CliHelpers;
  engineOption: () => Option;
  resolveEngine: typeof resolveEngine;
  syncHn: typeof syncHn;
  getHnStats: typeof getHnStats;
  searchHnStories: typeof searchHnStories;
  listHnStories: typeof listHnStories;
  getHnCategoryCounts: typeof getHnCategoryCounts;
  getHnDomainCounts: typeof getHnDomainCounts;
  exportHnMd: typeof exportHnMd;
  hnDataDir: typeof hnDataDir;
  requireHnData: () => boolean;
  printHnDistribution: (counts: Record<string, number>) => void;
  getHnStatusView: typeof getHnStatusView;
  formatHnStatus: typeof formatHnStatus;
  classifyHnCategoriesWithLlm: typeof classifyHnCategoriesWithLlm;
  classifyHnDomainsWithLlm: typeof classifyHnDomainsWithLlm;
}

export function registerHnCommands(deps: RegisterHnCommandsDeps): void {
  const hn = deps.program
    .command('hn')
    .description('Hacker News commands');

  // move the existing HN block here with deps.* substitutions
}
```

Keep the implementation as close as possible to the current behavior. This is a move/extract, not a redesign.

**Step 2: Replace the inline HN block in `src/cli.ts`**

In `src/cli.ts`, import `registerHnCommands` and replace the entire HN section with one call.

Example:

```ts
registerHnCommands({
  program,
  helpers: { safe, registerPathCommand, registerDistributionCommand },
  engineOption,
  resolveEngine,
  syncHn,
  getHnStats,
  searchHnStories,
  listHnStories,
  getHnCategoryCounts,
  getHnDomainCounts,
  exportHnMd,
  hnDataDir,
  requireHnData,
  printHnDistribution,
  getHnStatusView,
  formatHnStatus,
  classifyHnCategoriesWithLlm,
  classifyHnDomainsWithLlm,
});
```

**Step 3: Run focused tests**

```bash
npx tsx --test tests/hn-cli.test.ts && npm run build
```

Expected: pass.

**Step 4: Commit**

```bash
git add src/register-hn-commands.ts src/cli.ts
git commit -m "refactor: extract hn cli registration"
```

---

### Task 3: Extract Stars command registration module

**Objective:** Apply the same pattern to `gh-stars` and confirm the shared helper structure scales.

**Files:**
- Create: `src/register-stars-commands.ts`
- Modify: `src/cli.ts`
- Test: `tests/stars-cli.test.ts`

**Step 1: Create the registration module**

Move the `gh-stars` block currently beginning around:
- `src/cli.ts:1818`

Use the same pattern as HN:

```ts
export function registerStarsCommands(deps: RegisterStarsCommandsDeps): void {
  const ghStars = deps.program
    .command('gh-stars')
    .description('GitHub Stars commands');

  // move existing block here
}
```

Dependencies should include:
- sync/search/list/show/stats/classify/export functions
- path helpers
- status readers / meta readers
- shared helpers (`safe`, `registerPathCommand`, `registerDistributionCommand`)
- shared formatting helpers (`formatStarsDate`, `formatStarsNumber`)
- local helpers like `ghAuthSummary`, `readStarsMeta`, `requireStarsData`, `printStarsDistribution`

Do not try to abstract Stars and Web together yet. Just extract the block cleanly.

**Step 2: Replace inline block in `src/cli.ts`**

Call `registerStarsCommands(...)` from the composition root.

**Step 3: Verify**

```bash
npx tsx --test tests/stars-cli.test.ts tests/bookmarks-service.test.ts && npm run build
```

Expected: pass.

**Step 4: Commit**

```bash
git add src/register-stars-commands.ts src/cli.ts
git commit -m "refactor: extract stars cli registration"
```

---

### Task 4: Extract Web command registration module

**Objective:** Remove the heaviest source extension block from `src/cli.ts`.

**Files:**
- Create: `src/register-web-commands.ts`
- Modify: `src/cli.ts`
- Test: `tests/web-cli.test.ts`

**Step 1: Create module**

Move the block currently beginning around:
- `src/cli.ts:2089`

Export:

```ts
export function registerWebCommands(deps: RegisterWebCommandsDeps): void {
  const web = deps.program
    .command('web')
    .description('Browser bookmarks commands');

  // existing web block
}
```

Dependencies should include:
- sync/list/search/show/stats/classify/fetch/export/simplify functions
- path/meta helpers
- `lightpandaSummary`, `readWebMeta`, `requireWebData`, `printWebDistribution`
- shared helpers and formatting helpers

**Step 2: Replace inline web block in `src/cli.ts`**

Insert one `registerWebCommands(...)` call.

**Step 3: Verify**

```bash
npx tsx --test tests/web-cli.test.ts tests/stars-cli.test.ts tests/bookmarks-service.test.ts && npm run build
```

Expected: pass.

**Step 4: Commit**

```bash
git add src/register-web-commands.ts src/cli.ts
git commit -m "refactor: extract web cli registration"
```

---

## Phase 2: Shrink base/X CLI in place

### Task 5: Group base command sections inside `src/cli.ts`

**Objective:** Improve local readability before any deeper extraction of base commands.

**Files:**
- Modify: `src/cli.ts`
- Test: `tests/cli.test.ts`

**Step 1: Add internal section markers only**

Group the remaining base/X command surface into explicit sections:
- sync/auth
- search/browse
- classification/model
- wiki/knowledge base
- utilities/skill

Do not move logic yet. Just make the remaining file easier to navigate.

**Step 2: Verify no behavior drift**

```bash
npx tsx --test tests/cli.test.ts && npm run build
```

**Step 3: Commit**

```bash
git add src/cli.ts
git commit -m "style: clarify base cli command sections"
```

---

### Task 6: Extract wiki/knowledge commands

**Objective:** Peel off one coherent base feature area that is independent of sync/search.

**Files:**
- Create: `src/register-wiki-commands.ts`
- Modify: `src/cli.ts`
- Test: `tests/cli.test.ts`, wiki-related tests if present

**Step 1: Extract `md`, `wiki`, `ask`, and `lint`**

These already form a natural cluster and are easier than sync.

Export:

```ts
export function registerWikiCommands(deps: RegisterWikiCommandsDeps): void {
  // attach md, wiki, ask, lint directly to deps.program
}
```

**Step 2: Replace inline block in `src/cli.ts`**

**Step 3: Verify**

```bash
npx tsx --test tests/cli.test.ts && npm run build
```

**Step 4: Commit**

```bash
git add src/register-wiki-commands.ts src/cli.ts
git commit -m "refactor: extract wiki cli registration"
```

---

### Task 7: Extract skill/model utility commands

**Objective:** Remove low-risk utility commands from the bootstrap file.

**Files:**
- Create: `src/register-utility-commands.ts`
- Modify: `src/cli.ts`
- Test: `tests/cli.test.ts`, `tests/engine.test.ts`, skill tests if present

**Step 1: Extract**
- `model`
- `skill`
- any other pure utility commands that do not depend on the big sync orchestration state

**Step 2: Verify**

```bash
npx tsx --test tests/cli.test.ts tests/engine.test.ts && npm run build
```

**Step 3: Commit**

```bash
git add src/register-utility-commands.ts src/cli.ts
git commit -m "refactor: extract utility cli registration"
```

---

## Phase 3: Extend the proven pattern to Reddit

### Task 8: Mirror the registration pattern on reddit-on-core

**Objective:** Keep the branch family structurally consistent after the Web branch proves the pattern.

**Files:**
- Modify: `/home/joseph/git/fieldtheory-cli-reddit-on-core/src/cli.ts`
- Create there:
  - `src/cli-context.ts` (if not yet copied over)
  - `src/register-hn-commands.ts` (optional if cherry-picked from web branch)
  - `src/register-stars-commands.ts`
  - `src/register-reddit-commands.ts`

**Step 1: Port the extracted shared pattern from web-on-core**

Prefer cherry-picking or manual copy of the proven non-web extraction commits rather than re-inventing.

**Step 2: Extract Reddit block only after shared pattern exists**

Create `src/register-reddit-commands.ts` and move the Reddit block into it.

**Step 3: Verify**

```bash
cd /home/joseph/git/fieldtheory-cli-reddit-on-core
npx tsx --test tests/reddit-cli.test.ts tests/stars-cli.test.ts tests/bookmarks-service.test.ts && npm run build
```

**Step 4: Commit**

```bash
git add src/cli.ts src/cli-context.ts src/register-*.ts
git commit -m "refactor: extract reddit cli registration"
```

---

## Phase 4: Finish consistency and harden against drift

### Task 9: Add a CLI registration smoke matrix test

**Objective:** Ensure future refactors do not silently drop namespace commands.

**Files:**
- Create or modify: `tests/cli.test.ts` or a new `tests/cli-registration.test.ts`

**Step 1: Add a structural registration test**

Check that the integrated branch registers:
- base commands: `sync`, `search`, `stats`, `status`, `path`, `md`, `wiki`, `ask`, `lint`, `skill`
- namespace roots: `hn`, `gh-stars`, `web`

On `reddit-on-core`, also assert `reddit`.

**Step 2: Verify**

```bash
npx tsx --test tests/cli.test.ts && npm run build
```

**Step 3: Commit**

```bash
git add tests/cli.test.ts
git commit -m "test: harden cli registration coverage"
```

---

### Task 10: Capture the remaining big-file follow-up plan in-repo

**Objective:** Leave a durable next-step note for `graphql-bookmarks.ts` and `bookmarks-db.ts`.

**Files:**
- Modify this plan or add a sibling plan under `docs/plans/`

**Step 1: Add a short follow-up section**

Document the next decomposition targets:
- `src/graphql-bookmarks.ts`
  - split fetch/cursors
  - split response parsing
  - split folder sync
  - split gap fill
- `src/bookmarks-db.ts`
  - split search/list/show
  - split stats/distributions
  - split rebuild/migrations

**Step 2: Commit**

```bash
git add docs/plans/
git commit -m "docs: record next ft refactor targets"
```

---

## Verification checklist after each phase

Run the smallest relevant test set first, then broaden.

### After HN extraction
```bash
npx tsx --test tests/hn-cli.test.ts && npm run build
```

### After Stars extraction
```bash
npx tsx --test tests/stars-cli.test.ts tests/bookmarks-service.test.ts && npm run build
```

### After Web extraction
```bash
npx tsx --test tests/web-cli.test.ts tests/stars-cli.test.ts tests/bookmarks-service.test.ts && npm run build
```

### After major base CLI extraction
```bash
npx tsx --test tests/cli.test.ts tests/engine.test.ts && npm run build
```

### Before declaring the branch done
```bash
npm test
npm run build
node dist/cli.js --help
node dist/cli.js hn --help
node dist/cli.js gh-stars --help
node dist/cli.js web --help
```

On reddit-on-core also run:

```bash
node dist/cli.js reddit --help
```

---

## Success criteria

This refactor is successful when:

- `src/cli.ts` is reduced from ~2525 lines to a bootstrap/composition file plus small shared helpers.
- Namespace command registration lives in focused modules.
- Existing CLI behavior and help text remain unchanged.
- Existing CLI tests continue to pass without mass rewrites.
- The branch family (`web-on-core`, `reddit-on-core`) shares the same registration architecture.
- Future contributors can reason locally about one namespace without scrolling through the whole app entrypoint.

---

## Non-goals

Do not do these in the same pass:

- Rewriting sync/business logic internals
- Reworking database schemas
- Renaming commands/namespaces
- Inventing large abstraction frameworks for all namespaces at once
- Replacing existing tests with snapshots unless a targeted snapshot clearly improves signal

---

## Recommended commit order

1. `refactor: add cli registration context types`
2. `refactor: extract hn cli registration`
3. `refactor: extract stars cli registration`
4. `refactor: extract web cli registration`
5. `style: clarify base cli command sections`
6. `refactor: extract wiki cli registration`
7. `refactor: extract utility cli registration`
8. `refactor: extract reddit cli registration`
9. `test: harden cli registration coverage`
10. `docs: record next ft refactor targets`

---

## Why this order

- HN is the smallest clean proving extraction.
- Stars validates the shared path/distribution/status helper interplay.
- Web validates the heaviest source extension.
- Only after those are stable should the base/X root be decomposed.
- Reddit should follow the proven pattern, not invent its own.
