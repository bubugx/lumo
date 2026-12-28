#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "$0")/.." && pwd)"
output_root="${LUMO_HEADLESS_PACKAGE_OUTPUT:-$repository_root/work/headless-host-linux-packages}"
mkdir -p "$output_root"
output_root="$(cd "$output_root" && pwd)"
cd "$repository_root"

if [[ $(uname -s) != Linux ]]; then
  echo "Build the Lumo Server package on Linux." >&2
  exit 1
fi
target="${LUMO_SERVER_TARGET:-}"
if [[ -n $target ]]; then
  case "$target" in
    x86_64-unknown-linux-gnu) architecture=amd64 ;;
    aarch64-unknown-linux-gnu) architecture=arm64 ;;
    *) echo "Unsupported Linux target: $target" >&2; exit 1 ;;
  esac
else
  case "$(uname -m)" in
    x86_64) architecture=amd64 ;;
    aarch64) architecture=arm64 ;;
    *) echo "Unsupported Linux architecture" >&2; exit 1 ;;
  esac
fi

manifest="$repository_root/apps/desktop/src-tauri/Cargo.toml"
target_root="${CARGO_TARGET_DIR:-$repository_root/apps/desktop/src-tauri/target/standalone}"
mkdir -p "$target_root"
export CARGO_TARGET_DIR="$(cd "$target_root" && pwd)"
profile="${LUMO_SERVER_CARGO_PROFILE:-release}"
cargo build --locked --no-default-features --manifest-path "$manifest" --profile "$profile" --bin lumo ${target:+--target "$target"}
build_directory="$profile"
[[ $profile != dev ]] || build_directory=debug
binary="$CARGO_TARGET_DIR/${target:+$target/}$build_directory/lumo"

version="$(sed -n 's/^version = "\([^"]*\)".*/\1/p' "$manifest" | head -1)"
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
service="$repository_root/apps/desktop/src-tauri/packaging/linux/lumo-headless-host.service"
name="lumo-server_${version}_${architecture}"
install -m 0755 "$binary" "$staging/lumo"
install -m 0644 "$service" "$staging/lumo-headless-host.service"
install -m 0644 "$repository_root/LICENSE" "$staging/LICENSE"
tar -C "$staging" -czf "$output_root/$name.tar.gz" lumo lumo-headless-host.service LICENSE

if command -v dpkg-deb >/dev/null 2>&1; then
  package="$staging/deb"
  install -D -m 0755 "$binary" "$package/usr/bin/lumo"
  install -D -m 0644 "$service" "$package/usr/lib/systemd/user/lumo-headless-host.service"
  install -D -m 0644 "$repository_root/LICENSE" "$package/usr/share/doc/lumo-server/copyright"
  mkdir -p "$package/DEBIAN"
  cat > "$package/DEBIAN/control" <<CONTROL
Package: lumo-server
Version: ${version/-beta/~beta}
Architecture: $architecture
Maintainer: Lumo
Depends: libc6 (>= 2.39), libgcc-s1, zlib1g, ca-certificates
Conflicts: lumo
Section: devel
Priority: optional
Description: Lumo standalone execution server and CLI
CONTROL
  dpkg-deb --root-owner-group --build "$package" "$output_root/$name.deb"
fi
