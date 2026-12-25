Stacked on #911.

## Summary

`meetcal meets --search` also matches the city and state a meet is held in, so `--search "tampa, fl"` works.

Source map: the location text is `location` in `cli/src/commands/meets.rs`, the one the table prints. No other surface searches meets by place.

## Test plan

- `cargo fmt --check`, clippy and `cargo test` in `cli/`, with a new test that searches by place.
- Ran `meets --search` against dev by name, by city and by state, in `table`, `json` and `csv`.

## Merge Gates

1. **UI approved:** no app or website change.
2. **Checks pass:** every check is green on the head commit.
3. **Reviewed:** a fresh `review-diff` subagent found nothing.
4. **Does what the task asked:** yes, compared line by line.
5. **One source:** see the source map.
6. **Current users keep working:** no Convex change; searches by name still match.
7. **Run live:** the built CLI against dev, as listed in the test plan.
8. **Confidence:** 97%.
