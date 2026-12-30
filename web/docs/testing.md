# Testing

MeetCal Web uses complementary Rust and browser test layers. Run every command below from
`web/`. CI (`.github/workflows/web.yml` at the repository root) runs all of them except the
dependency audits on every change to `web/` or the shared crate (`crates/`); the audits have their own workflow
(`.github/workflows/dependency-audit.yml`), which runs one when a pull request changes its
manifest, lockfile or `cargo-audit` version, and all of them every day. A pull request that changes only what the
Rust tests read from elsewhere (`convex/`) runs the Rust checks and skips
the site build, the config tests and the browser tests: the site is built from `web/` and `crates/` alone and tested in the
browser from `web/` and `fixtures/wire/`, which CI enforces by checking out no other folder for those two
jobs. Pushes to `master` always run everything, and a newer push waits for the run in
progress instead of cancelling it.

## Rust checks

```bash
cargo fmt --all -- --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

Development builds keep file and line numbers in backtraces but leave out
variable names, so tests compile faster (`[profile.dev]` in `Cargo.toml`). To
inspect variables in a debugger, set `CARGO_PROFILE_DEV_DEBUG=full` for that
command.

The Rust suite covers competition-data filtering helpers, query arguments (the
camelCase JSON each Convex query takes), and answer-shape contracts. The answers
the CLI reads too, the envelope they come in, weight classes, dates and the
other formats both show are tested in the shared crate (`cargo test --locked`
from `../crates/meetcal-wire/`). Put unit tests in a `#[cfg(test)] mod tests` at the bottom of the
module they cover. A new answer type gets a test that parses a real answer's
shape from its wire fixture (`fixture` in `src/utils/api/wire.rs`), including
fields that may be absent or `null`.

`src/utils/api/` tests the transport without a network: request bodies, both
answer forms (`Body::Value` and `Body::JsonText`), retry timing, which queries (and which
searches) carry the access pass, reading `accessPass:pass`'s answer, how long a
pass is held, and which function errors renew it, and reading the `deviceLogin`
answers (a pending login or `null`; `{ ok: true }` or a 404) and
`apiTokens:revokeAllCli`'s `{ ended }`. `src/pages/link.rs`
tests the code's formatting, the caret while it formats, and the page's states.
`utils/api` also tests the meet-submission calls: their camelCase arguments (absent
fields as `null`), reading `{ uploadUrl }`, `{ storageId }` and
`{ submitted: true }`, and the sentence each error status shows.
`src/pages/submit_meet.rs` tests the form's checks (name, dates, file count,
type, size and name, against the server's extension list), the Content-Type
of a file the browser gives none, the progress text and file sizes.
`src/pages/comp_data/wrapped.rs` tests reading every `results:wrapped` answer
kind through `read_body` (so its whole-number floats, such as `totalMeets: 3.0`,
are covered), the arguments it sends, and the messages for answers with no
Wrapped. `src/routes/catalog.rs` checks each data page's route and shell
against its `Access`, and `src/components/seo.rs` that every page's title and
description are its own, that titles of indexable pages fit a search result, and that the sitemap lists those pages.
`src/components/structured_data.rs` tests which pages carry which JSON-LD.

`tests/labels.rs` reads every heading, button, table header, field label and
other short label in `src/` and refuses one that is not in Title Case. The
words that stay lowercase are in `fixtures/title-case.json`, which the app's
lint rule and the CLI's tests read too.

`tests/e2e/wrapped.spec.ts` covers `/wrapped` against a mocked
`results:wrapped`: a report, a pick from several athletes (the second request
carries `picked: true`), a cut list, the `narrow`, `tooManyResults` and `none`
messages, and a signed-out visitor building a Wrapped without the gate or a
pass.

`tests/e2e/link.spec.ts` covers `/link` against mocked `deviceLogin` calls:
sign-in returning to the code, approve, deny, a deny the server turns down
(404, including after another tab approved and the CLI took its token), an
expired or unknown code, a code typed by hand, failures with Try Again, signing
out all CLI logins (confirm, success, failure), a small phone, and
accessibility.

`tests/e2e/submit-meet.spec.ts` covers `/submit-meet` against mocked
`meetSubmissions` mutations and upload URL: the sign-in prompt when signed out,
the header links, uploading each file in turn (with the progress and the
disabled button while an upload is held) and the submission's arguments and
token, a blank end date as `null`, the form's checks before anything uploads, a
refused submission keeping the form filled, a retry after a lost answer (unchanged, and
corrected), accessibility, and a small phone.

`src/utils/api/` tests the Schedule Builder's calls: the options and edits as
Convex's validators take them (camelCase, edits tagged by `kind`), reading a
server error as its sentence, and decoding an exported workbook's base64.
`src/pages/schedule_builder/` tests the options form's checks against the
server's limits and weigh-in, which saved work a meet opens with, the Move To… targets, each
entrant's own list, how class chips, sessions, athletes and publish answers read,
and when a publish's answer stops showing.
`tests/e2e/schedule-builder.spec.ts` covers `/schedule-builder` against mocked
Convex answers: loading a meet from its entries list or its meet page,
building, moving an athlete, Undo, the Export list's CSV and Excel downloads
and its PDF print, the print styles, the browser's copy after a reload,
retiming and swapping sessions (a day-2 session's Edit Time opening on day 2),
the lists' keyboard use and where focus goes, the inert busy board, separate
lists for entrants who share an identity, the confirmation before a new build
drops edits, a build the server refuses keeping them, the form's two-hour weigh-in
and midnight checks, a load Sport80 refuses, and, signed in, saving a draft,
publishing for review and publishing again after an edit, the drafts list with
Delete and its confirmation, signing in on an open meet that has a draft, a draft that
can't be read, a computer whose clock is wrong, a double press of Add, and accessibility.

`tests/shells.rs` renders every route's first frame natively and fails when `shells/` differs
from it; `UPDATE_SHELLS=1 cargo test --test shells` rewrites `shells/`. It also holds every page to
one skip link, header, `<main>`, footer and main heading, and every indexable page to 150 words. The config tests
(`npm run test:config`, after a build) check that every page in `dist/` carries its route's shell
and structured data, that the preloads are on the app's pages and off the marketing ones, that every content-hashed file is `immutable` and nothing else is, and that the
production CSP permits only PostHog's capture endpoint, never its scripts.
`age.spec.ts` covers the accounts `ageGroups:mine` says belong to a minor: the block under 13, and analytics off under 18.

The browser suite starts with analytics declined so the banner doesn't cover other controls.
Performance and security tests start without a saved choice. `tests/e2e/security.spec.ts`
intercepts analytics in both apps, checks the exact payloads after opt-in and verifies silence
before consent, after dismissal or decline and after withdrawal. `src/utils/api/tests.rs` also reads
`../convex/` to check that exactly the queries whose function takes `ifNoneMatch` send one.

## Browser checks

Build the WebAssembly application, install the browser-test dependencies, and run
the Playwright suite:

```bash
env -u NO_COLOR \
  CLERK_PUBLISHABLE_KEY=pk_test_e2e \
  POSTHOG_API_KEY=phc_test_placeholder \
  mise exec -- trunk build --release --locked
npm ci --ignore-scripts
npx playwright install chromium webkit
npm run test:config
npm run typecheck
npm run test:e2e
```

The non-secret placeholder key compiles the authenticated test path into the
Wasm build; Playwright stands in for Clerk and never reaches it. The one build
writes both apps, the site and the Schedule Builder, into `dist/`.

Playwright serves `dist/` with `serve` and `tests/serve.json`: `/schedule-builder`
gets the builder's own document (`dist/seo/schedule-builder.html`, as Vercel's rewrite
serves it), and every other path without a dot, at any depth, gets `index.html`,
the site's app; a path with a dot is served as the file it names, or `404.html`.
serve-handler turns the first `*` in a rewrite source into `(.*)`, so the
catch-all is `/:path([^.]+)`, never `[^.]*`, and never `**`, whose match would
rewrite the builder's document to `index.html` again. A config test runs
serve-handler on a stand-in `dist/` to check each case, and keeps the builder's
rewrite equal to `vercel.json`'s.

Size budgets live in `tests/budgets.json`. `npm run test:config` holds each
app's Wasm to its own raw and brotli-11 budget (`wasmRawBytes` and
`wasmBrotli11Bytes` for the site, `scheduleBuilderWasmRawBytes` and
`scheduleBuilderWasmBrotli11Bytes` for the builder), checks that no page
preloads the other app's glue or Wasm, and caps the files asked for before
it. `tests/e2e/performance.spec.ts` loads each main route, `/schedule-builder`
included, on a throttled Slow 4G phone and holds it to its entry under
`slow4gPhone.routes`.

Every spec but the Slow 4G one runs twice: in `desktop-chromium` and in
`mobile-webkit`, so each test meets both engines and both screen shapes. The specs
that depend on the screen (`layout`, `marquee` and `visual`, listed as
`SCREEN_SPECS` in `playwright.config.ts`) also run in `desktop-webkit`,
`mobile-chromium` and `small-mobile-chromium`. A new spec that measures layout
joins that list. The suite also checks deep links, subscription handoffs, route
metadata, mobile navigation, text zoom, landscape layouts, viewport overflow,
touch-target sizing, semantic HTML, and WCAG issues.

CI splits the suite across six runners, two for Chromium and four WebKit shards, since
WebKit is about three times slower (the `browser-tests` matrix in
`.github/workflows/web.yml`). Every runner tests the one site the `build` job made.
`tests/config/browser-matrix.test.mjs` asks Playwright to list the tests selected by
each runner and compares the combined list with the full suite, including project
names and duplicates. Add new projects to the Chromium matrix or the WebKit list in
`scripts/webkit-shards.mjs`.

Each WebKit runner lists the current tests in both WebKit projects. The small desktop
project stays on one runner so the other three start only mobile workers. Counting
that desktop work, the script assigns the longest mobile tests first, each to the
shard with the least estimated work. Each runner
then passes its own list to Playwright with `--test-list`. To inspect the four lists
locally, run `RUNNER_TEMP=$(mktemp -d); RUNNER_TEMP=$RUNNER_TEMP node scripts/webkit-shards.mjs`
and look in `$RUNNER_TEMP`.

`tests/webkit-ms.json` holds median durations of at least three seconds, in milliseconds.
Shorter tests and new or renamed tests get two seconds, close to the suite median.
When the shards drift apart, refresh the file from the four WebKit reports of several
successful full Web CI runs. Group each test's duration by its Playwright list entry
(`[project] › file › suites › title`, without line or column), take the median and
keep only current entries at or above 3,000 ms. Stale entries never add tests.

Every job has a time limit, because `master` runs one Web CI at a time and a stuck job would
hold up the runs behind it. Ubuntu's mirror sometimes serves a runner at a crawl, so a
browser's system packages are downloaded first, in up to three tries of four minutes that
each continue the last one, and installed after that. The limit never covers the
installation, because stopping `dpkg` halfway breaks every later try.

Each runner uploads its Playwright screenshots, traces, and HTML report as its own
workflow artifact, `playwright-report-<shard>`.
Recording a trace slows every test, so only a test's first retry records one: CI retries a
failure, and a local run does not. A test that fails once and passes on retry leaves the
first failure's error and screenshot, and a trace of the passing run only. To trace a local
failure, run that test again with `--trace on`.

Run one project while iterating (`npm run test:e2e:desktop`,
`npm run test:e2e:mobile`, or `npx playwright test --project=desktop-chromium`).
WebKit needs system libraries that `npx playwright install --with-deps webkit`
installs; where that is not possible, leave WebKit to CI.

A page's prerendered shell draws some controls the live app draws too: the Schedule Builder's,
Wrapped's and Meet Center's form fields (`inert` or disabled, with the live fields' labels), the home
page's marquee toggle and mobile menu, and the data pages' table skeleton. A test that acts on one of
those, or asserts on one straight after loading, can reach the shell before the Wasm app mounts:
keystrokes and clicks go nowhere, and a check passes vacuously. Such a test opens its page with
`openApp(page, path)` (`tests/e2e/support/app.ts`), which waits until `#app-prerendered` is gone; a
test of the shell or the loading screen itself keeps `page.goto`.

## Mocking Convex

No browser test reaches a real deployment. Every read is a `POST` to
`https://disciplined-hare-790.convex.cloud/api/query` naming the function, so
tests answer by function name with the helpers in `tests/e2e/support/api.ts`:

```ts
await routeQuery(page, "reference:records", () => [recordRow({ gender: "Women" })]);
await routeQuery(page, "results:search", (args) => nameSuggestions([String(args.query)]));
```

- `routeQuery(page, fn, answer)` answers one function with the value `answer(args, route)`
  returns; other functions fall through to earlier routes. It encodes the value the way the
  function's fixture says it travels, and answers the CORS preflight every JSON `POST`
  triggers. An `answer` that returns nothing has handled the route itself (`route.abort()`,
  `route.fallback()`) or leaves the request open.
- `routeMutation(page, fn, answer)` and `routeAction(page, fn, answer)` do the same for
  mutations and actions.
- Every value is compared with the function's recorded answers in `fixtures/wire/`
  by `assertRecordedKeys` in `support/wire.ts`. It checks required and unknown keys, answer
  kinds, arrays, scalar types, nulls and the contents of embedded JSON strings. When a valid
  value has no example yet, add a case to the shared fixtures and record the Convex answer.
  A function without a fixture cannot be mocked. Start with `wireRow(fn, overrides)`
  and `wireAnswer(fn, args)`, or the rows built from them in `support/answers.ts` (`meetRow`,
  `resultRow`, `resultsOf`), and write only the values the test checks.
- `errorAnswer(message)` is a function that ran and failed. It, `retryableResponse`,
  `malformedAnswer(value)` (a shape Convex never sends) and `unreadableAnswer()` are not compared.
- `retryableResponse(429 | 503, retryAfter?)` exercises the retries.
- `mockSubscribedUser(page)` puts a stand-in for Clerk's SDK on the page
  (through `page.addInitScript`) as a signed-in user Convex counts as a
  subscriber, so gated pages render. The auth bridge uses an SDK already on
  the page instead of loading it. Don't mock the CDN files with `page.route`:
  they load with Subresource Integrity, so the browser refuses any other body.
  `mockAuth` returns the stand-in's controls: `signInMounts()` gives the options of
  each `mountSignIn`, `notify()` calls Clerk's listeners again, `setUser(id | null)`
  switches or signs out the user, and `loseTokens()` makes its next tokens unreachable. A signed-in stand-in's session token is `token_<user id>`.
  `mockAuth(page, { signedIn, serverEntitled, refreshGrants })` also answers
  Convex's `accessPass:pass`, which decides who sees the data pages: the pass
  `pass_test` for `Bearer token_user_ci` while `server.entitled`, 503 while
  `server.unavailable`, 403 for another user or while not entitled, 401
  without a token; and the `entitlements:refresh` action
  (`{ active: server.refreshGrants }`, which also makes `server.entitled`
  true), so a premium read's `args` include `pass: "pass_test"`. It returns
  `server` (a test may change any of its fields, for a rotation, a purchase
  or an outage) and the Authorization header of each call (`passRequests`,
  `entitlementRefreshes`). Any other Convex call a test does
  not route fails with an `errorAnswer` naming the function, instead of
  reaching production (gated pages read only after `mockAuth`, so this covers
  every read).

Four things a spec never writes itself (`tests/config/browser-tests.test.mjs` refuses the last three):

- `heldAnswer()` (`support/timing.ts`) returns `{ held, release }`, to keep an answer waiting.
- `expectStays(page, assertion)` checks that nothing changed: it waits until every mocked answer
  is delivered and two frames have passed. Where the page has a timer, drive it with `page.clock`.
  `measureFor(page, ms)` is the one real measuring window.
- `expectAccessible(page, { include? })` and `expectLandmarks(page)` (`support/accessibility.ts`)
  run axe. `enforceProductionCsp(page)` (`support/csp.ts`) serves the page with `vercel.json`'s
  CSP and returns its `violations()`; call it before `mockAuth`.
- The Clerk stand-in is changed through what `mockAuth` returns, never through `window`.

Assert on what a user sees, and on the arguments a page sends when they
matter (`expect(args).toEqual({ federation: "USAMW", ... })`).

## Visual baselines

`tests/e2e/visual.spec.ts` compares screenshots per project and platform
(`tests/e2e/visual.spec.ts-snapshots/`). After an intended visual change,
update them with `npx playwright test tests/e2e/visual.spec.ts --update-snapshots`
on each platform whose baseline changed, and review the new images before
committing.
