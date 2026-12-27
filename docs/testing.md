# Testing

## Unit (Jest)

Jest uses the `jest-expo` preset, the device-time-zone environment below, and `jest.setup.js` (the mocks every test shares, and the React Native UI warm-up below).

```sh
bunx jest --ci --watchman=false
bun run test:coverage
bun .codex/skills/review-code-performance-tests/scripts/report-coverage-gaps.ts
```

`test:coverage` uses one Jest worker per available CPU locally and in CI. Jest recycles a worker between suites if its heap exceeds 1 GB. Watch mode and ordinary runs keep Jest's default worker counts. Jest passes each suite's own `Math` object to modules so tight loops such as view etag calculations avoid repeated sandbox lookups. `jest.setup.js` configures the real `fast-check` on first import, including imports through a helper.

GitHub runs full CI once a night on `master`, never on a pull request or a push. `.github/workflows/ci.yml` runs the static checks, the Convex simulation, the golden scraper snapshots and three Jest shards, and calls `app-bundle.yml`, `duplicate-code.yml`, `wire.yml`, `web.yml`, `cli.yml` and `cli-size.yml`. It keeps one "Nightly CI failure" issue open until a night passes. Each Jest shard restores the transform cache the last night saved; the Unit tests job requires every shard to pass, merges the Istanbul coverage maps with `jest/merge-coverage.js` and runs the coverage-gap inventory. `scripts/check/workflow-triggers.test.ts` fails when a workflow starts on a pull request or a push (a CLI release tag excepted), and when the night leaves a suite out. The `test` script is watch mode and is not a gate.

While working, run `bun run verify` (`scripts/verify.ts`). It reads what changed since `origin/master`, runs the checks that change needs three at a time without `mise`, prints each as passed, failed or not run (a Rust check where `cargo` is not installed), and exits 1 when one failed. It takes the same lock as the gate, so checks in several worktrees queue. Before its verdict it prints the changed lines that no check can judge, with a question for each (`scripts/verify/questions.ts`); a question never fails the run. A changed Rust or Swift file, fixture, `.mjs` file or JSON file of `scripts/` also runs the tests that read it from disk. When more than 60 test files reach the change it runs the ones named after the changed modules, or the first 60 when none is. The verdict names what it left to the merge gate: those test files, any dependency audit, and every unit test when a file each one loads changes (`jest.setup.js`, `jest/`, `babel.config.js`, `metro/plain-effect-yields.js`).

`bun run test:twins` (`scripts/twins/`) fails when a named top-level function does the same as another in the same runtime (`src/`, `convex/`, or `scripts/` and `plugins/`), whatever its name, parameter names, quotes or style. The properties and defaults it reads and the literal constants and helpers of its file count, and so does the module an imported name comes from, so functions that only look alike pass. `scripts/twins/known-twins.json` lists the copies older than the check; it fails when one of them is gone, and nothing is added to it.

`mise run check` runs whole suites while you iterate, before the [merge gate](#merge-gate). It uses the pinned Bun and Node versions and runs the suites the branch changes need (`scripts/check/plan.ts`): the comment check for any change but documentation; the [doc reference check](#doc-references) for every change; a dependency audit for each manifest that changes (`bun audit` with the exceptions named in `JS_AUDIT_EXCEPTIONS`, and `cargo audit` in `crates/meetcal-wire/`, `web/` and `cli/`); the app suite (lint, typecheck, unused exports, twin functions, chaos coverage, Jest coverage, the Convex simulation, the golden scraper snapshots, the coverage-gap report and the iOS bundle budget) for app and `convex/` changes; and the Cargo format, clippy and tests of the shared crate, the website and the CLI for `crates/`, `web/` and `cli/`, where a change to `crates/` runs all three. The website adds its deploy scripts, release build, config tests and Playwright suite, and the CLI its release build and size budget. Which files feed which suite is one table, `SUITE_INPUTS` in `scripts/check/plan.ts`, listed as globs: each suite's own folders plus every file its tests read from elsewhere (wire fixtures, `convex/`, `jest/fast-check-config.js`, `cli/README.md`, and the Rust sources the app's tests compare against). A new cross-surface read goes into the table. An app or Convex test reads a file of `web/` or `cli/` only through `readFromProject` (`src/test-support/project-files.ts`), which refuses a file the table does not list. A Markdown input is written as its exact path, never a glob: the plan skips documentation unless the table names the file itself. Documentation alone runs only the doc reference check; workflows and skills add the comment check; the gate's own files, `mise.toml`, and any path it cannot classify run everything. `mise run check -- --plan` prints the selection; `-- --all` runs every suite. The gate holds a lock in the git common directory (`scripts/check-lock.ts`, ported from Atlas), so gates in several worktrees queue instead of exhausting memory; a lock left by a process that died is reclaimed. The report is an inventory to inspect for changed auth, API, and timezone code; it is not a percentage target. `mise run app:test` runs the faster Jest CI suite while iterating, under the same lock. Maestro is a separate device smoke check.

### Merge gate

`mise run gate` (`scripts/gate.ts`) runs full CI on the checked-out commit, which must be clean. It runs every step of `mise run check -- --all`, dependency audits included; a documentation-only change gets the short list. The result goes to `meetcal-gate/` in the git common directory under the commit's id, with each check's command and exit status. A check that already passed on that commit is not run again, so a second run finishes what failed or never ran. A build and the checks that read its output (the website's config and browser tests, the CLI's size check) run again together, and those checks do not run when the build fails, so none passes on an older build. The dependency installs come first on every run, and a failed one stops the run.

A result belongs to the commit, not to `master`: it stays valid when `master` moves, as long as the commit still merges into it without a conflict. `mise run gate:status` says what blocks the merge:

- the commit is not the one the gate ran on, a required check failed, has no result or ran as another command;
- the commit conflicts with the current `origin/master`. Resolving the conflict makes a new commit, which needs its own gate run;
- a device platform the change needs has no passing run of the same commit. `requiredPlatforms` in `scripts/gate/devices.ts` decides which platforms, and `scripts/gate/device-routes.json` lists the hosts in order.

When a result should no longer count, `mise run gate:invalidate -- <check name>` (or `android` or `ios` for a device run) drops it, also while a gate is running, and the next `mise run gate` runs it again.

On a device host, `mise run gate:device -- --platform <platform> --host <host> --device <name> -- <command>` runs the command and writes the record; copy the file back and take it in with `mise run gate:accept -- <file>`. A last-resort host also needs `--local-hosts-unavailable "<reason>"`.

`mise run gate:merge -- <number>` asks the same questions, checks that the pull request's head on GitHub is the checked-out commit, and squash-merges with `--match-head-commit`. Nothing queues: each orb verifies on its own, and GitHub lands one merge at a time. When another merge lands in between, GitHub refuses this one, and the command checks for a conflict with the new `master` and tries again.

Two pull requests that merge cleanly can still break each other, and no check runs on the pair before they land. `bun run verify` after bringing in `master` (AGENTS.md, Commits, Pushes And Hooks) catches it when the first has already landed, and the nightly catches the rest.

The records are kept by the agent that merges, so the gate stops mistakes and stale results, not a forged record.

### Device time zone

Jest runs every file on a pinned *device* zone, set by `jest/device-timezone-environment.js` (the `testEnvironment` in `package.json`) before the file loads. The default is `Pacific/Auckland`, so a runner on UTC cannot hide a device-local date bug. Assigning `process.env.TZ` inside a test does nothing (the sandbox gets a copy of `process.env`); pin a file instead:

```ts
/**
 * @jest-environment-options {"deviceTimeZone": "America/Los_Angeles"}
 */
```

Use a US zone to catch UTC midnight read back as local (`new Date("2026-06-20").getDate()` is 19 in Los Angeles) and a far-east zone to catch local midnight read back as UTC. Files that depend on a zone assert it (`Intl.DateTimeFormat().resolvedOptions().timeZone`). To sweep the unpinned files through another zone: `JEST_DEVICE_TIME_ZONE=Asia/Kolkata bunx jest --ci --watchman=false`.

Put tests next to the module they cover (`src/lib/api/meetcal-api.test.ts`, not a parallel `__tests__` tree). The exception is `src/app/`: Expo Router turns every file under `src/app/` into a route, so a test there is bundled into the app along with `react-test-renderer` and its `jest.mock` calls. Screen and route tests live in `src/components/<feature>/` and import the screen from `@/app/...` (for example `src/components/athlete-results/attempt-estimator-states.test.tsx`).

### ES module packages

`effect` ships only ES modules, which Jest cannot load as they are. `transformIgnorePatterns` in `package.json` repeats `jest-expo`'s list with `effect` and `@effect` added, and `jest/esm-package-transform.js` compiles those packages with TypeScript instead of Babel, at about a quarter of the CPU time. When an Expo upgrade changes `jest-expo`'s list, copy the change here.

### Cold-cache timeouts and the UI warm-up

`react-native`'s exports are lazy getters. On a cold transform cache (a CI run with no saved cache to restore) the first access to `Animated` costs about 2.3s and `ScrollView`/`Pressable` about 0.7s, which used to land inside whichever test rendered first and push it past Jest's 5s timeout. `jest.setup.js` touches those modules during setup, outside any test's timeout, in `.tsx`/`.jsx` suites only; the environment sets `__MEETCAL_WARM_RN_UI__` from the test path so `.ts` suites skip the cost. A test that renders React Native UI must therefore live in a `.tsx` file. When a test is slow on CI, find what it pays for on first use; do not raise its timeout. To approximate a CI runner: `bunx jest --ci --watchman=false --no-cache --maxWorkers=2`.

`mise run check`, `mise run app:test` and `mise run app:test:coverage` run Jest with a 20s default timeout (`LOCAL_GATE_TEST_TIMEOUT_MS` in `scripts/check/plan.ts`, and the same flag in `mise.toml`), because they run on a machine many agents share and a load average of 40 or more pushes ordinary tests past 5s. The nightly keeps Jest's 5s, so it stays the check that a test is fast; a test that hangs still fails locally. A file's own `jest.setTimeout` replaces that default, so a file that sets one sets at least 20s.

Saved Sessions tests interrupt individual storage writes, restart with the persisted keys and compare the visible list with the pending writes. `src/lib/saved-sessions-server.test.ts` runs the phone's queue and list load against the real handlers in `convex/users.ts`, with a tablet writing in between. The auth hook tests use the real cache to distinguish an expired offline hint from sign-out during a network check. The verification script also selects tests that read native bridge, widget and fixture files as text.

### Property and chaos tests

Property tests ([fast-check](https://fast-check.dev)) check a rule over generated inputs instead of a few examples: a mapper either rejects a payload or returns a valid app type, a meet-local time survives a round trip through UTC, a deep link never leaves the app. Chaos tests run a flow under a generated plan of failures and assert how it degrades: it falls back to an expiring cache, reports a typed error, keeps a write queued. Neither asserts that a flow succeeds under failure.

Name them `<module>.property.test.ts` and `<module>.chaos.test.ts`, next to the module, so the nightly run finds them, and import fast-check as a namespace (`import * as fc from 'fast-check'`; the default import trips lint). Shared pieces live in `src/test-support/` (test-only; the app never imports it):

- `arbitraries.ts`: meet time zones (DST, half-hour offsets, both sides of the date line), calendar dates biased to DST changes and leap days, clock strings, hostile strings and values, and `corruptedArb(valid)`, which breaks one node of a valid payload.
- `chaos.ts`: `installChaosTransport` (faults from `src/lib/api/chaos-transport.ts`: network failure, hang until aborted, delay, HTTP status, Convex "try again later", garbage answer, truncated JSON), `installStorageChaos` (AsyncStorage: rejection, full disk, lost write, corrupted read), `createChaosSecureStore` and `chaosGetToken` (Clerk returns null, empty or throws). A plan is a list of faults used one per call; once it runs out, calls pass, so a flow always gets a healthy tail to recover on. Plans with `hang` or `delay` need fake timers; `settlingTransportFaultArb` leaves them out.
- `network.ts`: the connection as NetInfo reports it (`setConnected`, `dropAndRestoreConnection`, `setNetInfoState`), over the mock in `jest/netinfo-mock.js`, which drops a listener when it unsubscribes, and every listener when NetInfo is configured.
- `time-arbitraries.ts`: meet-local wall clocks biased to DST gaps and overlaps, clock strings in every accepted spelling and out of range, and oracles that read a zone's wall clock and offset through their own `Intl` formatter, so a time property never checks `utils/timezone` against itself.
- `device-zone-properties.ts`: the calendar-date properties that must not move with the device zone, in one `describeDeviceZoneProperties(zone)`. Each `src/utils/dateTime.*property.test.ts` file pins one device zone (Auckland, Los Angeles, Kolkata, Santiago) and calls it.

To watch the real app degrade under the same transport faults on a simulator, set `DEV_CONFIG.CHAOS` in `src/config/development.ts` (documented there): a development build then fails a share of backend calls at random and logs each fault as `[chaos]`. It never touches a release build, Maestro runs, the server-clock sample or a transport installed with `setApiTransportForTests`.

The gate runs every property on one fixed seed and 100 cases (`GATE_SEED` and `GATE_RUNS` in `jest/fast-check-config.js`), so a rerun checks the same cases and a red gate is always reproducible. Exploration runs apart from the gate: `FC_SEED=random` draws a fresh seed, and `mise run fuzz` runs the property and chaos suites at 5,000 cases on one, then the Convex simulation (`mise run chaos`). A failure prints the shrunk counterexample with its seed and path; replay it exactly, then keep the counterexample as an example test next to the property:

```sh
FC_SEED=<seed> FC_PATH=<path> bunx jest --ci --watchman=false src/utils/timezone.property.test.ts
FC_SEED=random FC_NUM_RUNS=5000 bunx jest --ci --watchman=false --testPathPatterns '\.(property|chaos)\.test'
```

The shared crate, the CLI and the website run the same policy in Rust with [proptest](https://proptest-rs.github.io/proptest/). Their properties are `mod properties` blocks beside the code they check (`web/src/utils/api/properties.rs` for the website's API decoding), and each takes its config from `fuzz_config()` in `crates/meetcal-wire/src/testing/fuzz.rs`, so all three read the same seed and case count. `cargo test` runs each property on the gate seed with 100 cases; `FC_SEED=random` draws one fresh seed per test binary and `FC_NUM_RUNS` sets the depth, and `mise run fuzz` runs all three at 5,000 cases in release mode after the Jest and Convex suites. A failure prints `FC_SEED=<n>` with proptest's shrunk input; the seed alone replays it (`FC_SEED=<n> mise exec -- cargo test --lib properties` from `crates/meetcal-wire/`, `cli/` or `web/`).

A model-based test (`fc.commands`, as in `src/lib/saved-sessions-outbox.chaos.test.ts`) shrinks by which of its commands ran, so a shrunk counterexample (a path with a `:`) also needs the `replayPath="..."` printed at its end: `FC_SEED=<seed> FC_PATH=<path> FC_REPLAY_PATH=<replayPath> bunx jest ...`. Without it the replay builds a different case and passes.

`FC_NUM_RUNS` above 100 also raises Jest's per-test timeout in proportion (`jest.setup.js`), so a deep local run is not cut off at 5s. `.github/workflows/fuzz-nightly.yml` runs the property and chaos suites at 2,000 cases on a random seed every night and opens an issue labeled `fuzz` when one fails.

### Convex simulation

`convex-tests/chaos/` runs real Convex functions in convex-test's in-memory backend under Vitest (edge-runtime) with a fake clock: `bun run test:simulation`. Each suite has fast-check choose the order in which writes, scheduled jobs, clock jumps, injected failures and a second concurrent action happen, including between the steps of a running action (`withActionSteps` in `world.ts`), and checks invariants after every step. `viewsRefresh.chaos.integration.test.ts` checks that every view `readFreshView` would serve equals what `views:rebuildAll` builds from the same rows, that histories and summaries match `lifting_results` after every step, and that everything converges once jobs drain. `entitlements.chaos.integration.test.ts` checks that a stored entitlement is RevenueCat's answer at its newest completed ask and that a deleted user is never brought back. The gate runs 30 cases on the fixed seed; `mise run chaos` runs 200 on a random one, and `.github/workflows/chaos-nightly.yml` runs 300 every night and opens an issue labeled `chaos` with the seed and path to replay (`FC_SEED=<seed> FC_PATH=<path> bun run test:simulation <suite>`). Jest ignores the folder.

`convex-tests/chaos/savedSessions.chaos.integration.test.ts` exercises ordered saves, deletes and resets against the in-memory backend. It retries prior requests across devices and checks the surviving sessions.

`scripts/chaos-coverage.ts` fails when a Convex mutation is neither driven by a simulation suite nor listed in `scripts/chaos-coverage-exemptions.json` with a reason, or when an entry there is stale. Cover a mutation by driving it from a suite and deleting its entry; never add one to get green.

### Golden scraper snapshots

`bun run test:scrapers` replays the pages, PDFs and workbooks each federation really served through the scrapers the cron jobs run, into convex-test's in-memory backend, and compares every stored row with `expected.jsonl`: event names, dates, venues, city and state, time zones, qualifying standards, records and start list entries. A changed parser shows as the rows it changed. Each folder of `convex-tests/golden/fixtures/` is one cron job: `manifest.json` (when it was recorded, the rows it started from, each request) and one gzipped answer per request. The clock is set to the recording time. A new scraper needs an entry in `scripts/verify-scrapers/jobs.ts` and a snapshot, or a reason in `UNVERIFIED_JOBS`; tests fail until it has one.

When a source changes its format for good, record it again and read the diff of `expected.jsonl` before committing it:

```bash
bun run verify-scrapers --record --job standards
MEETCAL_UPDATE_FIXTURES=1 bun run test:scrapers
```

`--record` replaces a start list's names, ids and clubs, keeps only the fields the parser reads of the meet listing (it carries organizers' phone numbers), replaces email addresses and phone numbers in text answers and Excel workbooks, removes Google API keys, and drops a PDF's pictures when its text reads the same without them. `entries` takes `--only` with the address of a stored meet's start list page. New England's WSO records are not in the `wso-records` snapshot, because reading them needs a site token; `--record` refuses it. Jest ignores the folder.

Risk cases that belong in unit tests:

- API reader validation (malformed JSON, empty lists, missing fields). In `src/lib/api/`, only a `read…` or `validate…` function takes `unknown`, and it answers a typed row; a `map…` function takes the typed row, so a payload is checked once
- Auth cache and saved-session payloads
- Meet timezone conversion (DST, invalid clock strings)
- Error propagation from `MeetCalApiError` vs timeout vs 404

## Lint

Oxlint lints the app, `convex/`, the tests and the scripts (`oxlint.config.ts`, with `--type-aware` for the promise and exhaustiveness rules); the `lint` script names every path it reads, and `comment-policy.cjs` keeps that list. MeetCal's own rules are ESLint-style rule modules loaded as Oxlint JS plugins: `comment-policy.cjs` (no comments), `lint-casts.cjs` (no cast through `unknown`, no cast of `JSON.parse`), `lint-colors.cjs` (no hex, `rgb()` or `hsl()` color, and no string other than `"transparent"` on a `color`, `tint` or `*Color` prop, written outside `src/constants/`; `react-native/no-color-literals` only sees style objects), `lint-dates.cjs` (no regular expression in `src/`, written as a literal or given to `RegExp`, that captures the parts of a `YYYY-MM-DD` day or an `H:MM` time: `parseMeetCalendarDay` and `parseClockTime` in `src/utils/timezone.ts` read them; nor one that splits a day on its hyphens, `split('-').map(Number)` or `const [year, month, day] = date.split('-')`), `lint-effects.cjs` (in `src/`, every `function*` is passed to `Effect.gen`, `Effect.fn` or `Effect.fnUntraced`, and no `yield*` takes a list literal), `lint-errors.cjs` (no `===`, `.includes(` or `.startsWith(` on an error's `message`: throw an error class or carry a field), `lint-labels.cjs` (Title Case in a `title`, `headerTitle`, `label`, `actionLabel` or `subject` and in an `Alert.alert` title or button; the words that stay small are in `fixtures/title-case.json`, whose examples the website's and the CLI's checks read too), `lint-layers.cjs` (which folders a folder may import, in its `LAYERS` table: the app's layers are, lowest first, `src/lib` and `src/utils`, `src/contexts` and `src/hooks`, `src/components`, `src/app`, and none imports a higher one; a file in `src/app` does not import `src/lib/networkUtils.ts` or `src/lib/database/queries.ts`, which its hooks read; `convex/lib` imports only itself, no write path or view imports a scraper), `lint-owners.cjs` (a name only its own module may use, below), `lint-request-timeouts.cjs` (no whole-request timeout) and `lint-tests.cjs` (no test replaces the in-memory AsyncStorage of `jest.setup.js`, with `jest.mock`, `doMock`, `setMock` or `unstable_mockModule`, and no app test writes its own `flush` or `deferred`). Write a new rule as a named rule with node visitors in the module that owns its topic, never as a selector string, and give it a planted violation and a clean twin in `scripts/lint/rule-corpus.test.ts`, which lints probe files through the real config. A suppression names the Oxlint rule id with its reason: `// oxlint-disable-next-line react/exhaustive-deps -- why`.

`meetcal-owners/one-owner` keeps a rule in the module it was moved to. Add a row to `OWNED_NAMES` in `lint-owners.cjs` with the change that removes the last copy: `kind` (`import`, a name imported or re-exported, from any module or only from `source`, and the same name read from a namespace import, `await import(…)`, `import(…).then(…)` or `require(…)`; `member`, a property read; `literal`, a whole string; `declaration`, a top-level function or constant), the `names` (leave them out of an `import` row to cover everything from its `source`, which may end in `/*`), the folder it applies `in`, the `owners` that may use them, and what to do `instead`. Test files are left out unless `in` is a test folder. Name only what nothing but its owner should touch. Use a row instead of `no-restricted-imports` or `no-restricted-properties`: when two `overrides` entries match a file, Oxlint keeps only the later entry's list. `scripts/lint/owned-names.test.ts` fails when a row names a file that is gone, or a name of ours that no longer exists (package imports and banned texts are not checked).

The comment rule covers what Oxlint lints; `scripts/comments/run-comment-check.ts` covers every other tracked file (Rust, Swift, Kotlin, YAML, TOML, shell, CSS, markup, ignore files and the JavaScript and TypeScript Oxlint does not read). Allowed: a suppression with a reason, `@ts-expect-error` with a reason, `/// <reference>`, a shebang, a Jest `@jest-environment` docblock, a Rust `// SAFETY:` directly above `unsafe`, and the generated files in `commentPolicyExemptPaths`.

knip (`bun run test:exports`) runs twice. With `knip.json` it fails on an export nothing imports, tests included. With `knip.production.ts` it leaves the tests out and reads `convex/` as ordinary modules, so it fails on an export only a test imports: delete it and test the function production calls. A test that reaches a module through `require()` is invisible to the first run; those modules are listed under `ignoreIssues`. The second run's `EXPORTED_FOR_TESTS` names the modules whose exports exist for tests on purpose (resets of module state, constants compared with another source); an entry hides every unused export of its file, so add one only for a file that needs it. knip cannot see a registered Convex function nobody calls.

`scripts/check/convex-callers.ts` does. It starts from the calls in the app, the website, the CLI, Siri, the scripts and Convex's own helpers and crons, and from the functions the docs name, and follows what those functions call. It fails on a registered function it never reaches, such as a migration only its own next page schedules, or two functions that call only each other. Tests and the lists of premium functions do not count as callers. Delete the function, or say in `docs/backend.md` when to run it by hand. A function in `convex/migrations.ts` must be named in `docs/backend.md` even when something calls it, and one written for a single production run says there that it is deleted after it. It runs with the doc reference check on every change, since a website or CLI change can remove a function's last caller.

## Duplicate code

`scripts/check/duplicates.ts` compares files with [jscpd](https://jscpd.dev) and counts the lines that repeat 70 tokens or more, also between a `.ts` and a `.tsx` file, in three scopes: `source` (`src/`, `convex/`, `web/src/`, `cli/src/` and `crates/meetcal-wire/src/`), `native` (the Swift and Kotlin in `plugins/`, `targets/` and `widget/`) and `tests` (the `src/` tests and `src/test-support/`, `convex-tests/`, `web/tests/` and `cli/tests/`, without fixtures and snapshots). Each scope must match its budget in `scripts/check/duplicate-budgets.json` exactly. Above it, the check lists every copy in the scope: move the new one into a shared helper. Below it, lower the budget to the number it prints, so the next copy cannot use the room (`bun scripts/check/duplicates.ts --write` writes all three). Raise a budget only for repetition that is not a rule, such as two tables of data, and say so in the pull request. When two branches both change a budget, merge and measure again.

It runs at the end of `mise run check` whenever a suite runs, in the merge gate and in the nightly. It compares tokens, so a rule rewritten under other names passes, as does a copy that sits on one line.

## Doc references

`scripts/check/doc-refs.ts` fails when an agent guide or doc names code that is not there. It reads the tracked `AGENTS.md`, `web/AGENTS.md`, `cli/AGENTS.md`, `README.md`, `cli/README.md`, every Markdown file under `docs/`, `web/docs/`, `cli/docs/` and `.codex/skills/` (except the vendored `grilling` and `grill-me` skills), and checks each inline code span outside fenced blocks, word by word:

- A word after `mise run` must be a task in `mise.toml`: the doc's own project's (`web/` or `cli/`) or the root's, or, in a doc outside `web/` and `cli/`, any of the three. A `*` matches any characters.
- A word after `bun run` or `npm run` must be a script in the doc's project's `package.json` or the root's; `start|dev` names several.
- A `<module>:<function>` word (`results:wrapped`, `scrapers/lifters:run`), alone, first in a span, or after `npx convex run`, must be exported by `convex/<module>.ts`, directly, through an `export { … }` list or through `export * from`. A name that is also a package script or mise task (`maestro:test`) is not a function.
- Any other word with a `/` is a path. It resolves from the repository root, from the doc's project (`web/` or `cli/`), or from the doc's own folder, and a `*` matches within one path segment. A path whose first segment is a top-level entry there, or that climbs out of the doc's folder with `..`, must exist. A partial path a span names by itself (`lib/startup-splash.ts`) must end some file's path when it ends in a file extension; partial paths inside commands and without an extension are not checked.

Skipped: placeholders (`<…>`, `…`, `{…}`, `X.Y.Z`), routes and other words starting with `/`, domains, words with quotes or other characters a path cannot hold, bare file names without a `/`, and paths through build output or folders outside the repository (`ios/`, `android/`, `dist/`, `target/`, `node_modules/`, `coverage/`, `reports/`). It reads the tracked and untracked files on disk, so a new file counts before it is committed.

The check runs for every change, documentation alone included (a rename in code can leave a doc naming the old name): in `mise run check`, the pre-commit hook, the merge gate and the nightly. It takes well under a second. When it fails, name what the code is called now. A doc that has to name something gone or in another repository (a removed function an old client still calls, another project's file) writes it without backticks.

## Git hooks

`mise run setup` installs a pre-commit and a pre-push hook (`scripts/hooks/install-git-hooks.ts`) ahead of Entire's hooks in the shared hooks directory. Both run `scripts/hooks/run-git-hook.ts`, which takes its checks from the gate's own plan (`HOOK_GATE_STEPS` in `scripts/hooks/git-hooks.ts` names which), so they fail where `mise run check` would: pre-commit lints the staged JavaScript and TypeScript and runs the comment check, the doc reference check and Rust formatting; pre-push adds lint, both typechecks, unused exports, twin functions and chaos coverage. Tests and builds stay in the gate. Never pass `--no-verify` to get past a failing hook: fix what it reports.

## Mutation testing

`mise run mutation` mutates the high-risk modules listed in `scripts/mutation/targets.ts` (areas: access, time, api, backend) with Stryker, running only each module's listed Jest tests, and fails when a module scores below its floor in `scripts/mutation/floors.json`. Name an area (`mise run mutation -- access`) or one module (`bun scripts/mutation/run.ts --module convex/lib/access.ts`) to run less; `MUTATION_CONCURRENCY` sets the workers (default 2). Every run judges each mutant afresh (no incremental cache, which kept stale survivors). Floors only rise: after adding tests, run with `--write-floors` and commit the new floors; never lower one. Reports land in `reports/mutation/` (HTML and JSON). The weekly Mutation workflow (`.github/workflows/mutation.yml`) runs every area and opens one `mutation` issue per module below its floor, listing its surviving mutants.

## Old stored formats

`src/lib/old-formats.ts` lists every stored format the app still reads though nothing writes it any more, whether an older build wrote it or the backend sent it: what it is, the day a build without its writer first shipped (`shippedWithoutWriterOn`), the commit that removed the writer (`writerRemovedBy`), and the date its reader goes (`readUntil`). The reader runs through `readOldFormat('<name>', …)`, so deleting an entry stops its reader from compiling. The app reads a format for six months after that day when it can download the data again, and for a year when the data is the user's own. The commit's own date is too early: phones keep writing the old format until they get a build without the writer. Take the day the first store build or OTA update containing `writerRemovedBy` went out (`git merge-base --is-ancestor <commit> <build commit>`); when nobody recorded that day, take the date of the first version bump that contains it, and move the entry later if the build turns out to have shipped later. A format the backend sent counts from the day of the deploy that stopped sending it. The weekly Old Formats workflow (`.github/workflows/old-formats.yml`) runs `scripts/old-formats/run.ts`, which opens one `old-format` issue for each entry past its date that never had one, open or closed; `--dry-run` prints the `gh` calls instead. The merge gate does not check the dates, so a date passing never fails an unrelated change.

## Wire fixtures

`fixtures/wire/<module>.<function>.json` holds what a Convex function answers, for every function the app calls, for every function the website calls, for every function the CLI reads, now or in a release people still run (`results:groupMedals`, `reference:clubAthletes`, `reference:wsoAthletes`), and for `meets:upcomingEntry`, which Atlas and the Siri intents read: the function, how its answer travels (`value`, or `jsonText` for `{ json }` and `{ etag, json }`), and a list of `{ args, body }`. An answer whose `args` ask for a federation Convex hides by default (`includeFederations`, or a `federation` filter naming one; `docs/backend.md` has the rule) also carries `hiddenFederations: true`, which the generator writes and checks: the app's and the website's suites skip those answers, since neither asks for them, and the CLI's reads them. Each surface's own suite reads the same files:

- `convex-tests/wireFixtures.test.ts` seeds one in-memory database (`convex-tests/support/fakeDb.ts`), runs each function's real handler with each fixture's `args`, and fails when the answer differs from the fixture. It also fails when a function in its list has no fixture, when a fixture has no function, and when a module in `src/lib/api/` names a function that has none.
- `src/lib/api/meetcal-api.wire.test.ts` answers the app's real fetchers from the fixtures and checks the mapped values and the arguments the app sends.
- On a Mac with Xcode, run `./scripts/test-siri-wire.sh` from the repository root. It compiles `scripts/siri-wire/main.swift` with the production Siri client and decodes each visible fixture body as the corresponding `MeetCalAPI` method's return type. Both encodings store the body after unwrapping. The runner skips `hiddenFederations` answers, exercises nested lifting results and checks missing fields and malformed data in memory. It needs no network, simulator or JavaScript dependencies. Run it separately from Jest and the merge gate. When adding a Siri query, add a `check` for its path and method or the coverage check will fail.
- One Rust reader, `fixture` in `crates/meetcal-wire/src/testing/fixture.rs`, reads them for the shared crate, the website (`web/src/utils/api/wire.rs`) and the CLI (`cli/src/utils/backend/wire_fixtures.rs`). It parses each fixture into the type its query carries, through the same decoding as a live answer, with value answers' numbers written as floats as Convex's HTTP API writes them. The crate's tests cover every query both projects read, and each project's tests the functions it alone reads. A function in either catalog with no fixture fails its suite. The device login's codes and token are replaced with `fixture-…` text before they are recorded.

The same Swift command compiles the Watch sync model with `scripts/siri-wire/watch.swift`. It exercises 101 saved sessions and pending edits, partial acknowledgements, retransmission after restart, stale snapshots and account changes. The harness does not test delivery over a paired Watch connection.

`fixtures/performances.json` covers repeated divisions and undated meets for TypeScript and Rust. The browser's response checks use the wire fixtures to validate answer variants and nested JSON before rendering a mock.

When a change to a Convex function changes its answer, regenerate the fixtures from the handlers and commit them with the change:

```sh
MEETCAL_UPDATE_FIXTURES=1 bunx jest --ci --watchman=false convex-tests/wireFixtures.test.ts
```

A client whose test then fails reads that answer wrongly: change the client, not the fixture. A change under `fixtures/wire/` runs the app, website and CLI suites in `mise run check`.

## Atlas links

Every MeetCal link to Atlas is built in one place per codebase: `src/lib/atlas-links.ts` in the app and `web/src/utils/atlas.rs` on the website. Each gives a link `utm_source=meetcal`, a `utm_medium` naming the surface, a `utm_campaign` naming the hook, and, on a meet, `utm_content` set to the meet's slug (its name lowercased, split on anything that is not a letter or number, joined with `-`). `fixtures/atlas-links.json` holds the hook copy, slug cases and the expected URL for each surface. `src/lib/atlas-links.test.ts` and the website's tests in `web/src/utils/atlas.rs` and `web/src/utils/text.rs` read it, so both copies make the same links. A change to the fixture runs the app and website suites in `mise run check`. Only the mobile app reports taps to PostHog as `atlas_link_clicked`.

## Maestro

Device smoke coverage for routes. See `docs/maestro.md`. Not part of the merge gate or the nightly.

## The simulator lock

The package scripts that start Metro or drive a simulator (`start`, `dev`, `ios`, `android`, `web`, `maestro:test`, `maestro:test:flow`) run through simgate, the machine-wide gate Atlas and t3code share (see the Simulator lock section of `AGENTS.md` and simgate's README). A test (`scripts/metro/simgate-session.test.ts`) fails when a package script starts Metro or Maestro without it.

## What not to do

- Do not pad coverage with screenshot-only tests.
- Do not call a real Convex deployment from Jest; use the transport stub (`src/test-support/json-transport-stub.ts`).
- `jest.setup.js` mocks what most screens draw on: AsyncStorage, NetInfo, `react-native-reanimated` (`jest/reanimated-mock.js`), zero safe-area insets, a light theme and an empty `IconSymbol`. A test that needs another value, or the real module (`jest.mock(name, () => jest.requireActual(name))`), mocks it itself.
- Wait for effects with `flushEffects()` from `src/test-support/async.ts`, or `flushPromises()` where nothing renders; both work under fake timers without moving them. `deferred()` there is a promise the test settles. `renderTree` and `renderHook` (`src/test-support/render.tsx`) unmount after each test.
- AsyncStorage is one in-memory store for every test and is not emptied between them. Empty it in `beforeEach`, and seed and read it, through `src/test-support/stored.ts`; `failNextWriteOf` there fails one write by its key.
- A test of the offline download runs the real stores against `installMeetServer` (`src/test-support/meet-server.ts`), and spies on the one function whose calls it checks, instead of mocking the modules around it.
- Do not exercise `convex/scrapers/` network code in the app unit gate (their parsers are tested in `convex-tests/`).
