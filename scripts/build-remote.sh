#!/usr/bin/env bash
set -euo pipefail

target="x86_64-unknown-linux-musl"

if ! command -v rustup >/dev/null 2>&1 || ! rustup target list --installed | grep -Fxq "$target"; then
  echo "Falta el target Rust $target. Instalalo con: rustup target add $target" >&2
  exit 1
fi

cargo build --release --target "$target" -p pasd -p pas-cli
mkdir -p target/remote
cp "target/$target/release/pasd" target/remote/pasd
cp "target/$target/release/pas" target/remote/pas
echo "Binarios remotos listos en target/remote/"
