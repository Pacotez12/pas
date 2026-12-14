#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

target="x86_64-unknown-linux-musl"
target_dir="${CARGO_TARGET_DIR:-target}"

if ! command -v rustup >/dev/null 2>&1 || ! rustup target list --installed | grep -Fxq "$target"; then
  echo "Falta el target Rust $target. Instalalo con: rustup target add $target" >&2
  exit 1
fi

cargo build --release --target "$target" -p pasd -p pas-cli
# The bundle config reads target/remote; a custom CARGO_TARGET_DIR also gets its own copy.
for out in "target/remote" "$target_dir/remote"; do
  mkdir -p "$out"
  cp "$target_dir/$target/release/pasd" "$out/pasd"
  cp "$target_dir/$target/release/pas" "$out/pas"
done
echo "Binarios remotos listos en target/remote/ y $target_dir/remote/"
