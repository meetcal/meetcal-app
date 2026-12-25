# Recurring Defects

Each entry: what it looks like here, what to do instead, and a search that finds candidates. The searches use `rg`; run them from the repository root.

## One Rule Written Twice

**Looks like:** a second copy of a helper that already exists, written because the first was not searched for. Seen as six hand-written promise chains beside `createWriteChain`, the same stack header options in fifteen screens, one records table in two screens, `isRecord` under three names, the weight-class, gender and date helpers defined several times in `convex/`, capitalise and "no value" helpers repeated across website pages, and fetch routines and answer types duplicated across CLI commands.

**Do instead:** search by what the code does before writing it, and import what you find. When the existing one is too narrow, widen it and move its callers in the same pull request.

**Search:** `rg "export (const|function) (format|parse|sort|compare|normalize|chunk|is[A-Z])\w*" src convex`, then the same verbs in `crates web/src cli/src`; `rg "fn (format|parse|sort|normalize)_\w+" crates web/src cli/src`.

## A Filter Written Twice

**Looks like:** a filter built for one surface when another already offers it. Seen as Qualifying Totals, Standards and International Rankings, each with one list of sections on its screen and another in Widget Settings; the two sorted and labelled the same age groups differently, and the rankings filter had two keys for one field.

**Do instead:** build the sections in `src/lib/comp-data-filters.ts` and import them in both places. Replace a choice the data no longer offers with its `pickOption`, and choose rows with the shared selectors.

**Search:** `rg "FilterSection\[\]" src`. A list that both a screen and a widget offer lives in `src/lib/comp-data-filters.ts`.

## A Client Re-Implements A Server Rule

**Looks like:** the website or CLI computing something Convex already answers: medals, PRs and make rates in a CLI command, a ranking or tie rule on a page. The copies drift, and the surfaces then disagree about the same athlete.

**Do instead:** put the rule in `convex/lib/`, answer it from a query, and have every surface show the answer (AGENTS.md, One Source Across Surfaces).

**Search:** arithmetic on lifts outside `convex/`: `rg "snatch|cj_best|make_rate|sinclair" crates web/src cli/src src --glob '!*test*' -l`. A client that sorts a server answer again: `rg "\.sort\(" src/lib/database src/lib/api`, asking of each "does the query already return this order?" (the app put `88+` after `94` where every other surface follows Convex).

## A Cast Where A Check Belongs

**Looks like:** data from outside the type system given a type without being checked: `as T` after `JSON.parse`, `as unknown as T` on a stored row, a scraper casting fetched JSON, `assertArray<T>` returning rows it never looked at, `#[serde(default)]` or an `Option` hiding a field the server always sends. The value is typed as valid and fails later, far from the read.

**Do instead:** treat API answers, scraped pages, AsyncStorage, SecureStore, URL parameters and deep links as `unknown`, and build the typed value field by field. A value that does not fit is "nothing stored" or an error naming the field, decided at the read.

**Search:** `rg "as unknown as|JSON\.parse\([^)]*\) as |\) as [A-Z]\w+(\[\])?;" src convex --glob '!*test*'`; `rg "serde\(default" crates web/src cli/src`.

## A Type That Says More Than Is True

**Looks like:** a wire type declaring a field non-null while its mapper handles null; one name with two meanings (`Platform` as a string and as an object, two `Meet` interfaces, `Gender` in two casings); a type named for a backend that is gone.

**Do instead:** make the type say what is known at that point. One definition per domain type; a screen's filter type gets its own name.

**Search:** `rg "^export (type|interface) (\w+)" src/types src/data/types -o --no-filename | sort | uniq -d`.

## A Module With Several Jobs

**Looks like:** a file past a thousand lines holding unrelated things: the offline store (six jobs), the API module (clock, cache, every fetcher), the website's `utils/api`, a route file that also defines its components and styles, a provider that runs a state machine.

**Do instead:** when a change adds a second job to a file, put it in its own module. Screens and pages orchestrate; policy lives in `src/lib/`, `convex/lib/`, or a module the page imports, where it can be tested without rendering.

**Search:** `git ls-files src convex crates web/src cli/src | grep -vE "test|_generated" | xargs wc -l | sort -rn | head -20`.

## A Read With No Bound

**Looks like:** a Convex query that reads or answers every row of a table that only grows (every completed meet, every registration for eight meets), a scraper run with no time budget so one slow source times out the rest, a loop over a roster doing one request per name.

**Do instead:** bound every read with an index range and a limit, say in the answer when it was cut (`truncated`), give a multi-source job a budget per source, and chunk name lists with a named size.

**Search:** `rg "\.collect\(\)" convex --glob '!*test*'`; `rg "Promise\.all\(" src convex --glob '!*test*'`.

## Independent Reads Awaited One After Another

**Looks like:** two or more requests that do not need each other's answers, each awaited before the next starts, so a screen waits for the sum of their round trips instead of the longest. Seen in the app's data widget refresh, WSO Records and the Attempt Estimator, the CLI's `qualify`, `meet-results` and name suggestions, and the website loading Clerk's two files.

**Do instead:** start every read whose arguments are already known, then await them together: `Promise.all` over a fixed, small set in the app (never over a meet-sized collection; see A Read With No Bound), `tokio::join!` or `try_join!` in the CLI, `futures::join!` or one `Load` per answer on the website. Keep a read sequential only when it needs the earlier answer, and then the dependency is visible in its arguments.

**Search:** `rg -U "= await [^;]+;\n\s*(const|let) \w+ = await " src convex --glob '!*test*'`; `rg -U "\.await\??;\n\s*let [^=]+= [^;]*\.await" cli/src web/src`. For each hit, check whether the second call's arguments use the first's answer.

## A Whole Table Downloaded To Show Part Of It

**Looks like:** a client asking for every row of a table and then filtering, slicing or counting it on the device: Records and Qualifying Totals fetched whole to show one organization, gender and age; club trends, meet results and attendance read every row of a meet or club to show one slice. The answer is many times what the screen shows, so it is slow on a phone network and heavy to parse, and it grows with the table.

**Do instead:** send the screen's filters as the query's arguments and narrow on the server with an index (as `reference:records` and `reference:qualifyingTotals` do with their category queries), and answer counts and summaries from Convex rather than computing them from every row. A filter that stays on the device works on an answer already narrowed by the server.

**Search:** `rg -n "args: \{\}," convex --glob '!*test*' --glob '!scrapers/**'` for queries that answer a whole table, then their readers in `src/lib/api/`, `web/src/utils/api/` and `cli/src/utils/backend.rs`; `rg "\.filter\(|\.iter\(\)\.filter|\.into_iter\(\)\.filter" web/src/pages/comp_data cli/src/commands src/app/comp-data` for client-side narrowing of an answer.

## A Failure That Looks Like Success

**Looks like:** an error swallowed into an empty or partial answer: a dropped promise from `Linking.openURL`, a CLI command printing a partial table after one lookup failed, a load error shown as "no results", `catch(() => {})` on a write.

**Do instead:** decide what the user sees for each failure. A rejected promise is caught and reported; a partial answer says it is partial; "nothing found" and "could not load" are different states with different text.

**Search:** `rg "\.catch\(\(\) => (\{\}|undefined|null)\)|catch \{\s*\}" src convex --glob '!*test*'`; `rg "unwrap_or_default\(\)|\.ok\(\)\?" crates web/src cli/src`.

## A Failed Or Partial Read Treated As Empty

**Looks like:** a storage read that throws, a page that did not load or a count that was missing becomes `[]`, `{}`, `0` or `null`, and the next write saves over what was really there: saved ids replaced by one new id, a cleanup that deletes every row a half-loaded source did not list, a subscription with no expiry date read as one that never ends.

**Do instead:** keep three states apart: nothing stored, could not read, read in part. Write or delete only after a complete read; otherwise keep the old copy and stop or retry. A field missing from outside data fails closed.

**Search:** follow each `catch` and `??` in your change to the next write that uses the value: `rg -A2 "catch (\(\w+\) )?\{" src convex --glob '!*test*' | rg "return (\[\]|\{\}|null|new Map)"`.

## A Write Before The Stored Copy Has Loaded

**Looks like:** state starts empty, storage or the server fills it later, and a tap in between saves the empty state plus one item.

**Do instead:** wait for the load inside the write, or merge the change into what is stored now. Test it with a load that has not finished when the user taps.

**Search:** each `useState([])` or empty module variable that is both loaded in an effect and written to storage.

## An Older Answer That Lands Last

**Looks like:** two runs of the same async work overlap (a prop changed, the user signed out, a screen refocused, a callback fired twice) and the one that started first finishes last, so the old answer replaces the new one. Seen in account state, search results and exports. A check before the `await` does not help; the state changes during it.

**Do instead:** after every `await`, check that this run is still the newest before writing state or storage: a `cancelled` flag set by the effect's cleanup, or a counter captured at the start. When every write must land in order, use `createWriteChain` (`src/lib/data/write-chain.ts`), and read the input inside the chained task, not when it is queued. Test it by finishing the first call after the second.

**Search:** `rg -n "await " src/hooks src/contexts src/app src/lib` in the files you touch; for each, name what can change during the wait.

## A Name Used As An Identity

**Looks like:** lifters matched by name (two people share one), meets matched by name (a yearly meet keeps its name, and one meet is listed under two names or ids), or rows treated as duplicates because their numbers are equal. The result is a merged person, a dropped year, or a cleanup that deletes a namesake.

**Do instead:** use the id the code already has: `rg "export const \w*(Key|Identity|Id)\b" convex/lib` lists the shared keys for lifters, meets and counted rows. Where only a name exists, add what separates two of them (date, membership number, birth year) and leave uncertain pairs apart. Test two different things with one name, and one thing listed twice.

**Search:** `rg "new (Set|Map).*\.(name|meet)\b|groupBy.*name" src convex web/src cli/src`.

## A Limit Applied Before The Filter

**Looks like:** `.take(20)` and then dropping hidden federations, other divisions or duplicates, so the answer has fewer than 20 rows, or none, while more exist. Or a cap filled by one large group before the others are read.

**Do instead:** filter while reading and stop at the limit, with a separate bound on rows read, and say when the bound cut the answer. Test with the newest rows all filtered out.

**Search:** `rg -A4 "\.take\(|\.slice\(0," convex --glob '!*test*' | rg "filter"`.

## One Case Fixed, Its Siblings Left

**Looks like:** the reported screen, branch, caller or surface is fixed, and the ones beside it with the same line keep the bug; a rule changes on the server while a client still enforces or prints the old one; a new thing is added to the list in front of you and not to the others its kind belongs to.

**Do instead:** treat a report or a review finding as one example. Search for the line that was wrong and for the value that changed, in every spelling (the number, the number with its unit, the arithmetic that makes it), and fix every hit that has the same problem. List the ones you left and why.

**Search:** `rg` the exact expression you just replaced, across `src convex web/src cli/src plugins docs`.

## A Neighbour's Defect Copied With Its Code

**Looks like:** a new screen, query or command is modelled on the one beside it, or both are moved onto one shared piece, and what was wrong with the first is now wrong twice: a raw `TypeError: Network request failed` under a Retry button, a list with no offline state, a filter that skips a hidden federation. "It should look like the club list" asks for its look, not its bugs.

**Do instead:** before you copy or extract, go through the original's states one by one (loading, empty, offline, failed, one row, thousands of rows) and compare each with what the rest of the app does. Where a shared helper exists, use it in the shared piece, so the original is fixed too, and say so in the summary. For a load that failed or is offline that helper is `LoadFailureState` (`src/components/ui/LoadFailureState.tsx`): an error's own `message` is for the log, never for the screen.

**Search:** `rg "\{(error|\w*Error)(\.message)?\}" src --glob '*.tsx'` for error text shown as it is, and `rg "LoadFailureState" src` for the screens to follow.

## State That Does Not Recover After A Failure

**Looks like:** a guard set before the work and never cleared when the work fails: a "requested" ref that blocks a retry after a failed fetch, a throttle kept after the call it throttles failed, a login marked collected before its token exists.

**Do instead:** set the guard when the work succeeds, or clear it in the failure path. Write the test that fails the first attempt and expects the second to run.

**Search:** read every `useRef`, in-flight map and throttle row your change touches, and follow its failure path.

## A Missing Value Shown As A Real One

**Looks like:** a null rendered as `0` (a bodyweight, an unset record), a raw stored value shown where a label belongs (`69`, `+110`, `Female`), a summary built from empty parts (" •  • ").

**Do instead:** format through the one formatter for that kind of value, which knows the "no value" text. Build joined text from the parts that exist.

**Search:** `rg "\?\? 0|\|\| 0|unwrap_or\(0" src/app src/components web/src/pages cli/src/commands`.

## A Screen That Draws Its Own Loading, Empty Or Failed State

**Looks like:** a screen with its own `centerContainer`, `emptyTitle` and `retryButton` styles. Four screens in one flow worded being offline four ways, two of them offered no Retry, and three printed the exception's message.

**Do instead:** render `LoadFailureState` (`src/components/ui/LoadFailureState.tsx`) with a singular subject for a load that failed or is offline, `EmptyState` for nothing to show, and `CenteredLoading` while it loads. The lint rule `meetcal-owners/one-owner` keeps the failure wording inside `LoadFailureState`.

**Search:** `rg "retryButton|emptyTitle|centerContainer" src --glob '!*.test.*'`.

## A Snatch Function With A Clean & Jerk Copy

**Looks like:** two functions, or two halves of one, that differ only in `snatch1` and `cj1`. The attempt estimator had four such pairs, and its two lifts used different default jumps without anyone deciding it.

**Do instead:** take the lift as an argument and read the attempts with `attemptsOf(row, lift)` (`src/lib/athletes.ts`). Name each lift's numbers in one table, as `LIFT_POLICY` in `src/lib/attempt-estimator.ts` does.

**Search:** `rg "snatch1.*snatch2" src --glob '!*.test.*'`.

## A Decision Made From Text

**Looks like:** branching on an error message, a sort key or list key compared as a string with a wildcard default, a flag parsed differently by sibling commands.

**Do instead:** carry the decision in a type: an error class or status, an enum the compiler checks for exhaustiveness, one parser per argument used by every command.

**Search:** `rg "message\.(includes|contains)|\.to_string\(\)\.contains\(|_ =>" src crates web/src cli/src --glob '!*test*'`.

## Output Whose Shape Depends On The Data

**Looks like:** JSON or CSV whose keys change with a flag or with whether a section is empty, a query whose answer differs in shape from its sibling's.

**Do instead:** every key is always present; an empty section is an empty list. A change to an answer is checked against every reader (`src/lib/api/`, `web/src/utils/api/`, `cli/src/utils/backend.rs`, `plugins/ios-app-intents/MeetCalAPI.swift`) and against shipped builds.

**Search:** `rg "skip_serializing_if" cli/src web/src`.

## A Test That Only Shows A Library Or Its Own Fixture Works

**Looks like:** a test that parses a literal and asserts the same literal in the matching field (seventeen CLI files that checked clap stored an argument, serde tests over JSON typed beside them), or one that asserts a value the test itself built (a list sorted by a closure in the test, a summary made by the test's own helper). It fails only when someone renames a field, and its name suggests a rule is checked that is not.

**Do instead:** test the decision our code makes: what is refused, how rows are ranked, what a malformed answer does. Shapes are held by the recorded answers in `fixtures/wire/`, and arguments by the help examples (`cli/tests/it/help_options.rs`) and the refusals in `cli/tests/it/arguments.rs`.

**Search:** `rg -l "Cli::parse_from" cli/tests` and `rg "serde_json::from_str\(" cli/src --glob '*.rs'`, then read each hit for an assertion our code could not fail.

## A Parser Fix That Patches Old Rows On Every Write

**Looks like:** a writer that recognises rows an earlier version of its parser misread and corrects them as it writes, for ever. Seen four times in the Canadian results import: a snatch rank read as the first clean and jerk, a note such as "guest" left in a name, a Masters age stored as an open weight class, a weight class stored without its division.

**Do instead:** ship the parser fix with a migration, or a re-read of the stored files, that changes the rows once. The writer knows only what the parser reads today.

**Search:** `rg "\b(previous|original|old|was)[A-Z]\w+" convex/ingest convex/lib` for helpers that rebuild a value an old parser wrote.

## Dead Code Left Behind

**Looks like:** a re-export file with no importers, a field nothing reads (a result `id` that is always 0), public items only tests use, a comment describing code that was replaced.

A feature moves to another tool and its options stay behind (the simulator lease left in the gate's lock after simgate took over). A client keeps handling an answer the server stopped sending (`Retry-After`, from the retired Rust API).

**Do instead:** delete what the change orphans, in the same pull request. When a feature moves, read every caller of the function it used: an option none of them passes goes with the feature.

**Search:** `entire graph neighbors --repo . --head --format agent --symbol <Name> --direction in` for each export you stop using; `rg "allow\(dead_code\)" crates web/src cli/src`; `rg "runLocked\("` (the callers of the function a moved feature used, for options none of them passes); `rg "Retry-After|retryAfter" src web cli` for what remains of the Rust API.

## A Reader For A Format Nobody Wrote

**Looks like:** a migration from keys or shapes no build ever stored (three saved-session keys were read on every launch of the Saved tab for 21 months), or a reader of a real old format that nothing says when to delete.

**Do instead:** before writing a migration, name the commit that wrote the old format (`git log -S'<key>' -- .`) and the day the first build without its writer shipped (`docs/testing.md`, Old stored formats). No commit, no migration. Then add the format to `OLD_FORMATS` in `src/lib/old-formats.ts` with that day and the day its reader goes, and read it through `readOldFormat`: six months for what the app can download again, a year for what the user made.

**Search:** `rg -i "legacy|migrat|older build" src --glob '!*.test.*'`; every hit that reads storage names its `OLD_FORMATS` entry.

## A Test That Our Code Cannot Fail

**Looks like:** a test that parses a literal and asserts the same literal in the matching field (clap, serde, JSON), sorts or sums a list with code written in the test, asserts a value its own helper built, checks that a removed command, flag or string is still gone, compares today's code with a copy of the code it replaced, or repeats a case that another test already fails for. Seen as one parse file for each CLI command, hand-written JSON beside the wire fixtures, and one browser spec run in five projects that differ in nothing it checks.

**Do instead:** before writing a test, name the one-line change to our code that would make it fail, and check that no other test fails for that change. If there is none, do not write it. A comparison with replaced code belongs to the pull request that replaces it, and is deleted before the merge.

**Search:** `rg -l "parse_from" cli/tests`, `rg "not\.toContain|doesNotMatch|assert!\(!" -g '*test*'` for strings that no longer exist in the source, and `rg "\b(old|legacy|previous)[A-Z]\w+ = \(|function (old|legacy)" convex-tests src scripts -g '*test*'`.
