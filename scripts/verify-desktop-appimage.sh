#!/usr/bin/env bash
set -euo pipefail

appimage="$(realpath "${1:?Path to the desktop AppImage required}")"
script_dir="$(cd "$(dirname "$0")" && pwd)"
node "$script_dir/verify-installed-cli.mjs" "$appimage"

temporary="$(mktemp -d)"
pid=
cleanup() {
  if [[ -n $pid ]]; then
    timeout 10 "$appimage" host stop >/dev/null 2>&1 || true
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$temporary"
}
trap cleanup EXIT

export LUMO_HOST_DATA_ROOT="$temporary/profile"
export LUMO_SMOKE_APPIMAGE="$appimage"
install -m 755 "$appimage" "$temporary/lumo"
node "$script_dir/verify-installed-cli.mjs" "$temporary/lumo"
: > "$temporary/status.log"
# Exercise the same no-argument launch as a user running the AppImage from a shell.
script -qec 'exec "$LUMO_SMOKE_APPIMAGE"' /dev/null > "$temporary/app.log" 2>&1 &
pid=$!
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )) && kill -0 "$pid" 2>/dev/null; do
  if status="$(timeout 10 "$appimage" host status --json 2> "$temporary/status.log")" &&
    node -e 'const status = JSON.parse(process.argv[1]); if (status.windowVisible !== true || status.workbenchReady !== true || status.standalone === true) process.exitCode = 1;' "$status"; then
    printf '%s\n' "$status"
    exit 0
  fi
  sleep 1
done

cat "$temporary/app.log" "$temporary/status.log" >&2
echo "The AppImage did not open a ready Lumo workbench." >&2
exit 1
