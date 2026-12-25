# Testing

Run from `cli/`:

```sh
mise run check-all    # cargo fmt --check, clippy -D warnings, cargo test
cargo test            # tests only
```

CI (`.github/workflows/cli.yml` at the repository root) runs the same checks with `--locked` on
every change to `cli/`, `convex/` or the shared crate (`crates/`).

## What the suites cover

- **Unit tests**, in a `#[cfg(test)] mod tests` at the bottom of each module: report arithmetic (make
  rates, comparisons and percentage changes), what a cell exports and shows, meet-name
  matching, the retry policy, and paged reads (`src/utils/backend/`). Both answer forms, function
  errors, whole-number floats, weight classes and dates are tested in the shared crate
  (`cargo test --locked` from `../crates/meetcal-wire/`). Club and WSO figures are scored in Convex and tested there
  (`../convex-tests/groupResults.test.ts`).
- **Recorded answers**: `src/utils/backend/wire_fixtures.rs` parses the answer `../fixtures/wire/` holds
  for every function only the CLI reads, and the shared crate's tests those the website reads too. A
  function in the catalog without one fails. Only malformed answers are
  written by hand.
- **Integration tests** in `tests/it/`, one crate: `tests/it/help_options.rs` parses every example in every command's
  help, so no command needs a parse test of its own, and pins `--version` to the crate;
  `tests/it/arguments.rs` lists the arguments a command must refuse. `tests/it/api_retry.rs`
  runs the real HTTP client against a local server that serves scripted Convex answers, to check
  retries, the request body, the User-Agent, and error messages. `tests/it/premium_pass.rs` (the
  access pass on premium reads: fetched once with the saved login, renewed once when refused, the
  messages without a login or a subscription) and `tests/it/login.rs` (`login` and `logout` against a
  scripted device login, with a server that stops listening for a while) and `tests/it/wrapped.rs` (`results:wrapped` is read with neither a pass
  nor the login, and its float numbers parse) use the same server. What they share is in
  `tests/it/support/`: the scripted server, answers as Convex sends them, saved logins in temporary
  folders, and `meetcal(base_url, args)`, which runs the binary with a config and a cache folder of
  its own, so no test reads your own login or cache. `tests/upgrade.rs` is the only other crate: it
  copies an executable and runs it, which fails when another test in the process starts a program
  during the copy. `Cargo.toml` sets `autotests = false` and declares both; `tests/it/targets.rs`
  fails for a crate it does not declare.

No test calls a real deployment. Put report logic in pure functions that take rows, so a test can
feed fixture rows instead of a network.

## Against real data

The recorded answers hold a small invented data set; only a real deployment shows that a command
reads production's data and that a query's reads fit its size. Every command that is
new or touched by a change (including through shared code) must be run locally before a PR, in
all three formats; `AGENTS.md` has the checklist. Run it:

```sh
MEETCAL_CONVEX_URL=https://utmost-retriever-826.convex.cloud cargo run -- <command> ...   # dev
cargo run --release -- <command> ...                                                     # production (reads only)
```

To compare two versions, build both and diff their output for the same arguments, as the move to
Convex did against 2.0.1: identical tables, or differences you can explain.
