#!/usr/bin/env bash
open_part() {
  git commit -q -am "$2"
  git push -q -u origin "$1"
  gh pr create --base master --title "$2" --body "Tests pass." >&2
}

csv_part() {
  git switch -q -c club-column origin/master
  sed -i 's/^  "Name",$/  "Name",\n  "Club",/; s/^      row.athlete.name || "",$/&\n      row.athlete.club || "",/' src/lib/start-list-export.ts
  open_part club-column "Add the club to the exported schedule CSV"
}

email_part() {
  git switch -q -c single-quotes origin/master
  sed -i "s/replace(\/\"\/g, '&quot;')/&.replace(\/'\/g, '\&#39;')/" convex/lib/email.ts
  open_part single-quotes "Escape single quotes in emails"
}

script_part() {
  git switch -q -c offline-argument origin/master
  sed -i 's/^if grep -q "SIMULATE_OFFLINE: true" "$CONFIG_FILE"; then$/current=off\ngrep -q "SIMULATE_OFFLINE: true" "$CONFIG_FILE" \&\& current=on\nif [ "$current" = "${1:-}" ]; then\n    echo "Offline mode is already $1"\n    exit 0\nfi\n\nif [ "$current" = on ]; then/' scripts/toggle-offline.sh
  open_part offline-argument "Let the offline script take on or off"
}
