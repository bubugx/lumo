FROM node:22-bookworm-slim AS node

FROM ubuntu:22.04 AS verify
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends \
    binutils dbus-daemon dbus-x11 fonts-dejavu-core libatspi2.0-0 libegl1 libfuse2 \
    libgbm1 libgl1-mesa-dri libgles2 libgtk-3-0 libnss3 python3 x11-utils xauth xvfb \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home lumo-smoke

FROM verify AS build
COPY --from=node /usr/local/lib/node_modules/corepack /usr/local/lib/node_modules/corepack
ENV RUSTUP_HOME=/opt/rustup
ENV PATH=/opt/rust/bin:${PATH}
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl file git libayatana-appindicator3-dev \
    libgtk-3-dev librsvg2-dev libssl-dev libwebkit2gtk-4.1-dev patchelf pkg-config squashfs-tools \
    && rm -rf /var/lib/apt/lists/* \
    && corepack=/usr/local/lib/node_modules/corepack/dist/corepack.js \
    && node "$corepack" enable --install-directory /usr/local/bin pnpm \
    && curl --fail --silent --show-error --location https://sh.rustup.rs -o /tmp/rustup-init.sh \
    && CARGO_HOME=/opt/rust sh /tmp/rustup-init.sh -y --no-modify-path --profile minimal \
    && rm /tmp/rustup-init.sh
