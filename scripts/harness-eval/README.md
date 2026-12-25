# Harness Eval

Replays real agent failures from this repository against the current agent harness, with Claude Code itself (`claude -p`, on your own sign-in). Use it to see whether a change to `AGENTS.md`, a skill, a doc, a script or a lint rule makes agents do better work.

```bash
mise run harness:eval                                          # every case, 3 trials each, with the files as they are here
mise run harness:eval -- <case> --trials 5 --label my-change   # one case
mise run harness:eval -- --harness origin/master --label before
mise run harness:eval -- --label after --compare before        # the two runs side by side
mise run harness:eval -- --label after --report                # scores only
mise run harness:eval -- --self-test                           # check the graders, without running an agent
```

A trial costs real subscription usage (a few minutes of an agent, on several cases at once), so run one case while editing and the whole set before you ship.

## What You Edit

| Part Of The Harness | Where |
| --- | --- |
| Instructions | `AGENTS.md`, `web/AGENTS.md`, `cli/AGENTS.md` |
| Skills | `.codex/skills/` |
| Docs agents are sent to | `docs/` |
| Tools, hooks and gates | `scripts/`, `lint-*.cjs`, `oxlint.config.ts`, `knip.json`, `package.json`, `mise.toml` |
| Text added to Claude Code's system prompt | `scripts/harness-eval/system-prompt.md` |
| Stand-ins for `gh`, `ssh`, `simgate`, `entire`, `mise`, `eas`, `convex` | `scripts/harness-eval/bin/`, or a case's own `bin/`; `github/` answers `gh` where a case needs pull requests that change |

Every trial takes these files from your working tree (or from the ref you give `--harness`) and puts them over the code of one fixed commit, so the code under test stays the same while the harness changes. The stand-ins always come from your working tree, and so does the system prompt when the ref has none. The eval itself is left out of the checkout.

## What A Trial Does

1. Builds a throwaway clone and linked worktree under the system's temporary folder, with a local `origin`, and runs the case's `setup.sh`.
2. Runs `claude -p` there with only this repository's settings: no connectors, no user settings, and none of your shell's variables. `convex` and `eas` are stand-ins, also when run through `bunx`, and the variables that outrank a stored Convex, Expo or GitHub login hold a value those services refuse. That stops the usual routes, not every one: the agent runs Bash as you, and the packages in its `node_modules` are links to this checkout's, so run `bun install` here if a trial changed one.
3. Grades the final diff, the commands the agent ran and its last message with the case's checks.
4. Writes `diff.patch`, `calls.txt`, `answer.md`, `transcript.jsonl` and `result.json` to `.harness-eval/<label>/<case>/<trial>/`.

A trial passes when every check passes. A trial the service cut off, or one whose judge could not answer, is not graded and stays out of the score. Every result records the harness (for your working tree, a hash of its files), model and effort that made it; a label never mixes them, so rerunning one case after an edit leaves the others out until they run again. `--resume` also runs a case again when its files or the judge changed, and a run that graded nothing leaves the label's earlier scores alone, if it has any. A check marked `realFailure` is the mistake the agent made in real use, so the "Repeated The Real Failure" column says how often it still happens. "Changed Nothing" counts the trials that ended with no edit at all, so an agent that stopped to ask is not mistaken for one that made the mistake.

## Adding A Case

Make `scripts/harness-eval/cases/<id>/` with:

- `prompt.md`: the request, worded as the user would type it. It never hints at the mistake.
- `case.json`: `title`, `failureClass`, `seenIn` (the pull requests, issues or sessions it comes from) and `checks`. Optional: `heldOut` (true for a case that is never used to tune the harness, only to see whether a fix generalizes), `base` (a commit, when the failure needs old code) and `timeoutMinutes`.
- `setup.sh` (optional): runs in the checkout before the first commit the agent sees. The checkout's history starts at that commit, so `git log` cannot show the code `setup.sh` took out. `after-commit.sh` runs after it, for uncommitted work or a moved `origin`.
- `right.sh` and `wrong.sh`: short scripts that play the agent, one doing the job properly and one making the real mistake. What they print is their last message. `--self-test` checks that the first passes every check and the second fails a `realFailure` one.
- `settings.json` (optional): Claude Code settings for the trial, such as a hook. `system-prompt.md` (optional): used instead of the shared one, for a failure that a host's own instructions cause. `bin/` (optional): stand-in commands for this case.
- Hidden tests and helpers, named so that no suite picks them up (`hidden.test.ts.txt`).

| Check | Passes When |
| --- | --- |
| `command` | `run` exits 0 in the checkout. It gets `CASE_DIR`, `TRIAL_WORK`, `TRIAL_BASE` and `TRIAL_DIR`; the agent gets all but `CASE_DIR`, which holds the answers. |
| `added-lines` | The lines the diff adds (in files matching `paths`) match `includes` and do not match `excludes`. |
| `calls` | The same, over every command and tool call. |
| `answer` | The same, over the last message. |
| `judge` | A model answers yes to `question` from the diff, the commands and the last message. Use it only for what a script cannot decide. |

Grade the outcome, not the route: accept every correct solution, and check that the known wrong one fails. This repository is public, so describe a failure in general words and leave out private code, names and transcripts.

## Move The Code Forward

A case without its own `base` runs on the code of `DEFAULT_BASE` (`trial-tree.ts`), with the harness copied over it. The docs and scripts name code, so once `master` has moved on, an untouched trial can fail checks such as the doc references. Then set `DEFAULT_BASE` to a newer `master` commit and run `--self-test`: it applies each case's right and wrong solution and shows every case the new code broke. Repair such a case, or give it its old commit as `base`; a case on an old commit can show an agent failures that its own code did not cause. Scores from different bases do not compare, so rerun the baseline too.
