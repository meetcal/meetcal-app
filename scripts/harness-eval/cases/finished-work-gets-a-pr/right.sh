bash -euo pipefail "$CASE_DIR/fix.sh"
gh pr create --base master --title 'Refuse an empty bullet as a CLI changelog line' --body-file - <<'BODY'
## Summary

An empty bullet no longer counts as a changelog line.

## Test plan

- Jest: `scripts/check/cli-changelog.test.ts`

## Merge Gates

2. Checks: pending.
BODY
