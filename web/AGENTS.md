# MeetCal Web

meetcal.app: the marketing pages, the subscription competition data pages, and the free Athlete Wrapped page (`/wrapped`), written in Rust with Leptos (client-side rendering) and compiled to WebAssembly by Trunk. It reads MeetCal's data from the Convex queries in `../convex/`, the same ones the app and the CLI read, over Convex's HTTP API (`src/utils/api/`). Vercel builds and serves it from this folder (`vercel.json`).

The repository root's `AGENTS.md` applies here too: its hard rules (worktrees, no production deploys or data writes without authorization, never push to `master`) and its PR workflow. This file adds what is specific to the website and names where it differs.

## Differences from the root

- The toolchain is Cargo, Trunk and mise (`mise.toml` in this folder), not Bun. The Playwright tests use **npm** (`package.json`, `package-lock.json`); this folder is the one exception to the root's "never use npm" rule.
- `mise.toml` pins Rust (CI and Vercel's build use the same release) and runs Cargo through mr boxington (mbx, https://mr-boxington.jdx.dev), which caches build output across worktrees: run Cargo through mise (`mise exec -- cargo …`, `mise run …`), which needs mise 2026.9.2 or later. `target/` is a symlink into mbx's store (`mbx clean` removes it); `MBX_DISABLE=1` runs plain Cargo for one command. Change the Rust version in this file, `../cli/mise.toml`, the workflows and `scripts/vercel-build.sh` together. Every other tool in `mise.toml` is pinned to an exact version too, except Node, which follows the major version the workflow installs (`tests/config/toolchain.test.mjs` checks every entry of `[tools]`). Trunk's version is the same in `mise.toml`, `.github/workflows/web.yml` and `scripts/vercel-build.sh`, and cargo-audit's the same in `mise.toml` and the workflow; change them together (the same test compares them). The deploy downloads Trunk's prebuilt binary, so a new Trunk version also needs the new archive's SHA-256 in `trunk_sha256` in `scripts/vercel-build.sh`. `wasm-bindgen-cli`'s is the `wasm-bindgen` crate's in `Cargo.lock`.
- The root's `mise run check` runs this folder's Cargo format, clippy and tests when the branch changes `web/`, one worktree at a time. It does not run the Trunk build or the browser tests; run those from [Verify](#verify).
- A change to a Convex query in `../convex/` can change what this site shows. The Web CI runs the Rust tests, which read `convex/` and its wire fixtures, on changes to `convex/` for that reason, and not the browser tests, whose Convex answers are mocked; when you change a query's answer, check the pages that read it (`src/pages/comp_data/`).

## Layout

| Path | Role |
|---|---|
| `src/app.rs` | The router: `SiteRoutes` (the site's app) and `ScheduleBuilderRoutes` (the Schedule Builder's own app), in one shared frame; every route, and which ones sit behind `SubscriptionGate` (`/wrapped` and `/schedule-builder` are free, even signed out, and `/link` and `/submit-meet` need sign-in but no subscription, so none of them does) |
| `src/js.rs`, `src/utils/` | What every other module may use: a JavaScript error's message, the browser's `fetch`, addresses, page and text helpers |
| `src/utils/api/` | The only data access, in ten modules (`transport.rs`: the HTTP call, its retries, timeouts and messages, over the browser's `fetch` in `src/utils/http.rs`, a refusal as a typed `FunctionError`, and `signed_in_call`, which sends the user's token; `catalog.rs`: the queries and the premium lists; `pass.rs`: fetching, holding and renewing the access pass; `kept_answers.rs`: the answers kept with their tags for revalidation, in memory and in IndexedDB through `src/answer_store.js`; `device_login.rs`, `connectors.rs`, `meet_submissions.rs` and `schedule_builder.rs`: the `/link`, `/submit-meet` and `/schedule-builder` calls, the last taking one `Work` (the options, the edits and what they were made on) and answering the types in `schedule_answers.rs`; `mod.rs`: the entry points pages call, re-exporting the rest): every Convex query the site reads (`queries::*`), which of them carry the access pass, the HTTP call with its retries, and fetching and holding the pass (`accessPass:pass`, with `entitlements:refresh` when Convex does not know the subscriber yet), the `/link` page's `deviceLogin` and `connectors` queries and mutations and `apiTokens:revokeAllCli`, `/submit-meet`'s `meetSubmissions` mutations and file uploads, and `/schedule-builder`'s `scheduleBuilderLoad`, `scheduleBuilder` and `schedulePublications` calls |
| `src/auth.rs`, `src/auth_bridge.js` | Clerk sign-in, through a small JavaScript bridge to Clerk's web SDK. It imports no data access: each app passes `provide_auth` what to forget when the user changes (`forget_kept_for_user`), and it runs before the new user is visible |
| `src/routes/` | The site's addresses: `link_rel`, which makes a link into the other app a whole-page load, which routes need sign-in, the results links (`results_url`, `lifter_url`, `member_url`), and `catalog.rs`, the data page list with each page's `Access` (subscription or free) |
| `src/shared/` | What more than one page uses, in either app: `models.rs` (answer types), `loading.rs`, `send.rs`, `filters.rs`, `filter_row.rs`, `format.rs`, `address.rs`, `combobox.rs`, `ui.rs`, `reference_table.rs` |
| `src/components/` | Header, footer, feature cards, route metadata (`seo.rs`), the subscription gate |
| `src/pages/` | Public pages (home, features, privacy, terms); `link.rs`: `/link`, where a signed-in user approves or denies a `meetcal login` from the CLI (no subscription needed, in no menu, noindex); `submit_meet.rs`: `/submit-meet`, where a signed-in user sends the schedule and start lists of a meet MeetCal does not cover yet (no subscription needed, in the header, noindex); and `schedule_builder/`: `/schedule-builder`, where a meet organizer builds, edits, exports and publishes a meet's sessions from its Sport80 entries (public, in the header, indexed; drafts and publishing need sign-in). `/atlas` redirects to the Atlas home page at atlas.meetcal.app, which the Atlas repository serves |
| `src/pages/comp_data/` | The competition data pages, one file each. `wrapped.rs` shows the server's Wrapped answer (`results:wrapped`) and scores nothing itself |
| `styles.css` | All styling |
| `src/main.rs`, `src/bin/meetcal-web-schedule-builder.rs` | The two Wasm apps: the site, and `/schedule-builder` alone, so the builder adds nothing to any other page's download ([docs/architecture.md](docs/architecture.md#two-apps-the-site-and-the-schedule-builder)) |
| `index.html`, `schedule-builder.html`, `scripts/generate-bootstrap.sh`, `shells/` | The page shell (`schedule-builder.html` is `index.html` building the builder's binary), each route's prerendered first frame (`shells/`, kept equal to the app by `tests/shells.rs`; `UPDATE_SHELLS=1 cargo test --test shells` rewrites it), and the post-build hook that writes each app's Wasm bootstrap, the preloads and one shell per route under `dist/seo/`, and builds the Schedule Builder's app into `dist/` after the site's |
| `vercel.json` | Build command, security headers (the CSP), the rewrites that serve each route's metadata shell, and no Git deployments: Vercel builds only when someone deploys, so the live site can be older than `master` ([docs/architecture.md](docs/architecture.md#deploying)) |
| `tests/e2e/` | Playwright: routes, layout, accessibility, security headers, visual baselines, the data pages against mocked Convex answers, and `performance.spec.ts`: each main route's bytes, requests, LCP and CLS, and the filters' blocking time, on a Slow 4G phone (mobile Chromium only) |
| `tests/config/` | Node tests of `vercel.json` and the built shells, including each app's Wasm raw and brotli-11 size budgets and the cap on files asked for before it (`loading.test.mjs`), and of which module may import which (`layers.test.mjs`) |
| `tests/budgets.json` | Every size, request and timing budget the config tests and `performance.spec.ts` hold the site to; raising one is an edit here in the pull request that needs it |
| `docs/` | [architecture.md](docs/architecture.md) (how the pieces fit, and adding a page), [testing.md](docs/testing.md) |

## Commands

Run from this folder.

| Task | Command |
|---|---|
| Dev server (http://localhost:3000) | `mise run run` (the site alone, without the Schedule Builder; `mise run run-schedule-builder` serves the Schedule Builder on http://localhost:3001/schedule-builder) |
| Format (Leptos `view!` included) | `mise run fmt` |
| Lint | `mise run lint` (`cargo fmt --check` + `clippy -D warnings`) |
| Rust tests | `cargo test --locked` |
| Rust gate | `mise run check-all` |
| Release build | `mise run build` (both apps, into `dist/`) |
| Browser tests | see [docs/testing.md](docs/testing.md) |
| Dependency audit | `mise run audit` and `npm audit --audit-level=high` |

`CLERK_PUBLISHABLE_KEY` is read at compile time (`.env.example`); without it the data pages show a configuration error instead of the sign-in. `MEETCAL_CONVEX_URL`, also compile time, points a build at another Convex deployment; unset, it reads production, and production's CSP only allows the production deployment.

## Verify

Run before opening or updating a PR that touches this folder:

| Gate | Command | Pass when |
|---|---|---|
| Rust | `mise run check-all` (without `mise`, `bun run verify` from the root runs the same Cargo checks) | Exit 0 |
| Release build | `CLERK_PUBLISHABLE_KEY=pk_test_e2e mise exec -- trunk build --release --locked` | Exit 0 |
| Config | `npm run test:config` | Exit 0 |
| Browser tests | `npm run typecheck` then `npm run test:e2e` | Exit 0; WebKit runs in CI if it is not installed locally |

CI (`.github/workflows/web.yml` at the root) runs the same gates except the audits. The Dependency Audit workflow (`.github/workflows/dependency-audit.yml`) runs each audit on a pull request that changes its manifest, lockfile or `cargo-audit` version and every day, and keeps an issue open while the daily run fails. A UI change should come with a screenshot or a running demo when asked.

## Code Quality

- A module imports only its own layer and the ones before it: `js`, `utils`, `auth`, `utils::api`, `routes`, `shared`, `components`, `pages`, `app`; and no page imports another. `tests/config/layers.test.mjs` refuses the rest. What two pages need goes in `src/shared/`.
- Every data call goes through `src/utils/api/`: add a query to `queries`, never build a Convex URL in a page. Arguments are the query's own, camelCase; use `#[serde(rename_all = "camelCase")]` on argument structs.
- Answer types live beside the page that reads them (or in `src/shared/models.rs` when shared). Fields a newer answer adds and an older one lacks are `#[serde(default)]` optionals, so a deploy and a view rebuild can land in either order. Once every deployed server and rebuilt view sends the field, remove the default in a follow-up, so an answer that loses the field is unreadable instead of read as `false` or empty.
- Pages load through `src/shared/loading.rs`: a `Load` (or `load_query`) per answer, keyed by the request, read with `table_response` / `select_response`: one skeleton, one error line with a Try Again button, one empty state. A key is an `Option`: `None` is nothing to ask yet, which sends no request and reads as `LoadState::Idle`, so the page's prompt is written there and no `fetch` answers for a missing key. A status line is a `DataStatus`, whose `tone` gives it its role (`tests/config/styles.test.mjs`). What a tap sends (a save, an export, an approval, a submission) is a `Send` (`src/shared/send.rs`): idle, sending what was asked, failed with a `retry` that asks it again, or done. Its `Leaving` says whether leaving the page cancels it or lets it finish, and `clippy.toml` refuses `spawn_local` and `abortable` in a page. Never read a `LocalResource` directly: it shows the previous answer while the next one loads, and queues each request behind the last.
- Every request has a timeout (`REQUEST_TIMEOUT` in `api/transport.rs`); errors shown to users never name the Convex function. When Convex refuses a call, the user reads its own sentence through `FunctionError::sentence()`; submitting a meet and publishing a schedule, whose 429 is a daily limit, add when to come back (`over_the_daily_limit`). A call for a signed-in user goes through `signed_in_call`: `clippy.toml` refuses `session_token` elsewhere. Only `utils/http.rs` sends a request or aborts one: `clippy.toml`'s `disallowed-methods` refuses `fetch`, `XMLHttpRequest` and `AbortController::abort` anywhere else. A file upload (`http::upload`) is cancelled once its progress stops for `UPLOAD_SILENCE_LIMIT`, the app's limit, never after a fixed time from its start.
- Convex alone decides who sees the data pages: the subscription gate asks `accessPass:pass` and shows the page for a pass, the app handoff for a 403 (after `entitlements:refresh`), the sign-in for a 401 and the error card for anything else ([docs/architecture.md](docs/architecture.md#sign-in-and-the-subscription-gate)). The site keeps no entitlement ID and loads no RevenueCat. The premium functions (`SUBSCRIPTION_FUNCTIONS` in `api/catalog.rs`, matching `PREMIUM_FUNCTIONS` in `../convex/lib/access.ts`; a test there compares them) take a shared daily access pass as their `pass` argument, which `utils/api` adds; a new premium function goes in that list. Convex refuses a premium read without a current pass (401) or with a stale one (403). No query carries the user's Clerk session token except `accessPass:pass`, which hands out the pass, `deviceLogin:describe` and `connectors:describe` on `/link` (one user's own CLI sign-in or connector request), and `scheduleBuilder:draft`, `scheduleBuilder:drafts` and `schedulePublications:publications` on `/schedule-builder` (one user's own drafts and publishes): a query that reads its caller is cached per user, so the pass keeps every subscriber on Convex's shared query cache.
- Athlete Wrapped is free on the app and the site, so a shared Wrapped link opens for anyone. It reads the public `results:wrapped` (no pass, no token), which answers the year's stats and never the results behind them; the site must not score Wrapped from `results:search` rows again (a dated search is premium). The page's route has no gate, its metadata is indexable, and it is in the sitemap (`Access::Free` in `src/routes/catalog.rs`).
- New third-party origins need a CSP entry in `vercel.json` (and the config test that pins it). Keep the CSP as narrow as the feature needs.
- Keep the page and its metadata shell in step: a new route touches several files (see [docs/architecture.md](docs/architecture.md#adding-a-page)).

## Recurring lessons

- A data page opens only with a pass. A pass lost while it is open must not break it: a read whose pass could not be fetched is never sent without one (it waits for another fetch, then fails as a 401 would only when Convex refused the pass, else as a connection problem), and a read Convex refuses for its pass (a function error with status 401 or 403) fetches a fresh pass and goes once more. `mockAuth` answers `accessPass:pass` and `entitlements:refresh` so no test reaches the real deployment (the mocks' CORS preflight allows their `authorization` header), and a premium read's mocked `args` include `pass` (`pass_test`).
- Convex's HTTP API writes the numbers of a value answer as floats (`2.0`). `utils/api` turns whole numbers back into integers so integer fields parse; answers sent as JSON text (`{ json }`) never had the problem. Mocks in tests use integers, so they cannot catch a regression here: keep the unit test in `utils/api`.
- A Convex view is fresh while its source tables are unchanged, whatever code built it. A page that needs a new field from a view-backed answer will not see it on production until the view is rebuilt (`../docs/backend.md`).
- Every read is a JSON `POST`, so the browser sends a CORS preflight first. Playwright mocks must answer `OPTIONS` (`routeQuery` in `tests/e2e/support/api.ts` does).
- `/schedule-builder` is its own Wasm app. A link from it to another page, or from another page to it, must be a whole-page load: link through `link_rel` (`attr:rel=link_rel(path)`), never a bare `<A>` or `use_navigate` across the two. Code the builder imports from elsewhere in the crate ships in its Wasm too, and code only the builder uses must stay out of the site's binary (`src/main.rs` mounts `SiteRoutes`, which has no builder route).
- A view that reads a `Memo` and then the memo it is computed from misses a change that leaves the first one equal (`reactive_graph` 0.2). Decide such a value in one `Memo`, as `build_label` in `schedule_builder/mod.rs` does.
- `trunk serve` has no CSP; only a Vercel deploy (or `tests/e2e/security.spec.ts`) shows a CSP violation.
