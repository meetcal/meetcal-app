---
name: review-diff
description: Review one MeetCal pull request's diff for bugs, security holes, code quality and cross-surface twins, and report confirmed findings. Use as the review subagent for every pull request that changes code, which finish-work's gate 3 requires.
---

# Review A Diff

You review one change and report; you do not fix, commit, push, merge or spawn subagents. The brief gives you the branch or diff, the task it implements, and its source map (the single source of each rule, limit, label, sentence, data shape and error the change adds, and how each surface reads it). Read the diff with `git diff origin/master...HEAD`, then the code it touches and its callers (`entire graph neighbors --repo . --format agent --symbol <Name> --direction in`, or `rg`). Stay inside the diff and what it reaches; this is not a repository audit (that is the `review-code-performance-tests` skill).

## What To Look For

- **Bugs.** Wrong results, unhandled errors and rejected promises, off-by-one and boundary cases (zero, one, maximum, maximum plus one), ordering ties, retries and partial failures, stale or duplicate data, effects without cancellation. Take each entry of `avoid-recurring-defects`' [DEFECTS.md](../avoid-recurring-defects/DEFECTS.md) as a question to ask of the diff.
- **Siblings.** For each bug the diff fixes and each value it changes, search for the other places that had the same line: branches, callers, screens, surfaces, docs and copy. One left behind is a finding.
- **Green for the wrong reason.** A budget, exemption, baseline, skip or test expectation the diff loosens instead of fixing what the check found is a finding unless the task asked for it.
- **Meet time.** Meet-local instants go through `src/utils/timezone.ts` / `src/utils/dateTime.ts` with the meet's IANA zone, never the device zone or `new Date("YYYY-MM-DD")` read as local; DST edges and past/current/future session selection.
- **Access.** `/users/me/*` reads and writes are checked on the server through Clerk. Every premium read is in `PREMIUM_FUNCTIONS` (`convex/lib/access.ts`), sends the access pass, and never reads the caller; the app's, website's, CLI's and Siri's lists stay equal to the server's. Try a signed-out caller, a caller without a subscription, and a stale cached session doing a write (`useAuthGuard`).
- **Untrusted input.** API responses, scraped pages, AsyncStorage and SecureStore data, and deep links are `unknown` until validated; no `as T` past `JSON.parse`; empty bodies and non-JSON are errors.
- **Data writes.** Awaited writes, bounded reads, indexes over `.filter()`, schema changes that existing documents still satisfy, migrations that are safe to rerun, and writes that keep views, histories, summaries and search current (`docs/backend.md`).
- **Current users.** Anything a shipped app build or OTA runtime, the website, a released CLI version or the Siri intents call that the diff removes, renames or tightens, or a new data shape an old build shows wrong or blank. A change to a Convex query's answer also changes `web/src/pages/comp_data/` and `cli/src/commands/`.
- **Code quality.** AGENTS.md's Code Quality section and Reliability Guideposts, and any code comment the diff adds (AGENTS.md's Hard Rules).
- **Twins.** For each row of the source map, search for the same rule already written under another name, as AGENTS.md's [One Source Across Surfaces](../../../AGENTS.md#one-source-across-surfaces) describes, in the Rust website and CLI and the Swift intents too. A twin the change should have generalized is a finding.
- **Tests.** Each changed behavior has a test that would fail without the change, asserting results and stored state, not implementation details. No test is one our code cannot fail, or fails only when another test does too ("A Test That Our Code Cannot Fail" in the `avoid-recurring-defects` skill), and none compares new code with a copy of the code it replaces: that one is deleted before the merge.

## Trace Every Change

The bugs reviews miss sit in paths the author never ran. Go through the diff hunk by hunk and answer each question that applies, by reading the code it leads to. Start with `bun run verify:questions`, which prints the lines of the diff that hold the most common of these, each with its question; each line it prints gets a row in the trace. An answer you cannot give from the code is a test to run. "It is unlikely" is not an answer: when an input the code accepts can lose, hide or corrupt data, that is a finding, with a low severity if it is rare.

| The diff adds or changes | Ask |
| --- | --- |
| An `await`, a write, a request | When it rejects, which later steps in the same `try`, loop or function never run, and who needed them? What do the screen, memory and storage each hold afterwards, and does the next identical run repair it? When it finishes last, what does it overwrite? |
| A `catch`, a default, a fallback | Follow the value to the screen or the write that uses it. Can the reader tell it from a real answer? Can it be saved over a good one? |
| A comparison, a `Set` or `Map` key, a lookup by name, a dedupe, a delete | Name two different things that match, and one thing that does not match itself. For lifters: namesakes. For meets: the same event in another year. |
| An order, "latest", "most recent" | Ordered by which field? Insertion order is not date order; rows are deleted and inserted again. |
| A limit, a page, a loop, a `Promise.all` | Work out the largest real input (a national meet has 1,500 entrants) and compare it with Convex's limits per function: 1,000 operations at once, 4,096 index ranges, 32,000 documents read. Is the limit taken before a filter, so rows that are thrown away use it up and the wanted row is never read? What is dropped after the limit, and does an item that always fails block the ones behind it? |
| A key, a format, a normalizer, a rule behind stored data | What is already stored under the old one, on phones and in Convex? Who reads it on the first run after the update? |
| A table, a stored key, a flag, a field | `rg` every reader and writer of the thing it joins or replaces, on all four surfaces, and say which ones the diff left out. Read the module's other exports: a sibling often lists the cases this one misses. |
| A guard, check or comparison taken out or moved | What did the old one catch that nothing catches now? |

## Report

List only findings you confirmed by reading the code or running a focused test, most severe first. Give each one the file and line, what goes wrong, the input or state that triggers it, and the fix you would make. Write "No findings" when nothing survived confirmation.

Then give the trace, so the author knows the review's reach. Fill it in before you write the findings, one row for each `await` or write, fallback, limit, comparison and ordering the diff adds or changes:

| Line | It goes wrong when | What is then lost, hidden or wrong | Stopped by |
| --- | --- | --- | --- |
| `sync.ts:40` `await save(row)` | One save rejects | The rows after it are never saved | Nothing: finding 2 |
| `sync.ts:52` `.take(50)` | More than 50 rows match | The wanted row is not read | `schema.ts:88`: the index holds one row per lifter |

"Stopped by" holds one of two things: the file and line of the code that makes the failure impossible, or "Nothing" and the finding's number. A `catch` that ends the work early stops nothing: say who needed the work it skipped. How rare it is, that it was like that before, that the next run may repair it, and that a comment or the author accepts it are not lines of code: they lower a finding's severity. Every "Nothing" is a finding in the list above. Close with what else you checked and found sound, and what you could not run.
