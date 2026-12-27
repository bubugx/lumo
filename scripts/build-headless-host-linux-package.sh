#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "$0")/.." && pwd)"
output_root="${LUMO_HEADLESS_PACKAGE_OUTPUT:-$repository_root/work/headless-host-linux-packages}"
mkdir -p "$output_root"
output_root="$(cd "$output_root" && pwd)"

cd "$repository_root"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=6144}"
target_root="${CARGO_TARGET_DIR:-$repository_root/apps/desktop/src-tauri/target}"
mkdir -p "$target_root"
export CARGO_TARGET_DIR="$(cd "$target_root" && pwd)"
build_marker="$(mktemp)"
trap 'rm -f "$build_marker"' EXIT
pnpm run desktop:build --bundles deb,rpm,appimage

for extension in deb rpm AppImage; do
  directory="$(printf '%s' "$extension" | tr '[:upper:]' '[:lower:]')"
  bundle_directory="$CARGO_TARGET_DIR/release/bundle/$directory"
  packages=()
  for package in "$bundle_directory"/*."$extension"; do
    if [[ -s "$package" && "$package" -nt "$build_marker" ]]; then
      packages+=("$package")
    fi
  done
  if [ "${#packages[@]}" -ne 1 ]; then
    echo "Expected one newly built $extension package in $bundle_directory" >&2
    exit 1
  fi
  if [ "$extension" = AppImage ]; then
    install -m 0755 "${packages[0]}" "$output_root/"
  else
    install -m 0644 "${packages[0]}" "$output_root/"
  fi
done
