#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/environment.sh"
: "${LUMO_DEPLOY_ADMIN:?Set LUMO_DEPLOY_ADMIN in the deployment environment}"
release=${1:?Usage: activate.sh RELEASE}
[[ "$release" =~ ^[a-zA-Z0-9._-]+$ ]] || exit 2
release_dir=/opt/lumo/releases/$release
test -f "$release_dir/deploy/compose.yaml"
chmod 755 /opt/lumo /opt/lumo/shared /opt/lumo/releases /opt/lumo/shared/downloads /opt/lumo/shared/acme
export LUMO_RELEASE=$release
export NODE_IMAGE=${NODE_IMAGE:-docker.m.daocloud.io/library/node:22-bookworm-slim}
compose=(docker compose --project-name lumo --file "$release_dir/deploy/compose.yaml")
"${compose[@]}" build api
previous=$(readlink -f /opt/lumo/current || true)
if [[ -n "$previous" && -f /opt/lumo/shared/data/lumo.sqlite ]]; then
  "$previous/deploy/backup.sh"
fi
"${compose[@]}" up --detach --wait --wait-timeout 90
# Credentials are needed for the first API bootstrap only.
sed -i '/^LUMO_ADMIN_PASSWORD=/d' /opt/lumo/shared/runtime.env
"${compose[@]}" exec -T api node --experimental-strip-types apps/server/scripts/publish-official.mjs \
  --config apps/server/scripts/official-package.json --admin "$LUMO_DEPLOY_ADMIN"
ln -sfn "$release_dir" /opt/lumo/current.next
mv -Tf /opt/lumo/current.next /opt/lumo/current
install -m 644 "$release_dir/deploy/lumo-backup.service" /etc/systemd/system/
install -m 644 "$release_dir/deploy/lumo-backup.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now lumo-backup.timer
bash "$release_dir/deploy/install-nginx.sh" "$release_dir/deploy/nginx.conf"
# Preserve certificate configuration across subsequent deployments.
if [[ -f /etc/letsencrypt/live/lumo-ip/fullchain.pem ]]; then
  "$release_dir/deploy/configure-tls.sh" --installed
else
  if [[ -f /etc/letsencrypt/live/lumo-domain/fullchain.pem ]]; then
    "$release_dir/deploy/configure-domain-tls.sh" --installed
  else
    nginx -t && systemctl reload nginx
  fi
fi
curl --fail --silent http://127.0.0.1:4545/health
for path in / /admin/ /mobile/; do
  curl --fail --silent --output /dev/null --header "Host: ${LUMO_TLS_IP:-localhost}" "http://127.0.0.1$path"
done
echo
echo "Activated $release; previous=${previous:-none}"
