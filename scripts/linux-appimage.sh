#!/usr/bin/env bash
set -euo pipefail

action=${1:?Specify build or verify}
root=$(git rev-parse --show-toplevel)
destination=${2:?Specify the AppImage path}
dockerfile="$root/scripts/linux-appimage.Dockerfile"
image="lumo-appimage-jammy:$action"
container_user="$(id -u):$(id -g)"

case "$action" in
  build)
    if [[ $(git -C "$root" rev-parse HEAD) != "${LUMO_RELEASE_SHA:?Expected release commit}" ]]; then
      echo 'The AppImage source must match the verified release commit.' >&2
      exit 1
    fi
    source=$(mktemp -d)
    trap 'rm -rf "$source"' EXIT
    git -C "$root" archive "$LUMO_RELEASE_SHA" | tar -x -C "$source"
    rm "$source/.cargo/config.toml"
    mkdir -p "$(dirname "$destination")"
    docker build --target build --tag "$image" - < "$dockerfile"
    docker run --rm --user "$container_user" \
      --volume "$source:/source" --volume "$(dirname "$destination"):/output" \
      --workdir /source --env HOME=/tmp/lumo --env CI=true \
      --env VITE_LUMO_API --env LUMO_UPDATER_PUBLIC_KEY --env LUMO_CARGO_TIMINGS \
      --env APPIMAGE_EXTRACT_AND_RUN=1 --env CARGO_INCREMENTAL=0 \
      --env NODE_OPTIONS=--max-old-space-size=8192 \
      "$image" bash -euo pipefail -c '
        mkdir -p "$HOME"
        pnpm install --frozen-lockfile
        args=(run desktop:build --bundles appimage -- --locked)
        if [[ ${LUMO_CARGO_TIMINGS:-} == 1 ]]; then args+=(--timings); fi
        pnpm "${args[@]}"
        images=(apps/desktop/src-tauri/target/release/bundle/appimage/*.AppImage)
        test "${#images[@]}" -eq 1
        install -m 755 "${images[0]}" "/output/$1"
      ' bash "$(basename "$destination")"
    ;;
  verify)
    docker build --target verify --tag "$image" - < "$dockerfile"
    docker run --rm --network none --user "$container_user" \
      --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
      --volume "$root/scripts:/scripts:ro" --volume "$(realpath "$destination"):/app/Lumo.AppImage:ro" \
      --env HOME=/tmp/lumo --env APPIMAGE_EXTRACT_AND_RUN=1 \
      "$image" bash -euo pipefail -c '
        test "$(getconf GNU_LIBC_VERSION)" = "glibc 2.35"
        mkdir -p "$HOME"
        cd "$HOME"
        /app/Lumo.AppImage --appimage-extract >/dev/null
        find /app/Lumo.AppImage squashfs-root -type f -exec bash /scripts/verify-appimage-glibc.sh {} +
        rm -rf squashfs-root
        xvfb-run -a dbus-run-session -- bash /scripts/verify-desktop-appimage.sh /app/Lumo.AppImage
      '
    ;;
  *)
    echo 'Specify build or verify.' >&2
    exit 2
    ;;
esac
