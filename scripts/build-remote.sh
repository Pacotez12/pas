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
mkdir -p "$target_dir/remote"
cp "$target_dir/$target/release/pasd" "$target_dir/remote/pasd"
cp "$target_dir/$target/release/pas" "$target_dir/remote/pas"
echo "Binarios remotos listos en $target_dir/remote/"
