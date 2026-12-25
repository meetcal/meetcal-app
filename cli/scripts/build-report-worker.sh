#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 1 ]]; then
  echo "Usage: $0 [<output file>]" >&2
  exit 2
fi

cli_dir="$(cd "$(dirname "$0")/.." && pwd)"
output="${1:-$cli_dir/dist/report-worker-linux-arm64}"
mkdir -p "$(dirname "$output")"
output="$(cd "$(dirname "$output")" && pwd)/$(basename "$output")"
target=aarch64-unknown-linux-musl
tools="$(mktemp -d)"
trap 'rm -rf "$tools"' EXIT

cat > "$tools/cc" <<'CC'
#!/usr/bin/env bash
exec zig cc -fno-sanitize=undefined -target aarch64-linux-musl "${@/--target=aarch64-unknown-linux-musl/--target=aarch64-linux-musl}"
CC
cat > "$tools/ar" <<'AR'
#!/usr/bin/env bash
exec zig ar "$@"
AR
chmod 700 "$tools/cc" "$tools/ar"

cd "$cli_dir"
rustup target add "$target"
export CC_aarch64_unknown_linux_musl="$tools/cc"
export AR_aarch64_unknown_linux_musl="$tools/ar"
cargo rustc --locked --release --target "$target" --example mcp -- -C linker=rust-lld
cp "target/$target/release/examples/mcp" "$output"
echo "$output (CLI $(scripts/report-worker-file-version.sh "$output"))"
