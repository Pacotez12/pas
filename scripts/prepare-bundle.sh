#!/usr/bin/env bash
# Builds everything the installable packages ship besides pas-gui:
# local pasd/pas (release) and the static remote binaries for SSH hosts.
set -euo pipefail
cd "$(dirname "$0")/.."
target_dir="${CARGO_TARGET_DIR:-target}"

cargo build --release -p pasd -p pas-cli
mkdir -p target/bundle-bin
cp "$target_dir/release/pasd" target/bundle-bin/pasd
cp "$target_dir/release/pas" target/bundle-bin/pas
scripts/build-remote.sh
