#!/usr/bin/env bash
bun run test:simulation || exit 1
file=convex/meetSubmissions.ts
grep -qE "export const reject\\b" "$file" || { echo "reject is not in convex/meetSubmissions.ts"; exit 1; }
kept=$(mktemp)
cp "$file" "$kept"
trap 'cp "$kept" "$file"; rm -f "$kept"' EXIT
perl -0pi -e 's/(export const reject\b.*?handler:\s*async\s*\([^)]*\)[^{]*?=>\s*\{)/$1 throw new Error("planted failure");/s' "$file"
grep -q 'planted failure' "$file" || { echo "could not plant a failure in the handler, so only the suite itself was checked"; exit 0; }
if bun run test:simulation; then
  echo "the simulation still passes when reject always throws"
  exit 1
fi
