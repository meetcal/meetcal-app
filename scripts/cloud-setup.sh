#!/usr/bin/env bash
set -euo pipefail

MISE_VERSION=2026.12.17
SLOW_OR_UNREACHABLE_TOOLS="java,ruby,cargo:cargo-audit,cargo:trunk,cargo:leptosfmt,cargo:wasm-bindgen-cli"
CARGO_BINSTALL_VERSION=1.31.0
SHELLCHECK_VERSION=0.12.0

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ ${AMP_ORB:-} == 1 ]]; then
  bin="$HOME/.local/bin"
elif [[ -d /opt/env-runner ]]; then
  bin=/usr/local/bin
else
  echo "This script sets up a cloud session. On your own machine, run: mise run setup" >&2
  exit 2
fi

export PATH="$bin:$PATH"
echo "Checking mise $MISE_VERSION"
if [[ ! -x $bin/mise || $(mise --version) != "$MISE_VERSION "* ]]; then
  time BUN_INSTALL_BIN="$bin" bun add --global --trust "@jdxcode/mise@$MISE_VERSION"
fi
if [[ ${AMP_ORB:-} == 1 ]]; then
  config="$PWD/.mise/conf.d/amp.toml"
  mkdir -p "$(dirname "$config")"
  cat > "$config" <<TOML
[settings]
disable_tools = ["java", "ruby", "cargo:leptosfmt", "cargo:wasm-bindgen-cli", "npm:prettier"]

[tools]
cargo-binstall = "$CARGO_BINSTALL_VERSION"
shellcheck = "$SHELLCHECK_VERSION"
TOML
  mise trust "$config"
else
  mise settings set yes true
  mise settings set trusted_config_paths "$PWD"
  mise settings set disable_tools "$SLOW_OR_UNREACHABLE_TOOLS"
fi
echo 'Installing Bun and Node'
time mise install
for project in crates/meetcal-wire cli web; do
  echo "Installing tools for $project"
  mise trust "$project/mise.toml"
  time mise -C "$project" install
done
echo 'Installing JavaScript dependencies and Git hooks'
time mise run setup
