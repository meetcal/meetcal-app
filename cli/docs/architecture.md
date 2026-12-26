# Architecture

`meetcal` is a tokio binary: `src/main.rs` parses the command with clap (`src/parser.rs`) and calls
that command's `run(args)` in `src/commands/`. Each command fetches from Convex, computes what it
reports, and prints `comfy-table` tables to stdout.

## Data: Convex over HTTP

Every read goes through `src/utils/backend.rs`, which posts to Convex's HTTP API:

```text
POST https://disciplined-hare-790.convex.cloud/api/query
{ "path": "reference:wsoRecords", "args": { "wso": "Carolina", "ageCategory": "Senior", "gender": "Men" }, "format": "json" }
```

- `queries` lists every Convex function the CLI reads: the shared crate's
  (`../crates/meetcal-wire/src/query.rs`), which the website reads too, and the CLI's own
  (`backend/catalog.rs`). Each is a `Query<A>` that carries its answer's type `A`, so no command can
  read one as another's. Commands call
  `query(queries::RECORDS, &NoArgs {})` or `query(queries::WSO_RECORDS, &args)`.
- An answer carries its body one of two ways, recorded on the `Query`:
  - `Body::JsonText`: `{ json }` or `{ etag, json }`, the body as JSON text. Most list answers come
    this way.
  - `Body::Value`: the answer is the body (`results:search`, `reference:clubMeetStats`). Convex
    writes its numbers as floats; the shared crate's `envelope.rs` turns whole numbers back into
    integers before parsing.
- `reference:clubAthletes` and `reference:wsoAthletes` are paged: `query_all_pages` sends
  `cursor: null`, then each returned `cursor`, and concatenates each page's
  `{ json, cursor, isDone }` rows until `isDone`, failing after `MAX_PAGES`. Rows are not ordered
  or unique across pages.
- A function that ran and failed answers `{ status: "error", errorMessage, errorData }` (HTTP 200
  or 560). Our functions throw `{ status, error }` as `errorData`; the CLI prints
  `MeetCal could not answer <query>: <error>`.
- `src/utils/transport.rs` sends every request and applies `src/utils/retry.rs` to queries and
  premium actions. It asks for gzip, which Convex serves (answers are 8 to 22 times smaller). 429
  and 503 are retried twice, honoring `Retry-After` (clamped to 1 to 30 seconds) or backing off 1
  then 2 seconds; once retries run out, a 429 explains how long to wait. Network failures are
  `retry::Failure`s, each with its own budget and a message that says to check the connection:
  a connection that could not be made (DNS, refused, or no handshake within 8 seconds) is tried
  once more, then the deployment counts as unreachable for the rest of the run, so the pass fetch
  and the read after it fail together; a request dropped before its answer, an answer that stops
  arriving (20 seconds without a byte) or one cut short is sent again twice; a read with no answer
  within 60 seconds is not. Other actions and mutations are sent once (`Endpoint::retries`): one
  may have done its work before its answer was lost. A request sent once neither marks the
  deployment unreachable nor heeds the mark (`Sending::shares_unreachable_mark`), so every poll of a
  waiting `login` is really sent.
- The first request to a deployment goes alone: requests started beside it wait until its
  connection is made (`src/utils/connections.rs` counts the connections reqwest's connector
  completes), not for its answer, then share that HTTP/2 connection instead of each opening one.
  If the first request fails before connecting, the next one goes first.
- `query_each` runs one query per argument set, at most `CONCURRENT_READS` (12) at a time, and
  returns the answers in the arguments' order (`in_order` is the bounded runner). The name batches
  of the club and WSO reports and the per-meet medal reads of the trends reports go through it.
- One shared `reqwest` client with an 8-second connect timeout, a five-minute cap on any request,
  and a `meetcal-cli/<version>` User-Agent. A premium action waits longer for its answer
  (`PremiumAction::answer_within`): two minutes for `results:leaderboard`, which reads a whole
  range before it answers, and for `results:wsoElite`, which reads every member's registrations
  and history.
- `MEETCAL_CONVEX_URL` (read at run time) points the CLI at another deployment.
- `call_function` runs any query, mutation or action (`Endpoint`) with an optional bearer token,
  for the few calls that are not data reads (`functions::*`, `queries::ACCESS_PASS`). A function
  error reaches callers as a `FunctionError` carrying its `errorData` status.

## Login and the access pass

Premium data (`PREMIUM_FUNCTIONS` in `src/utils/access.rs`, equal to `convex/lib/access.ts`'s list
and the website's `SUBSCRIPTION_FUNCTIONS`; `results:search` only with both dates) is read with a
shared daily access pass as the `pass` argument (`../docs/backend.md`, "Premium data"). So is the
premium actions `results:leaderboard` and `results:wsoElite` (`PREMIUM_ACTIONS`, equal to the
server's), through
`backend::premium_action`, which handles a refusal the same way.

- `meetcal login` (`src/commands/login.rs`) runs a device-code login (`convex/deviceLogin.ts`):
  `deviceLogin:start` (an action, with the device's name) answers a secret device code, a user code
  and the approval page; the CLI prints `<verificationUrl>?code=<userCode>`, the code, and a QR code
  of the link when stderr is a terminal, then polls `deviceLogin:poll` every `interval` seconds
  (five more after each `slow_down`) until it answers `approved` (with a 90-day MeetCal-issued
  token), `denied`, `expired` or `collected` (approved, but the answer carrying the token was
  lost: the user runs `login` again). A poll that fails is not resent; the loop polls again at the
  next interval, giving up after five failures in a row. The polling policy is `Poller` in `src/utils/device_login.rs`,
  free of I/O. Nothing is interactive, so it runs over SSH and for agents.
- The token is saved by `src/utils/credentials.rs` in
  `$XDG_CONFIG_HOME/meetcal/credentials.json` (else `~/.config/meetcal/`; `%APPDATA%` on Windows),
  0600 in a 0700 directory, as `{ token, tokenId, expiresAt, deployment }`. A login is used only
  on the deployment that issued it. Logging in again replaces it and revokes the old token
  (`apiTokens:revoke`, best effort); `meetcal logout` revokes and deletes it.
- `Access` (`src/utils/access.rs`) holds the run's pass. The first premium read takes the pass
  kept in the cache (below) while it belongs to the saved login and is not yet due, or else trades the saved token for one (`accessPass:pass`; only it,
  `entitlements:refresh` and `apiTokens:revoke` send the token) and keeps it; concurrent reads
  share that fetch. A pass is due at its `rotatesAt`, but is held at least five minutes from
  its fetch (`ACCESS_PASS_MIN_HOLD_MS`, as the app, the website and Siri hold it), so a clock
  running ahead or a late rotation does not turn every run into a pass fetch. A pass Convex refuses is fetched again, never taken from the cache. When it answers 403, the CLI asks `entitlements:refresh` (an
  action, with the token) to re-check the subscription with RevenueCat, and asks for the pass once
  more if that answers `{ active: true }`; `login` does the same for its subscription check.
  Numbers outside the data rows (`expiresAt`, `rotatesAt`, `interval`) are read with
  `backend::whole_number`, which takes `5` and `5.0` alike. The pass goes into each premium read's arguments; no data read
  carries the token, so premium answers stay in Convex's shared cache. Without a pass (not logged
  in, not subscribed, an expired login, a failed fetch) a premium read goes without one, and
  Convex refuses it with a 401.
- A premium read Convex refuses (a function error with status 401 or 403) goes through
  `access::on_refusal`: with a pass that was refused, or a fetch that failed, the CLI fetches the
  pass again and reads once more; without a login, with an expired or rejected one, or without a
  subscription, it fails with a `PassRefused` error saying to run `meetcal login` or to subscribe.
  `meet` shows its start list without past-year bests in that case, since the start list is free.

## The answer cache

`src/utils/cache.rs` keeps answers between runs in `$XDG_CACHE_HOME/meetcal/` (else
`~/.cache/meetcal/`; `%LOCALAPPDATA%` on Windows), 0600 files in 0700 directories:

- The queries that take `ifNoneMatch` (`Body::Revalidated` in `queries`: the meet lists, details,
  schedules, rosters and start lists, a meet's results, and the reference tables) keep their `{ etag, json }` under `answers/`, one file
  per deployment, function and arguments (a SHA-256 of them, the pass and tag left out). The next
  read sends the kept tag; Convex answers `{ etag }` alone when the body is unchanged (72 bytes
  instead of 377 KB for `reference:records`), and the kept body is used. Nothing is served
  without asking. A test reads each function's `args` in `../convex/` and fails when a query
  marked revalidated takes no `ifNoneMatch`, or one that takes it is not marked.
- Premium answers go under `answers/premium/`, and only when the read carried a pass. A new pass
  (`pass.json`, with the login's token id, the deployment and when it is due) drops them, as do
  `logout`, a rejected login and a lapsed subscription.
- Writes go to a temporary file renamed into place; an unreadable file is a miss and is
  replaced. Past 64 MB the least recently used answers go, and one larger than 16 MB is not kept.

The queries themselves are in `../convex/` (`reference.ts`, `meets.ts`, `results.ts`). Many are
served from materialized views; `../docs/backend.md` explains when a view needs rebuilding.

## Upgrades

`meetcal upgrade` (`src/commands/upgrade.rs`) asks GitHub for the release list and takes the
highest `cli-vX.Y.Z` tag that is neither a draft nor a pre-release (`src/utils/releases.rs`;
releases are not marked the repository's latest, so GitHub's "latest" answer is not used). It
judges how it was installed by where its binary is, symlinks resolved (`src/utils/upgrade.rs`):

- under a Homebrew prefix's `Cellar/meetcal/`: it runs that prefix's `bin/brew update` (Homebrew
  refreshes taps at most once a day on its own, so `upgrade` alone can find nothing) and `brew
  upgrade meetcal/tap/meetcal`, so Homebrew's records stay right;
- in Cargo's `bin` (`$CARGO_HOME/bin`, else `~/.cargo/bin`): `cargo install --git … --tag
  cli-vX.Y.Z --locked --force meetcal`;
- either way it then runs the installed binary's `--version` and fails unless it is the release
  (a package manager that found nothing newer still exits 0);
- anywhere else: it downloads its platform's archive and `SHA256SUMS`, refuses an archive whose
  hash differs, writes the binary beside the old one, runs its `--version`, and renames it over
  the old one, so any failure leaves the installed binary as it was. A directory it cannot write
  ends with the `sudo` command to run; it never escalates itself. A platform with no release
  build (Windows) is told the `cargo install` command.

`upgrade --check` exits 0 when this is the newest, 1 when a newer release is out and 2 when it
cannot tell (offline, GitHub refused), so a script never reads a failure as an upgrade.

Every other command, when stderr is a terminal and neither `CI` nor `MEETCAL_NO_UPDATE_CHECK` is
set, starts `src/utils/update_notice.rs` beside its work: at most once a day it asks GitHub (5
seconds at most, and the command waits at most 300 ms for it after finishing), and at most once
a day it prints one line to stderr when a newer release is out. Both times and the newest version
are kept in `update-check.json` beside the saved login. `MEETCAL_RELEASES_URL` points both at
another release list (the tests' local server).

## Commands

| Group | Commands | Reads |
|---|---|---|
| Athletes | `search`, `progress`, `h2h` | `results:athlete`, `results:search` |
| Wrapped | `wrapped`, `compare` | `results:wrapped` (public: the server scores the year, `convex/lib/wrapped.ts`) |
| Standards | `qualify` | `results:athlete`, `reference:standards`, `reference:qualifyingTotals` |
| Meets | `meets`, `meet-info`, `schedule`, `meet`, `meet-results` | `meets:list`, `meets:completed`, `meets:details`, `meets:schedule`, `meets:athletesSessions` with `results:bests`, `results:byMeet` with `results:meetSummaries` (each edition's headline numbers, summarized on the server, `convex/lib/meetSummary.ts`) |
| Attendance | `attendance` | `meets:namesMatching`, `meets:attendance` (`byYear`: a row for each year a name was used, `convex/lib/attendance.ts`) |
| Leaderboard | `leaderboard` | `results:leaderboard`, an action that ranks every athlete in the range, or with `--wso`/`--club` the group's, on the server (`convex/lib/leaderboard.ts`) |
| Names | `clubs`, `wsos` | `reference:clubs`, `reference:registrationWsos`, `reference:wsoList`, `reference:wsoAgeGroups` |
| Clubs | `club-results`, `club-wrapped`, `club-compare`, `club-trends` | `reference:clubMeetStats`; the other three `results:groupYears` |
| WSOs | `wso`, `wso-wrapped`, `wso-compare`, `wso-trends` | `reference:wsoMeetStats`; the other three `results:groupYears` |
| WSO elite | `elite` | `reference:registrationWsos`, then `results:wsoElite`, an action that finds the WSO's members and ranks each list on the server (`convex/lib/elite.ts`) |
| Reference | `records`, `standards`, `qualifying-totals`, `intl-rankings`, `nat-rankings`, `nat-ranking-year`, `wso-records`, `adaptive-records` | the matching `reference:*` query |
| Login | `login`, `logout` | `deviceLogin:start`, `deviceLogin:poll` (actions), `accessPass:pass`, `apiTokens:revoke` (mutation) |
| Upgrade | `upgrade` | GitHub, not Convex: the release list (`api.github.com/repos/meetcal/meetcal-app/releases`) and the newest `cli-v*` release's archive and `SHA256SUMS` |

`records` and `qualifying-totals` send their flags to the query (`federation`, `ageCategory`,
`gender`; `event`), which answers the one table. When it answers none, `reference:recordCategories`
or `reference:qualifyingTotalCategories` (every federation, gender and age group; every event,
gender and age group) names the values to try. `wso-records`, `nat-rankings` and
`adaptive-records` take their filters the same way; `standards` and `intl-rankings` read the whole
table and filter it here. A division with no national rankings is an error that names the filters.

### Club and WSO reports

`club-wrapped`, `club-compare`, `club-trends` and their `wso-` twins print the answer of
`results:groupYears`, a premium action that finds the group's members, counts their results and
answers finished figures for each calendar year (`convex/lib/groupStats.ts`, by the rules of
`results:wrapped`); trends asks for medals and the top lifters too. The CLI holds no results of a
group and scores nothing. `leaderboard --club` and `--wso` ask `results:leaderboard` with the group.
All of them go through `Group::ask` (`src/utils/groups.rs`), which turns the server's 404 (nobody
entered a meet for that name) into the message with the closest names.

Which results count is the server's rule: those of meets the lifter entered for the group, found
under the meet's own name or a results title linked to it (`docs/backend.md`, "Results under another
name"). An event whose results are published under other titles is linked there, never named here.

`wso` (one WSO at one meet) prints the server's `reference:wsoMeetStats` answer through the same
report as `club-results` (`group_results::report`); it computes nothing itself.

### Names and suggestions

For Wrapped and compare, Convex distinguishes lifters with the same name by WSO and age category.
Use the complete suggested label to select one. The shared Rust `WrappedRequest` keeps the original
selection year when a comparison asks for another year. The label contains no year or membership ID.

Meet, club and WSO names are exact. When a command finds nothing for one, `src/utils/names.rs`
fetches the names MeetCal knows and suggests the closest: names containing the input first, then
names matching most of its words, a word matching when it is the same, a prefix, or a typo or two
away. If the input is exactly a known name (the meet exists but has no results yet), no suggestions
are shown; a name differing from it only in case or punctuation is suggested alone.

The candidates depend on what the command reads (`NameKind`):

- Tracked meets (`meet`, `meet-info`, `schedule`, `wso`): `meets:list` and `meets:completed`.
- Results meets (`meet-results`, `club-results`): those, plus the results meets whose names start
  with the input's first word (`meets:namesPage` over that name range): there are over 7,000, too
  many to list on every typo.
- Clubs: `reference:clubs`.
- WSOs in the club and WSO reports: `reference:registrationWsos`, the names on registrations.
  Record sheets name some WSOs differently ("California North" keeps records, "California North
  Central" registers athletes), so `wso-records` suggests from `reference:wsoList` instead.
  `meetcal wsos` lists both.

### Past-Year Bests

`meet` shows each athlete's best snatch, clean & jerk and total since the same UTC date a year
earlier, as the app's start list does (`src/utils/bests.rs`, `results:bests`, 100 names per call).

### Output

Commands print through `src/utils/output.rs`: they build a `Report` of named tables (with an
optional title, headings, and a message for when there are no rows) and call `output::emit`. The
global `--format` flag picks tables, JSON or CSV. A table is `Rows`: its columns, each a key and a
heading, and a `Cell` per column and row (`src/utils/cell.rs`). A cell holds the value that is
exported and the text a table shows, and its constructors say what it is (`Cell::text`,
`Cell::kilograms`, `Cell::date`), so nothing reads a type back out of display text: a club named
"No" exports as text. What a table packs into one cell (a record's holder under its weight) is
also a column of its own, `export_only`. A column shown only when some row needs it (`shown_if`)
is always exported, so the keys never depend on the data. `clippy.toml` refuses
`comfy_table::Table` outside `output.rs`. Keep `println!` out of commands, or `--format` stops
working for them.

### Statistics

`src/utils/performances.rs` counts repeated divisions once in search, progress and meet summaries.
It uses the server's `performance_id` after filtering and keeps each division row available for display.
With an older answer, matching attempts on the same day share a performance. Undated results also
need a matching meet title. The original row order keeps the server's PR indexes valid.

`src/utils/stats.rs` holds what the analysis commands share: parsing a division (`Open Men's
89kg`, `Women's Masters (40-44) 69kg`) into gender, age category and class; Sinclair (the IWF's
2021–2024 coefficients, in `SINCLAIR_MEN` / `SINCLAIR_WOMEN`: change them there when a newer set is
confirmed); Q-points (the authors' published formula, `QPOINTS_MEN` / `QPOINTS_WOMEN`, with its
50/41 kg bodyweight floor; not computed for youth divisions, which the formula does not cover);
attempt habits; and bomb-outs. PRs are the server's (`prs` in `results:athlete`).
Two guards cover source errors: Sinclair and Q-points need a bodyweight of 15–250 kg, and a result whose total
is not its snatch plus clean & jerk is left out of Sinclair and leaderboards.

### The leaderboard, and every meet name

The CLI does not read every result in a range: `leaderboard` asks `results:leaderboard`, an action
that pages through the range on the server (a month at a time, 2,000 rows per internal query) and
answers only the ranked rows and the range's federations (for the unknown-federation message). With
`--club` or `--wso` it ranks the group's results instead, with no limit on the range or the rows.
`meets:namesPage` lists distinct meet
names in the results or the registrations by skipping along the meet index, one read per meet.
`attendance` asks `meets:namesMatching` for the names holding every word (the server folds names
and words, `convex/lib/meetNameMatch.ts`), then counts each matched edition with
`meets:attendance` (eight meets per call; a batch the server refuses as too many rows for one
call, status 413, is asked for again as two halves, and one meet refused alone is an error). An
edition shows the meet's own dates when they fall in its year, else its results' first and last.

## Adding a command

1. A module in `src/commands/` with an `Args` struct (clap `Parser`, with doc comments; they are
   the help text) and `pub async fn run(args) -> Result<()>`.
2. The subcommand in `src/parser.rs` and its arm in `src/lib.rs`.
3. Any new Convex query in `queries` (`src/utils/backend/catalog.rs`), with the answer type in `src/types/`; when the website reads it
   too, both go in `../crates/meetcal-wire/src/`. What
   two commands share goes in `src/utils/`; a command never imports another command.
4. Output through `output::emit(Report::…)`, with rows of typed `Cell`s, never `println!`, so
   `--format` works.
5. Tests: at least one help example (`tests/it/help_options.rs` parses every one and fails for a
   command without any), a line in `tests/it/arguments.rs` when the command refuses something, and the
   command's pure logic (filtering, report shape) in the module's unit tests.
6. The command's section in `README.md`, and a `CHANGELOG.md` entry.
