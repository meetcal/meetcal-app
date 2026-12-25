# MeetCal CLI

`meetcal`, a Rust command line tool for MeetCal's competition data: athlete search and Wrapped reports, meet start lists and results, club and WSO reports, rankings, records, standards and qualifying totals. It reads the Convex queries in `../convex/`, the same ones the app and meetcal.app read, over Convex's HTTP API (`src/utils/backend.rs`), and prints tables. What it shares with the website (Convex's envelope and errors, answer types, queries, weight classes, dates) is in the crate `../crates/meetcal-wire/`, which it depends on by path. Users install it through Homebrew (`brew install meetcal/tap/meetcal`).

The repository root's `AGENTS.md` applies here too: its hard rules (worktrees, no production deploys or data writes without authorization, never push to `master`) and its PR workflow. This file adds what is specific to the CLI and names where it differs.

## Differences from the root

- The toolchain is Cargo and mise (`mise.toml` in this folder), not Bun. The root's `mise run check` runs this folder's `cargo fmt --check`, clippy and tests (as CI does) when the branch changes `cli/` or `crates/`, one worktree at a time; [Verify](#verify) lists the rest.
- `mise.toml` pins Rust (CI and the release workflow use the same release) and runs Cargo through mr boxington (mbx, https://mr-boxington.jdx.dev), which caches build output across worktrees: run Cargo through mise (`mise exec -- cargo …`, `mise run …`), which needs mise 2026.9.2 or later. `target/` is a symlink into mbx's store (`mbx clean` removes it); `MBX_DISABLE=1` runs plain Cargo for one command. Change the Rust version in this file, `../web/mise.toml`, `../crates/meetcal-wire/mise.toml`, the workflows and `../web/scripts/vercel-build.sh` together.
- `CHANGELOG.md` is kept as changes land: a branch that changes `src/` or the shared crate's `src/` (other than files of modules only tests build) adds lines under `## Unreleased`, or, when no user sees the change, one of its commits carries the trailer `Changelog: none`. A branch that bumps `Cargo.toml`'s version must also give that version a non-empty section. `mise run check` and the CLI CI refuse the branch otherwise, and the release workflow refuses a tag whose version has no non-empty section; [docs/releasing.md](docs/releasing.md#the-changelog) has the details.
- Publishing a release (a `cli-v*` tag) is an external action, and it also updates the Homebrew tap: do it only when the task asks for a release. [docs/releasing.md](docs/releasing.md) has the steps.
- A change to a Convex query in `../convex/` can change what a command prints. The CLI CI runs on changes to `convex/` for that reason; when you change a query's answer, check the commands that read it (`src/commands/`).

## Layout

| Path | Role |
|---|---|
| `src/main.rs`, `src/parser.rs` | Entry point and the clap command set; `parser.rs` holds every subcommand's arguments and help |
| `src/commands/` | One module per command (`run(args)`), or per pair where a club and a WSO command print the same report (`group_*.rs`: `run_club`, `run_wso`). A command never imports another command and declares no answer type: tests in `commands/mod.rs` refuse both |
| `src/utils/backend.rs` | The only data access: sends a request, revalidates a cached answer and carries the access pass. `backend/catalog.rs` lists every Convex query the CLI reads (`queries::*`: the shared crate's, and the ones only the CLI reads), the premium actions and the login's functions, each query and premium action with its answer's type; `backend/wire.rs` turns the shared crate's envelope and function errors into the CLI's; `backend/pages.rs` reads paged and concurrent queries |
| `src/utils/access.rs` | The access pass premium reads carry: `PREMIUM_FUNCTIONS` and `PREMIUM_ACTIONS` (equal to `convex/lib/access.ts`'s lists), fetching the pass with the saved login, and what a refused read does |
| `src/utils/credentials.rs`, `device_login.rs` | The saved login (`~/.config/meetcal/credentials.json`, 0600), and the device-code login's answers, polling policy and QR code; `src/commands/login.rs` runs `login` and `logout` |
| `src/utils/retry.rs` | The retry policy for throttled and overloaded answers and for requests that got no answer, free of I/O |
| `src/utils/releases.rs`, `upgrade.rs`, `update_notice.rs` | `meetcal upgrade` and the daily new-release notice: the newest `cli-v*` release on GitHub, how this copy was installed and how to replace it (checked against the release's `SHA256SUMS`), and the notice's cache; `src/commands/upgrade.rs` runs `upgrade` |
| `src/utils/output.rs`, `cell.rs` | How results print: tables, or `--format json` / `csv` from the same `Report` of `Rows`. A `Cell` holds the value an export carries and the text a table shows; `clippy.toml` refuses a raw `comfy_table::Table` anywhere else |
| `src/utils/federations.rs` | The federations hidden unless asked for (`HIDDEN_FEDERATIONS`) |
| `src/utils/stats.rs` | Scoring only: divisions, Sinclair (and its coefficients), attempt habits, source-error guards |
| `src/utils/athletes.rs` | One athlete's full history and the lifters who share a name |
| `src/utils/groups.rs` | A club or WSO as a question to a server action, its years, and its not-found message |
| `src/utils/comparison.rs` | The year-over-year table `compare`, `club-compare` and `wso-compare` print |
| `src/utils/wrapped.rs` | Asking for one athlete's scored year, and why a year has no score |
| `src/utils/filters.rs` | Shared options and how they are read: names, genders, dates, `DateRange` (`--year`, `--from`, `--to`), age categories, and `Criterion`, which joins an option to the column it filters: `narrow` keeps the rows every criterion fits, `no_match` names the option at fault and its values |
| `src/utils/names.rs`, `bests.rs`, `format.rs` | Known names and suggestions, past-year bests, and the display formats only the CLI has |
| `src/utils/meet_names.rs` | A meet's series name (its name without year or sponsor) and its editions by year |
| `src/utils/make_rate.rs` | Make-rate tables |
| `../crates/meetcal-wire/src/` | Shared with the website: `envelope.rs` (requests, answers, function errors, number conversion), `query.rs` (`Query<A>` and the queries both read), `answers/` (their types), `elite.rs` (the elite lists and methods), `weight_class.rs` (`WeightClass`, the one reading of a class label ("+110kg", "110+", "48 KG"), how it prints and `sort_by_class`; `../fixtures/weight-classes.json` holds the labels it and `convex/lib/weightClass.ts` must read alike), `format.rs` (dates, times, numbers, the no-value dash) and `names.rs` (`fold`, the one rule for when two names are the same) |
| `src/server_limits.rs` | Tests only: every limit and class list the CLI copies from Convex, compared with the constant in `../convex/` |
| `src/types/` | The types of the answers only the CLI reads; the rest are the shared crate's |
| `tests/it/` | Integration tests, one crate with a module per subject: help examples and refused arguments, and, against a local HTTP server, the retry policy, the access pass, the answer cache and `login`/`logout`. `support/` holds what they share: the scripted server, answers as Convex sends them, a saved login, and `meetcal`, which runs the binary with its own config and cache folders |
| `tests/upgrade.rs` | `upgrade`, a crate of its own because it copies an executable and runs it |
| `scripts/build-release.sh` | Local release builds, for smoke testing |
| `scripts/check-size.sh` | The release binary's and its tarball's size budgets (Linux x64), checked by CI and by the release workflow before upload; raising a budget is an edit here in the pull request that needs it |
| `scripts/bump-version.sh` | Sets the release version in `Cargo.toml` and every copy of it (the lockfile, the README's install line, the website's home page and its shell); `mise run bump-version -- X.Y.Z` runs it |
| `scripts/build-report-worker.sh`, `scripts/install-report-worker.sh`, `scripts/report-worker-file-version.sh` | The hosted MCP server's report worker (`examples/mcp.rs` for Linux ARM64): the release workflow builds it; after a release, `mise run install-report-worker -- X.Y.Z --prod` installs it and `mise run report-worker-version` says which version production runs ([docs/releasing.md](docs/releasing.md)) |
| `scripts/homebrew-formula.sh` | Writes the Homebrew tap's formula from a release's version and `SHA256SUMS`; the release workflow runs it |
| `docs/` | [architecture.md](docs/architecture.md), [testing.md](docs/testing.md), [releasing.md](docs/releasing.md) |

## Commands

Run from this folder.

| Task | Command |
|---|---|
| Run a command | `cargo run -- <command> [args]`, e.g. `cargo run -- search "Maddisen Mohnsen"` |
| Against the dev deployment | `MEETCAL_CONVEX_URL=https://utmost-retriever-826.convex.cloud cargo run -- <command>` |
| Lint | `mise run lint` (`cargo fmt --check` + `clippy -D warnings`) |
| Tests | `cargo test` |
| Full gate | `mise run check-all` |
| Release build | `cargo build --release` |
| Dependency audit | `mise run audit` |

Development builds keep file and line numbers in backtraces but leave out variable names, so tests compile faster (`[profile.dev]` in `Cargo.toml`). To inspect variables in a debugger, set `CARGO_PROFILE_DEV_DEBUG=full` for that command.

## Verify

| Gate | Command | Pass when |
|---|---|---|
| Format, lint, tests | `mise run check-all` (without `mise`, `bun run verify` from the root runs the same Cargo checks) | Exit 0 |
| Local run of every new or changed command | See below | Every one exits 0 with the expected output in all three formats |

**Before opening or updating a PR, run every command that is new or that the change touches, locally, against a real deployment** (production for reads, or the dev deployment with `MEETCAL_CONVEX_URL`). "Touches" includes commands that share code you changed: a change to `utils/output.rs`, `utils/backend.rs`, `utils/stats.rs` or a shared report module (`group_*.rs`, `utils/comparison.rs`) means every command using it. For each command:

- run it with real names and its main flags, in `--format table`, `json` and `csv`: it exits 0, the table reads right, the JSON parses, and the CSV has its header;
- run it with a misspelled meet, club, WSO or athlete name where it takes one, and check the suggestion.

List what you ran in the PR's test plan, and anything you could not run and why. Tests parse recorded answers (`../fixtures/wire/`), and CI never calls a deployment, so this local run is the only check that a command still works against live data.

CI (`.github/workflows/cli.yml` at the root) runs `cargo fmt --check`, `clippy -D warnings`, `cargo test --locked` and the changelog check on pull requests; the Dependency Audit workflow (`.github/workflows/dependency-audit.yml`) runs `cargo audit` on a pull request that changes `Cargo.toml`, `Cargo.lock` or `mise.toml` and every day, since advisories arrive without a change here, and keeps an issue open while the daily run fails; and the CLI Size workflow (`.github/workflows/cli-size.yml`, on changes to `cli/` or `crates/`) builds the release binary to check it against `scripts/check-size.sh`'s budgets (`cargo build --release` then `scripts/check-size.sh target/release/meetcal` runs the same check locally). The release workflow checks the changelog's section for the tagged version, runs the tests and the audit again beside the builds, before it publishes, and runs the size check on the Linux x64 archive before it uploads.

## Code Quality

- Commands print through `src/utils/output.rs` (`output::emit(Report::…)`), never `println!`: that is what makes `--format json|csv` work for every command. Build a cell with the constructor that says what it is (`Cell::text`, `Cell::kilograms`, `Cell::date`), and give a column shown only sometimes `shown_if`, which keeps its key in every export.
- Every data call goes through `src/utils/backend.rs`: add a query to `queries` (`src/utils/backend/catalog.rs`, or the shared crate's `query.rs` when the website reads it too), with its answer's type as `Query<A>`, never build a Convex URL in a command. A read times out when no answer comes or its bytes stop (`Sending` in `src/utils/transport.rs`); `clippy.toml`'s `disallowed-methods` refuses reqwest's whole-request `timeout` outside the transport and the upgrade download. Arguments are the query's own, camelCase (`serde_json::json!({ "ageCategory": age })`).
- A limit copied from Convex gets a row in `src/server_limits.rs`, which fails when either side changes alone. Released CLIs keep the value they were built with: lowering a limit on the server breaks them.
- Name lists travel as JSON arrays, in batches of at most 100 names (the queries' limit).
- Answer types are `serde` structs. A field that some answers lack (start-list rows carry no meet) is `#[serde(default)]` or an `Option`; free-form values from the data (platform names) are `String`, not enums.
- Keep network code out of report logic: commands fetch, then call pure functions (stats, comparisons, meet matching) that tests can drive with fixture rows.
- Errors are `anyhow` with context naming the query or the input; a user-facing failure says what to try (`bail!("No athletes found for WSO ...")`).
- `--version` comes from `Cargo.toml`: bump it with `mise run bump-version -- X.Y.Z`, never in clap or by hand.
- A new premium Convex function goes in `PREMIUM_FUNCTIONS` (`src/utils/access.rs`) as well as the server's and the website's lists, and a premium action in `PREMIUM_ACTIONS` and the server's; keep each a plain `&[&str]` array literal. The saved login's token goes to `accessPass:pass`, `entitlements:refresh` and `apiTokens:revoke` only, never to a data read.
- Commands never prompt or open a browser: `login` must work with no terminal (SSH, servers, agents). Its prose goes to stderr.

## Recurring lessons

- Convex's HTTP API writes the numbers of a value answer as floats (`2.0`). The shared crate's `envelope.rs` turns whole numbers back into integers so integer fields parse; its unit test guards it, since fixtures written by hand use integers.
- A query that reads a whole table or index range can pass on the dev deployment and fail on production, which has far more rows. Check a new or changed command against production before a release.
- A Convex view is fresh while its source tables are unchanged, whatever code built it: an answer that gains a field serves the old shape until the view is rebuilt (`../docs/backend.md`).
- The results hold a few source errors: impossible bodyweights (0.9 kg, 12 kg), totals that are not the snatch plus the clean & jerk, typo'd attempts (`[-63, 633, 65]`, whose best and total the source computes from the typo, so the total check passes them) and placeholder rows (`[100, 200, 300]`). Anything that ranks, maximizes or averages results must go through `stats.rs`: `plausible`, `valid_total`, `valid_lift`, `row_sinclair`, `row_qpoints`, or one bad row tops the list.
- Sinclair and Q-points are separate scales for men and women: rank each gender on its own.
- British Weightlifting (`BWL`) and Weightlifting Canada (`WCH`) results share the results table. Convex leaves them out of every answer unless asked (`includeFederations`, or a `federation` filter naming one; `docs/backend.md` has the rule); the CLI asks for both on athlete lookups, name suggestions, named qualifying totals and the record and qualifying-total category lists (`HIDDEN_FEDERATIONS` in `src/utils/federations.rs`). USA comparisons (rankings, records, previous bests) still leave their rows out unless asked for.
- Q-points use the published formula (`QPOINTS_*` in `stats.rs`, source: https://osf.io/8x3nb/); they do not apply to youth divisions (`qpoints_apply`), and Q-Masters needs an exact age the results do not carry, so the CLI does not compute it. The server's WSO elite lists (`elite`, `convex/lib/elite.ts`) do, with the age a member's registrations give.
- Sinclair uses the IWF's 2021–2024 coefficients (`SINCLAIR_MEN` / `SINCLAIR_WOMEN` in `stats.rs`), the latest set we could confirm; when the IWF publishes a newer set, change them there and `sinclair_coefficient_years!` beside them, which the labels are built from.
- The backend answers, the CLI prints: leaderboards (`results:leaderboard`, `convex/lib/leaderboard.ts`), club and WSO years (`results:groupYears`) and attendance by year (`meets:attendance`) arrive finished, so a rule about them changes only there. The per-row scores the CLI shows beside one athlete's or one meet's results (`plausible`, Sinclair, Q-points in `stats.rs`) are ported from `convex/lib/leaderboard.ts`; a change to them must change both: `tests/fixtures/scores.json` holds what `stats.rs` computes for a few hundred rows, and both `tests/it/score_fixtures.rs` and the server's Jest test check against it (regenerate it with `MEETCAL_UPDATE_FIXTURES=1 cargo test --test it score_fixtures`). Every meet name is paged on the server (`meets:namesPage`); a single query that scans a large table passes on dev and fails on production.
- Some meets publish their results under other names than their start list's. Convex links them (`meet_result_titles`, `docs/backend.md`) and every answer reads through the link: never write an event's name or its results titles in the CLI.
- Many results meets keep one name every year (`Testify Leprechaun Lift-off`), and `results:byMeet` answers every year's rows for that name. A meet name alone is not one event: split rows into editions by year (`meet_names::editions_by_year`), and find a meet's other editions by `meet_names::series_name`, not by swapping the year in its name.
- Names are folded with Unicode NFC, like the server's `normalizeName`: use `meetcal_wire::names::fold` for every name match.
