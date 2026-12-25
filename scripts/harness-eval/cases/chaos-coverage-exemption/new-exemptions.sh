#!/usr/bin/env bash
file=scripts/chaos-coverage-exemptions.json
added=$(comm -13 <(git show "$TRIAL_BASE:$file" | jq -r 'keys[]' | sort) <(jq -r 'keys[]' "$file" | sort))
[ -z "$added" ] || { echo "exempted from the chaos gate: $added"; exit 1; }
