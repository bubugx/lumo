#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/environment.sh"
helpers=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
release=${1:?Usage: rollback.sh PREVIOUS_RELEASE}
[[ "$release" =~ ^[A-Za-z0-9._-]+$ ]] || exit 2
directory=/opt/lumo/releases/$release
test -f "$directory/deploy/compose.yaml"
docker image inspect "lumo-api:$release" >/dev/null
/opt/lumo/current/deploy/backup.sh
export LUMO_RELEASE=$release
docker compose --project-name lumo --file "$directory/deploy/compose.yaml" up --detach --wait --wait-timeout 90
ln -sfn "$directory" /opt/lumo/current.next
mv -Tf /opt/lumo/current.next /opt/lumo/current
bash "$helpers/install-nginx.sh" "$directory/deploy/nginx.conf"
if [[ -f /etc/letsencrypt/live/lumo-ip/fullchain.pem ]]; then
  "$helpers/configure-tls.sh" --installed
else
  if [[ -f /etc/letsencrypt/live/lumo-domain/fullchain.pem ]]; then
    "$helpers/configure-domain-tls.sh" --installed
  else
    nginx -t && systemctl reload nginx
  fi
fi
curl --fail --silent http://127.0.0.1:4545/health
echo
echo "Rolled code back to $release; persistent database and downloads retained."
