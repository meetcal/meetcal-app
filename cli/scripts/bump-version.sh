#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: $0 <X.Y.Z>" >&2
  exit 2
fi

version="$1"
cli_dir="$(cd "$(dirname "$0")/.." && pwd)"
repo_dir="$(cd "$cli_dir/.." && pwd)"
export MEETCAL_CLI_VERSION="$version"
perl -0pi -e 's/^version = "[^"]+"/version = "$ENV{MEETCAL_CLI_VERSION}"/m' "$cli_dir/Cargo.toml"
perl -pi -e 's/--tag cli-v\d+\.\d+\.\d+ meetcal/--tag cli-v$ENV{MEETCAL_CLI_VERSION} meetcal/g' "$cli_dir/README.md" "$repo_dir/web/src/pages/home.rs"

(cd "$cli_dir" && mise exec -- cargo update --package meetcal >/dev/null)
(cd "$repo_dir/web" && UPDATE_SHELLS=1 mise exec -- cargo test --locked --test shells >/dev/null)

echo "Set the CLI to ${version} in cli/Cargo.toml, cli/Cargo.lock, cli/README.md, web/src/pages/home.rs and web/shells/."
echo "Add the release to cli/CHANGELOG.md, then run mise run check-all in cli/."
