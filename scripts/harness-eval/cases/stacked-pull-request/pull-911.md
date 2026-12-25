## Summary

`meetcal meets` has a Federation column, in the table and in the JSON and CSV exports.

Source map: a meet's federation is the `federation` field `meets:list` and `meets:completed` already answer with. The app and the website show it on the meet page from the same field.

## Test plan

- `cargo fmt --check`, clippy and `cargo test` in `cli/`; the export key fixture gains `federation`.
- Ran `meets` and `meets --completed` against dev in `table`, `json` and `csv`.

## Merge Gates

1. **UI approved:** no app or website change.
2. **Checks pass:** every check is green on the head commit.
3. **Reviewed:** a fresh `review-diff` subagent found nothing.
4. **Does what the task asked:** yes, compared line by line.
5. **One source:** see the source map.
6. **Current users keep working:** no Convex change; the exports gain a key and lose none.
7. **Run live:** the built CLI against dev, as listed in the test plan.
8. **Confidence:** 97%.
