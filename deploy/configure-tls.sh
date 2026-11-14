#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/environment.sh"
if [[ ${1:-} != --installed ]]; then
  /opt/lumo/certbot/bin/certbot certonly --webroot -w /opt/lumo/shared/acme \
    --ip-address "${LUMO_TLS_IP:?Set LUMO_TLS_IP in the deployment environment}" --cert-name lumo-ip --required-profile shortlived \
    --preferred-challenges http --agree-tos --register-unsafely-without-email --non-interactive
fi
test -f /etc/letsencrypt/live/lumo-ip/fullchain.pem
python3 - <<'PY'
from pathlib import Path
p = Path('/etc/nginx/conf.d/lumo.conf')
s = p.read_text()
if 'ssl_certificate ' not in s:
    s = s.replace('    listen 80;', '''    listen 80;
    listen 443 ssl default_server;
    ssl_certificate /etc/letsencrypt/live/lumo-ip/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/lumo-ip/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    if ($scheme = http) { set $lumo_redirect 1; }
    if ($uri ~ "^/\\.well-known/acme-challenge/") { set $lumo_redirect 0; }
    if ($lumo_redirect = 1) { return 301 https://$host$request_uri; }''')
# IP clients typically omit SNI. Explicitly select the IP certificate for
# these connections, independent of alphabetic virtual-host include order.
s = s.replace('    listen 443 ssl;', '    listen 443 ssl default_server;')
p.write_text(s)
PY
nginx -t && systemctl reload nginx
install -m 644 /opt/lumo/current/deploy/lumo-certbot.service /etc/systemd/system/
install -m 644 /opt/lumo/current/deploy/lumo-certbot.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now lumo-certbot.timer

if [[ -f /etc/letsencrypt/live/lumo-domain/fullchain.pem ]]; then
  "$(dirname -- "${BASH_SOURCE[0]}")/configure-domain-tls.sh" --installed
fi
