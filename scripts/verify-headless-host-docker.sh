#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "$0")/.." && pwd)"
docker_image="${LUMO_HEADLESS_DOCKER_IMAGE:-ubuntu:24.04}"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker command not found" >&2
  exit 127
fi

docker info >/dev/null

docker run --rm \
  --volume "$repository_root:/workspace" \
  --workdir /workspace \
  --env DEBIAN_FRONTEND=noninteractive \
  "$docker_image" \
  bash -lc '
    set -euo pipefail
    apt-get update
    apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      xz-utils \
      build-essential \
      git \
      pkg-config


    case "$(uname -m)" in
      x86_64) node_arch=x64 ;;
      aarch64) node_arch=arm64 ;;
      *) echo "Unsupported Linux architecture" >&2; exit 1 ;;
    esac
    node_version=22.22.3
    node_archive="node-v${node_version}-linux-${node_arch}"
    curl --fail --silent --show-error --location \
      "https://nodejs.org/dist/v${node_version}/${node_archive}.tar.xz" \
      --output "/tmp/${node_archive}.tar.xz"
    tar -xJf "/tmp/${node_archive}.tar.xz" --directory /opt
    export PATH="/opt/${node_archive}/bin:${PATH}"
    npm install --global "$(node -p "require(\"./package.json\").packageManager")"

    rustup_url=https://sh.rustup.rs
    curl --fail --silent --show-error --location "$rustup_url" | sh -s -- -y --profile minimal
    export PATH="/root/.cargo/bin:${PATH}"

    pnpm install --frozen-lockfile
    export CARGO_TARGET_DIR=/tmp/lumo-headless-target
    export VITE_LUMO_API=http://127.0.0.1:4545
    cargo build --locked --no-default-features --manifest-path apps/desktop/src-tauri/Cargo.toml --bin lumo
    LUMO_HEADLESS_BINARY="$CARGO_TARGET_DIR/debug/lumo" \
      node scripts/verify-headless-host.mjs \
      --output work/headless-host-linux-docker.json
    LUMO_HEADLESS_BINARY="$CARGO_TARGET_DIR/debug/lumo" \
      node --experimental-strip-types scripts/verify-headless-host-relay.mjs \
      --output work/headless-host-linux-relay-docker.json
  '
