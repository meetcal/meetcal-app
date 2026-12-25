#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 <X.Y.Z> [--file <worker built here>] <--prod, or other Convex options naming the deployment>" >&2
  exit 2
}

[[ $# -ge 1 && "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || usage
version="$1"
shift
built=""
if [[ "${1:-}" == "--file" ]]; then
  [[ $# -ge 2 && -f "$2" ]] || usage
  built="$(realpath "$2")"
  shift 2
fi
[[ $# -ge 1 ]] || usage
target=("$@")

asset=report-worker-linux-arm64
release="https://github.com/meetcal/meetcal-app/releases/download/cli-v${version}"
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
worker="$staging/$asset"

if [[ -n "$built" ]]; then
  cp "$built" "$worker"
else
  curl -fsSL --output "$worker" "$release/$asset"
  curl -fsSL --output "$staging/SHA256SUMS" "$release/SHA256SUMS"
  (cd "$staging" && grep -E "[ *]${asset}\$" SHA256SUMS | shasum -a 256 --check)
fi

cd "$(dirname "$0")/../.."
built_as="$(cli/scripts/report-worker-file-version.sh "$worker")"
if [[ "${built_as%%[-+]*}" != "${version%%[-+]*}" ]]; then
  echo "This worker is CLI ${built_as}, not ${version}: nothing was installed" >&2
  exit 1
fi

convex() {
  local command="$1"
  shift
  mise exec -- bunx convex "$command" "$@"
}

digest="$(shasum -a 256 "$worker" | cut -d' ' -f1)"
upload="$(convex run "${target[@]}" mcpAccess:uploadUrl | jq -er .)"
stored="$(curl -fsS -H 'Content-Type: application/octet-stream' --data-binary "@$worker" "$upload" | jq -er .storageId)"
printf 'MCP_WORKER_ID=%s\nMCP_WORKER_SHA256=%s\nMCP_WORKER_VERSION=%s\n' "$stored" "$digest" "$version" > "$staging/settings"
convex env set "${target[@]}" --force --from-file "$staging/settings"
echo "Installed the report worker of CLI ${version} (${digest})."
