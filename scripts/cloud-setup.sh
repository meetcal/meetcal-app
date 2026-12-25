#!/usr/bin/env bash
set -euo pipefail

MISE_VERSION=2026.12.17
SLOW_OR_UNREACHABLE_TOOLS="java,ruby,cargo:cargo-audit,cargo:trunk,cargo:leptosfmt,cargo:wasm-bindgen-cli"

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ ! -d /opt/env-runner ]; then
  echo "This script sets up a Claude cloud session. On your own machine, run: mise run setup" >&2
  exit 2
fi

BUN_INSTALL_BIN=/usr/local/bin bun add --global --trust "@jdxcode/mise@$MISE_VERSION"
mise settings set yes true
mise settings set trusted_config_paths "$PWD"
mise settings set disable_tools "$SLOW_OR_UNREACHABLE_TOOLS"
mise install
mise -C cli install
mise -C web install
mise run setup
