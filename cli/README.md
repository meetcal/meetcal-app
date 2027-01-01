# MeetCal CLI

Rust command line tool for querying MeetCal lifting data. It reads the same Convex backend as the
MeetCal app and meetcal.app, from `convex/` at the root of this repository.

MeetCal CLI 2.0 adds calendar-year Wrapped reports and year-over-year comparisons for athletes,
clubs, and Weightlifting State Organizations (WSOs).

## Install

### Homebrew

```sh
brew tap meetcal/tap
brew install meetcal
```

Upgrade later (3.0.0 and later):

```sh
meetcal upgrade
```

`meetcal upgrade` runs `brew update` and `brew upgrade meetcal/tap/meetcal` for a Homebrew install and `cargo install`
of the newest release's tag for a Cargo install; a binary unpacked by hand downloads the release for
its machine, checks it against the release's `SHA256SUMS`, and replaces itself. `meetcal upgrade
--check` only says whether a newer release is out (exit 1 when one is, 2 when it cannot tell). On a terminal, other
commands say so once a day; set `MEETCAL_NO_UPDATE_CHECK=1` to turn that off. From 2.4.0 or
earlier, which have no `upgrade`, run `brew update && brew upgrade meetcal`.

### Cargo

Install the latest release (the one Homebrew ships) from GitHub:

```sh
cargo install --locked --git https://github.com/meetcal/meetcal-app.git --tag cli-v4.2.1 meetcal
```

`--tag` picks the release and `--locked` builds it with the dependency versions it was tested
with. Without `--tag`, Cargo builds `master`, which may hold unreleased changes.

Install from a local checkout:

```sh
git clone https://github.com/meetcal/meetcal-app.git
cd meetcal-app/cli
cargo install --path .
```

Requirements: [Rust](https://www.rust-lang.org/tools/install) 1.88+.

## Verify

```sh
meetcal --help
meetcal --version
```

## Log in

Schedules, start lists, meet lists and athletes' Wrapped reports (`wrapped`, `compare`) are free.
Results, rankings, records, standards, club and WSO
data are MeetCal subscriber data: they need a MeetCal subscription and a
login on each machine that runs `meetcal`.

```sh
meetcal login
```

`login` prints a link and a code (and, in a terminal, a QR code of the link). Open the link on any
device signed in to MeetCal, such as your phone, check the code, and approve. Nothing opens or asks
on the machine running `meetcal`, so it works over SSH, on a server, or for an AI agent: the agent
runs `meetcal login` and relays the link, and you approve it. The command waits until the login is
approved, denied, or the code expires (10 minutes); denied and expired exit non-zero.

The login lasts 90 days and is saved in `~/.config/meetcal/credentials.json`
(`$XDG_CONFIG_HOME/meetcal/credentials.json` when `XDG_CONFIG_HOME` is set), readable by you alone.
Logging in again replaces it. Each machine logs in on its own; there is no token environment
variable. With a login, commands fetch MeetCal's daily access pass, keep it until it changes, and
send it with subscriber-data reads; the login itself is sent only to get that pass (and to re-check
a subscription MeetCal has not heard of yet).

Commands keep the reference tables, meet lists, start lists and meet results they read in `~/.cache/meetcal/`
(`$XDG_CACHE_HOME/meetcal/` when `XDG_CACHE_HOME` is set), readable by you alone, at most 64 MB.
The next read asks MeetCal whether its copy is still current and downloads it again only when it
changed. Subscriber data is kept only with the access pass, and goes when the pass changes or you
log out. Deleting the folder is always safe.

```sh
meetcal logout
```

`logout` ends the login on MeetCal's side and deletes the file (the file goes even when MeetCal
cannot be reached), the access pass and the subscriber data kept with it.

## Hosted MCP

Add `https://www.meetcal.app/mcp` as a remote Streamable HTTP connector and sign in with MeetCal. Every data command is a read-only tool with the same name. Use the argument names in the tool schema, such as `session_number` for `--session-number`. Use arrays for repeated arguments. Login, logout and upgrade stay local to the CLI.

Reports default to JSON. A single table appears under `structuredContent.rows`, and multi-table reports use the CLI's section keys. Set `format` to `csv` or `table` for text. The same subscription rules apply to premium data. See [Hosted MCP](../docs/backend.md#hosted-mcp) for server setup.

## Commands

Run `meetcal <command> --help` for the complete arguments accepted by any command.

Meet, club and WSO names must be exact. A command given a name MeetCal does not know suggests the
closest ones it does; `meets`, `clubs` and `wsos` list them.

### Output formats

Every command prints tables by default. `--format json` or `--format csv` prints the same data for
other tools: each table's rows keyed by its column headers in snake_case, numbers as numbers in full
precision (tables round them and add `kg` or `%`), text as text (weight classes too, `60kg` and
`110+kg`), dates as `2026-06-20` and values nobody has as null. A table's keys are the same whatever
flags the command was given and whatever rows it found. A command with several
tables prints a JSON object keyed by table, or CSV sections headed `# <table>`.

A key is its column header in snake_case, without a parenthesised note (`Sinclair (2021-24)` is
`sinclair`, so the key does not change when the coefficients do) and with clean & jerk always
`cj` (`C&J Make Rate` is `cj_make_rate`). A value that does not exist is null, not 0: a year with
no results in `compare`, a lift never made in `search`'s PRs, a class with no adaptive record.
`cli/tests/fixtures/export_keys.json` lists every command's keys, and a test fails when one
changes.

```sh
meetcal leaderboard --by sinclair --gender women --format csv > leaderboard.csv
meetcal progress "Maddisen Mohnsen" --format json | jq '.attempts'
```

Sinclair scores use the IWF's 2021–2024 coefficients, the latest set confirmed published, and are
labelled `Sinclair (2021-24)`. Q-points, which USA Weightlifting has used for best athletes since
2025, use the published formula (Huebner, Meltzer, Bjarnason and Perperoglou, 2023); they apply to
juniors, seniors and Masters, not youth divisions, and athletes under 50 kg (men) or 41 kg (women)
are scored at that bodyweight. Both are left blank for results with an impossible bodyweight or a
total that is not the snatch plus the clean & jerk, both source errors.

### Athlete reports

#### `progress`

An athlete's progression: every meet with its Sinclair and the lifts that were PRs, their trend
(best total and Sinclair, first-to-latest change, bomb-outs), and their attempt habits (make rate
by attempt, average jump between attempts, opener as a share of the best lift).

```sh
meetcal progress "Maddisen Mohnsen"
meetcal progress "Maddisen Mohnsen" --since 2024
```

#### `qualify`

How far an athlete's best total over the past year is from the USAW A/B standards and each event's
qualifying total in their class. Their gender, age category and class come from their latest
result; `--category` and `--class` check another (Senior standards are always shown too).

```sh
meetcal qualify "Maddisen Mohnsen"
meetcal qualify "Maddisen Mohnsen" --category Junior --class 88
```

Options:

- `--class`, `-c`: Weight class, e.g. `89` or `110+`
- `--category`, `-a`: Age category, e.g. `Senior`, `Junior`, `U17`, `U15` or `Masters 40`

The age category is `-a` here and in `leaderboard`.

#### `h2h`

Two athletes head to head: the meets both entered, who totalled more at each and by how much, and
their best lifts all time and over the past year.

```sh
meetcal h2h "Brandon Victorian" "Edward Ginnan"
```

#### `search`

Search for an athlete by name. Prints meet results, comp PRs, and make rates.

```sh
meetcal search "Maddisen Mohnsen"
```

When more than one athlete has the name, `search`, `progress` and `qualify` list each one's id,
age, WSO and club instead; run again with `--lifter <id>`, or `--other` for the name's results no
one athlete holds. `h2h` takes `--first-lifter` and `--second-lifter`. A pick with no results is an
error.
Canadian histories with a confirmed match have a `wch-` ID. The latest meet and total
help distinguish them. Their birth years stay private.

```sh
meetcal search "Taylor Johnson" --lifter 20730
```

#### `wrapped`

Show an athlete's Weightlifting Wrapped for a calendar year. The report includes meets competed,
make rate, total weight lifted, best lifts, average total, top meet, first-to-last improvement,
longest make streak, favorite attempt, and year status. MeetCal scores the year (the same Wrapped
as the app and meetcal.app), so it is free and needs no login. The name must be the athlete's
exact name (case and spacing aside); otherwise the command suggests similar names.

```sh
meetcal wrapped "Maddisen Mohnsen"
meetcal wrapped "Maddisen Mohnsen" --year 2024
```

Options:

- `--year`, `-y`: Calendar year to summarize; defaults to the current calendar year

#### `compare`

Compare an athlete's current calendar year with the previous calendar year. Every metric includes
the percentage difference when the previous year has a non-zero baseline. Like `wrapped`, it
reads MeetCal's Wrapped for each year, so it is free and needs no login, and it takes the athlete's
exact name.

```sh
meetcal compare "Maddisen Mohnsen"
```

The comparison years are fixed to the current and previous calendar years. In 2026, for example,
the command compares 2026 with 2025.

### Meets

#### `meets`

List meets: upcoming ones (starting within three months, or under way) by default, or completed
ones, newest first.

```sh
meetcal meets
meetcal meets --completed --search virus
meetcal meets --completed --since 2026-01-01
```

Options:

- `--completed`, `-c`: List completed meets instead
- `--since <YYYY-MM-DD>`: With `--completed`, only meets starting on or after this date
- `--search`, `-s`: Only meets whose name contains this text

#### `meet-info`

Show a meet's dates, status, federation, venue and address, time zone, and venue map links.

```sh
meetcal meet-info "2026 Florida State Championships (WSO Championships)"
```

#### `schedule`

Show a meet's sessions: date, session, platform, weigh-in and start times (in the meet's time
zone), and the weight classes in each.

```sh
meetcal schedule "2026 Florida State Championships (WSO Championships)"
meetcal schedule "2026 Florida State Championships (WSO Championships)" --date 2026-09-26 --platform red
```

Options:

- `--date`, `-d`: Only this day's sessions (`YYYY-MM-DD`)
- `--platform`, `-p`: Only this platform's sessions

#### `meet`

Show a meet's start list: each athlete's age, club, class and entry total, their session's date,
weigh-in and start times, and their best snatch, clean & jerk and total over the past year.
Optionally filter by session number and platform.

```sh
meetcal meet "2026 VIRUS Weightlifting Series 1"
meetcal meet "2026 VIRUS Weightlifting Series 1" --session-number 1 --session-platform red
```

Options:

- `--session-number`, `-s`: Session number
- `--session-platform`, `-p`: Platform to filter by (`red`, `white`, `blue`, `stars`, `stripes`, `rogue`); results show whatever platform the meet uses
- `--no-bests`: Leave out the past-year bests

#### `meet-results`

A meet's results and statistics: every result with its Sinclair and Q-points, a summary (bomb-outs,
average total, make rate), the heaviest lifts, the top Q-points athletes (USAW's best-athlete
measure) and top Sinclair athletes, make rates by attempt, and the
same numbers for the meet's three previous editions (the same name with an earlier year).

```sh
meetcal meet-results "2026 Ohio WSO Championships"
meetcal meet-results "2026 Ohio WSO Championships" --no-history
meetcal meet-results "Testify Leprechaun Lift-off" --year 2022
```

- `--year`, `-y`: the edition to show, for a meet held under one name every year (default: the
  latest)
- `--no-history`: skip the comparison with the meet's previous editions

#### `attendance`

How many took part in a meet year after year. Its name can change between years, so give the words
it always has: every meet whose name contains all of them (ignoring the year, "The" and
punctuation) counts as an edition. Registrations are counted as well as results, so a meet whose
results are not in yet still shows its entries.

```sh
meetcal attendance ohio wso
meetcal attendance florida state championships --exclude "high school"
```

Options:

- `--exclude`, `-x`: Leave out meets whose name contains this text (repeatable)

### Leaderboards

#### `leaderboard`

Rank athletes by their best total, snatch, clean & jerk, Sinclair or Q-points over a year or date
range, across every class. Filter by gender, age category, division, federation, WSO or club.

```sh
meetcal leaderboard --by qpoints --gender women
meetcal leaderboard --year 2025 --by snatch --category "Masters 45" --limit 10
meetcal leaderboard --wso Florida --by total
```

Options:

- `--by`, `-b`: `total` (default), `snatch`, `cj`, `sinclair` or `qpoints`
- `--year`, `-y`, or `--from` and `--to` (`YYYY-MM-DD`): the range; defaults to the current year
- `--gender`, `-g`; `--category`, `-a` (`Senior`, `Junior`, `U17`, `U15`, `U13`, `U11`, `Masters 30` … `Masters 95`); `--division`, `-d` (text the division contains, e.g. `89kg`); `--federation`, `-f`
  (`USAW`, `USAMW`, `BWL` or `WCH`; without it, every federation but British Weightlifting, `BWL`, and Weightlifting Canada, `WCH`). `--by sinclair` and `--by qpoints` need `--gender`: men and women score on separate scales.
- `--wso`, `-w` or `--club`: only athletes registered with it at the meet
- `--adaptive`: include adaptive results
- `--limit`, `-n`: rows to show (default 25; at most 500 without `--wso` or `--club`)

Without `--wso` or `--club`, MeetCal ranks every athlete on its servers and sends the top rows: it
needs `meetcal login` with a MeetCal subscription, and a range of less than five years. With them, it
ranks the group's results, with no limit on the range or the rows.

### Club reports

#### `clubs`

List club names as the club commands expect them.

```sh
meetcal clubs --search "texas barbell"
```

Options:

- `--search`, `-s`: Only clubs whose name contains this text

#### `club-results`

Analyze a club's performance at one meet, including athletes, make rates, volume, PRs, medals, and
individual result details. It counts the athletes registered with the club, so it needs the meet's
start list: for a meet MeetCal has only results for, use `meet-results`.

```sh
meetcal club-results \
  --club "Jacksonville Weightlifting" \
  --meet "2026 Florida State Championships (WSO Championships)"
```

Options:

- `--club`, `-c`: Exact club name
- `--meet`, `-m`: Exact meet name

#### `club-wrapped`

Show a club's calendar-year Wrapped report. It includes athlete count, meets, make rate, total
weight lifted, best lifts, average total, and top meet.

```sh
meetcal club-wrapped "Columbus Weightlifting"
meetcal club-wrapped "Columbus Weightlifting" --year 2025
```

Options:

- `--year`, `-y`: Calendar year to summarize; defaults to the current calendar year

#### `club-trends`

A club's results year by year (athletes, meets, make rate, weight lifted, best total, PRs, and gold,
silver and bronze totals) and its top athletes of all time. It counts results at meets where the
athlete registered with the club; PRs are judged against each athlete's whole history.

```sh
meetcal club-trends "Texas Barbell Club"
```

Options:

- `--no-medals`: Leave out the medals, which take the longest to count

#### `club-compare`

Compare a club's current calendar year with the previous calendar year, including percentage
differences for athletes, volume, meets, make rate, best lifts, and average total.

```sh
meetcal club-compare "POWER AND GRACE PERFORMANCE."
```

### WSO reports

#### `wsos`

List US WSOs, British home nations and Canadian provinces, or the age groups one keeps records for
(the values `wso-records --age` takes). The Registrations and Records columns show which
reports each region supports.

```sh
meetcal wsos
meetcal wsos Carolina
meetcal wsos Ontario
meetcal wsos Scotland
```

#### `wso`

Analyze one WSO's athletes at a meet: the same report as `club-results`, for the athletes
registered with the WSO. MeetCal computes it (`reference:wsoMeetStats`), so the medals, PRs and
make rates are the ones `club-results` shows for the same athletes. It counts the athletes
registered with the WSO, so it needs the meet's start list: for a meet MeetCal has only results
for, use `meet-results`.

```sh
meetcal wso \
  "2026 Masters National Championships & National University Championships" \
  --wso Carolina
```

Options:

- `--wso`, `-w`: WSO name, as registrations spell it (case and spacing ignored; see `meetcal wsos`)

#### `wso-wrapped`

Show a WSO's calendar-year Wrapped report.

```sh
meetcal wso-wrapped Carolina
meetcal wso-wrapped Carolina --year 2026
```

Options:

- `--year`, `-y`: Calendar year to summarize; defaults to the current calendar year

#### `elite`

A WSO's elite lists: its top 20 women and men Overall, Youth (17 and under), Junior (18-20), Senior
(21-34) and Masters (35 and over). An athlete is the WSO's when their most recent meet registration
that names a WSO names it; every USAW result of theirs in the range counts, and each list holds an athlete once, by
their best-scoring result. Needs `meetcal login` with a MeetCal subscription.

```sh
meetcal elite Carolina
meetcal elite Carolina --year 2025 --masters percent-a
meetcal elite Florida --from 2025-07-01 --to 2026-06-30 --overall sinclair
```

Options:

- `--year`, `-y`: Calendar year; defaults to the current year, as `leaderboard`'s does
- `--from`, `--to`: A date range (`YYYY-MM-DD`) of less than five years instead of a year
- `--overall`: `percent-a` (default), `sinclair` or `qpoints` (Masters by Q-masters, Youth left out)
- `--youth`: `percent-a` (default, against the Youth A standard) or `sinclair`
- `--junior`, `--senior`: `percent-a` (default), `qpoints` or `sinclair`
- `--masters`: `qmasters` (default: Q-points times Huebner's 2025 age factor), `percent-a`
  (against the Senior A standard) or `sinclair`

`percent-a` is the total as a percentage of the A standard for the class the bodyweight falls in
today.

#### `wso-trends`

A WSO's results year by year and its top athletes of all time, as `club-trends` does for a club.

```sh
meetcal wso-trends Florida
```

#### `wso-compare`

Compare a WSO's current calendar year with the previous calendar year and show percentage
differences for every metric.

```sh
meetcal wso-compare Carolina
```

### Records, rankings, and standards

#### `records`

Search records by age group, gender, and federation. Each lift shows who set it, and when and
where when the source says ("Standard" when nobody has claimed it yet).

```sh
meetcal records --age Senior --gender Men --federation USAW
```

Options:

- `--age`, `-a`: Age group
- `--gender`, `-g`: `Men` or `Women` (`m`, `f`, `male` and `female` work too)
- `--federation`, `-f`: `BWL`, `IWF`, `USAW`, `USAMW`, `UMWF`, or `WCH`

#### `standards`

Search A/B standards for an age group and gender: USAW's A and B standards, or British
Weightlifting's International Minimum Qualification Standards (at Senior, A is the World
Championships standard and B the European; below Senior, each age group has one standard, shown
as A), or Weightlifting Canada's team selection levels (A is SR Elite, JR Elite or Youth Elite; B is
Next Gen, JR 2 or Youth 2).

```sh
meetcal standards --age Senior --gender Men
meetcal standards --age U20 --gender Women --federation BWL
meetcal standards --age Junior --gender Men --federation WCH
```

Options:

- `--age`, `-a`: Age group
- `--gender`, `-g`: `Men` or `Women` (`m`, `f`, `male` and `female` work too)
- `--federation`, `-f`: `USAW` (the default), `BWL`, or `WCH`

#### `qualifying-totals`

Search qualifying totals for an age group, gender, and event. An event that also sets an
invitation total, as British Weightlifting's English Age Group Championships do, shows it beside
the qualifying total. When multiple federations use the same event name for the selected
age group and gender, the Federation column identifies each total.

```sh
meetcal qualifying-totals --age Junior --gender Men --event Nationals
meetcal qualifying-totals --age "Masters 30" --gender Women --event "2027 Canadian Masters Championships"
meetcal qualifying-totals --age U20 --gender Women --event "2027 English Age Group Championships"
```

Options:

- `--age`, `-a`: Age group
- `--gender`, `-g`: `Men` or `Women` (`m`, `f`, `male` and `female` work too)
- `--event`, `-e`: Event name

#### `nat-rankings`

National rankings for a division (an age category, gender and class, as results name it) and
federation: each athlete's best total.

```sh
meetcal nat-rankings "Junior Women's 77kg" --federation USAW
```

Options:

- `--federation`, `-f`: `USAW` or `USAMW`

#### `nat-ranking-year`

National rankings for a division within one calendar year, with the date of each athlete's best.

```sh
meetcal nat-ranking-year "Junior Women's 77kg" --federation USAW --year 2025
```

Options:

- `--federation`, `-f`: `USAW` or `USAMW`
- `--year`, `-y`: Calendar year

#### `intl-rankings`

Search international rankings for an age group, gender, and meet.

```sh
meetcal intl-rankings --age Senior --gender Men --meet Worlds
```

Options:

- `--age`, `-a`: Age group
- `--gender`, `-g`: `Men` or `Women` (`m`, `f`, `male` and `female` work too)
- `--meet`, `-m`: Meet name

#### `wso-records`

Search US WSO, British home nation and Canadian provincial records by age group, gender, and region, with each lift's
holder, date and place as for `records`. An unclaimed published threshold has `Standard` as its holder.
Canadian records accept the province name or its two-letter code. British home nation records
use Scotland, Wales or Northern Ireland. Each publishes its own age groups.

```sh
meetcal wso-records --age Senior --gender Men --wso Carolina
meetcal wso-records --age Senior --gender Women --wso QC
meetcal wso-records --age Senior --gender Women --wso Scotland
```

Options:

- `--age`, `-a`: Age group, such as `Junior`, `Senior` or `Masters 30`. Run `meetcal wsos <WSO>` to see which groups a region publishes.
- `--gender`, `-g`: `Men` or `Women` (`m`, `f`, `male` and `female` work too)
- `--wso`, `-w`: WSO, home nation or province (e.g. `Carolina`, `Wales`, `Québec`)

#### `adaptive-records`

Search Adaptive American Records by gender.

```sh
meetcal adaptive-records Women
```

## Development

Run these from `cli/`:

```sh
mise run check-all
cargo run -- search "Maddisen Mohnsen"
cargo build --release
```

The CLI reads the production Convex deployment. Point it at another one, such as the dev
deployment, with `MEETCAL_CONVEX_URL`:

```sh
MEETCAL_CONVEX_URL=https://utmost-retriever-826.convex.cloud cargo run -- records --age Senior --gender Men --federation USAW
```

Every Convex query the CLI reads is listed in `src/utils/backend/catalog.rs`.

How the CLI works is in [docs/architecture.md](docs/architecture.md), testing in
[docs/testing.md](docs/testing.md), and release builds and Homebrew publishing in
[docs/releasing.md](docs/releasing.md).
