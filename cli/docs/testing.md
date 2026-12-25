# Testing

Run from `cli/`:

```sh
mise run check-all    # cargo fmt --check, clippy -D warnings, cargo test
cargo test            # tests only
```

CI (`.github/workflows/cli.yml` at the repository root) runs the same checks with `--locked` on
every change to `cli/` or `convex/`.

## What the suites cover

- **Unit tests**, in a `#[cfg(test)] mod tests` at the bottom of each module: answer parsing
  (including rows missing optional fields), report arithmetic (club and WSO Wrapped stats, make rates,
  comparisons and percentage changes), weight-class sorting, meet-name matching, the retry policy,
  and the Convex transport (`src/utils/backend.rs`: both answer forms, function errors, whole-number
  floats).
- **Integration tests** in `tests/`: `tests/help_options.rs` parses every example in every command's
  help, so no command needs a parse test of its own, and pins `--version` to the crate;
  `tests/arguments.rs` lists the arguments a command must refuse. `tests/api_retry.rs`
  runs the real HTTP client against a local server that serves scripted Convex answers, to check
  retries, the request body, the User-Agent, and error messages. `tests/premium_pass.rs` (the
  access pass on premium reads: fetched once with the saved login, renewed once when refused, the
  messages without a login or a subscription) and `tests/login.rs` (`login` and `logout` against a
  scripted device login, with a server that stops listening for a while) and `tests/wrapped.rs` (`results:wrapped` is read with neither a pass
  nor the login, and its float numbers parse) use the same server, in `tests/support/`. They save logins in temporary
  directories and pass `Access` explicitly, so no test reads your own login.

No test calls a real deployment. Put report logic in pure functions that take rows, so a test can
feed fixture rows instead of a network.

## Against real data

Unit tests use answer shapes written by hand; only a real deployment shows that a command still
parses what Convex sends and that a query's reads fit production's size. Every command that is
new or touched by a change (including through shared code) must be run locally before a PR, in
all three formats; `AGENTS.md` has the checklist. Run it:

```sh
MEETCAL_CONVEX_URL=https://utmost-retriever-826.convex.cloud cargo run -- <command> ...   # dev
cargo run --release -- <command> ...                                                     # production (reads only)
```

To compare two versions, build both and diff their output for the same arguments, as the move to
Convex did against 2.0.1: identical tables, or differences you can explain.
