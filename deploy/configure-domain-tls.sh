#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/environment.sh"
# Keep the existing IP certificate and add a dedicated SNI virtual host.
domain=${LUMO_TLS_DOMAIN:?Set LUMO_TLS_DOMAIN in the deployment environment}
[[ "$domain" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || exit 2
webroot=/opt/lumo/shared/acme
cert=/etc/letsencrypt/live/lumo-domain
config=/etc/nginx/conf.d/lumo-domain.conf
base=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/nginx.conf
mkdir -p "$webroot"
if [[ ${1:-} != --installed ]]; then
  /opt/lumo/certbot/bin/certbot certonly --webroot -w "$webroot" \
    -d "$domain" -d "www.$domain" --cert-name lumo-domain \
    --preferred-challenges http --agree-tos --register-unsafely-without-email --non-interactive
fi
test -f "$cert/fullchain.pem"
test -f "$cert/privkey.pem"
candidate=$(mktemp)
backup=$(mktemp)
trap 'rm -f "$candidate" "$backup"' EXIT
awk -v domain="$domain" '
 /^server \{/ { block=1 }
 block {
  if ($0 ~ /server_name /) { print "    server_name " domain " www." domain ";"; next }
  print
  if ($0 ~ /listen 80;/) {
   print "    listen 443 ssl;"
   print "    ssl_certificate /etc/letsencrypt/live/lumo-domain/fullchain.pem;"
   print "    ssl_certificate_key /etc/letsencrypt/live/lumo-domain/privkey.pem;"
   print "    ssl_protocols TLSv1.2 TLSv1.3;"
   print "    set $lumo_domain_redirect 0;"
   print "    if ($scheme = http) { set $lumo_domain_redirect 1; }"
   print "    if ($uri ~ \"^/\\.well-known/acme-challenge/\") { set $lumo_domain_redirect 0; }"
   print "    if ($lumo_domain_redirect = 1) { return 301 https://$host$request_uri; }"
  }
 }
' "$base" > "$candidate"
previous=false
if [[ -f "$config" ]]; then cp "$config" "$backup"; previous=true; fi
install -m 644 "$candidate" "$config"
if ! nginx -t; then
  if $previous; then cp "$backup" "$config"; else rm -f "$config"; fi
  exit 1
fi
systemctl reload nginx
install -m 644 /opt/lumo/current/deploy/lumo-certbot.service /etc/systemd/system/
install -m 644 /opt/lumo/current/deploy/lumo-certbot.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now lumo-certbot.timer
