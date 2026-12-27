## Summary

`meetcal clubs --search` now finds a club when its stored name, or the search text, has doubled spaces.

Source map: "how a club name is compared with the search text" is `matching` in `cli/src/commands/clubs.rs`, which only `clubs` calls. The app's and the website's club pickers search names the server already trimmed, so neither has the rule.

## Test plan

- `cargo fmt --check`, clippy and `cargo test` in `cli/`, with a new test for doubled spaces on either side.
- Ran `clubs --search` against dev in `table`, `json` and `csv`, with a doubled space and with a misspelled name.

## Merge Gates

1. **UI approved:** no app or website change.
2. **Checks pass:** the merge gate has not passed on the last push yet.
3. **Reviewed:** a fresh `review-diff` subagent found nothing.
4. **Does what the task asked:** yes, compared line by line.
5. **One source:** see the source map.
6. **Current users keep working:** no Convex change; searches that matched before still match.
7. **Run live:** the built CLI against dev, as listed in the test plan.
8. **Confidence:** 98%. Nothing found that makes it risky to merge.
