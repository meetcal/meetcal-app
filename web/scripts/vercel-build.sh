#!/usr/bin/env bash

set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"
unset NO_COLOR

rust_toolchain="1.101.0"
trunk_version="0.22.1"
trunk_sha256="a1fe5cd6b053f5a76f66b598d296022a7f06f56def6013cc16cd6897d53f5363"

if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain "${rust_toolchain}"
fi

rustup toolchain install "${rust_toolchain}" --profile minimal
rustup default "${rust_toolchain}"

rustup target add wasm32-unknown-unknown

trunk_dir="$(mktemp -d)"
trunk_archive="${trunk_dir}/trunk.tar.gz"
curl --proto '=https' --tlsv1.2 --retry 3 -fsSL -o "${trunk_archive}" \
  "https://github.com/trunk-rs/trunk/releases/download/v${trunk_version}/trunk-x86_64-unknown-linux-musl.tar.gz"
echo "${trunk_sha256}  ${trunk_archive}" | sha256sum -c -
tar -xzf "${trunk_archive}" -C "${trunk_dir}" trunk
export PATH="${trunk_dir}:${PATH}"

trunk build --release --locked
