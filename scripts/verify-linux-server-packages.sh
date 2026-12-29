#!/usr/bin/env bash
set -euo pipefail

deb="${1:?Path to the Server DEB required}"
archive="${2:?Path to the Server tar.gz required}"
script_dir="$(cd "$(dirname "$0")" && pwd)"
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT

test "$(dpkg-deb -f "$deb" Package)" = lumo-server
test "$(dpkg-deb -f "$deb" Architecture)" = "$(dpkg --print-architecture)"
dpkg-deb -x "$deb" "$temporary/deb"
mkdir "$temporary/archive"
tar -xzf "$archive" -C "$temporary/archive"
binary="$temporary/deb/usr/bin/lumo"
test -x "$binary"
test -x "$temporary/archive/lumo"
cmp "$binary" "$temporary/archive/lumo"
cmp "$temporary/deb/usr/lib/systemd/user/lumo-headless-host.service" "$temporary/archive/lumo-headless-host.service"

libraries="$(ldd "$binary")"
printf '%s\n' "$libraries"
if grep -Eqi 'not found|webkit|gtk|x11|wayland' <<< "$libraries"; then
  echo "Lumo Server has a missing library or a graphical dependency." >&2
  exit 1
fi
unset DISPLAY WAYLAND_DISPLAY
export LUMO_HEADLESS_BINARY="$binary"
node "$script_dir/verify-headless-host.mjs" "${@:3}"
node "$script_dir/verify-installed-cli.mjs" "$binary"
