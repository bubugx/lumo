#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/environment.sh"
template=${1:?Usage: install-nginx.sh TEMPLATE [DESTINATION]}
destination=${2:-/etc/nginx/conf.d/lumo.conf}
python3 - "$template" "$destination" <<'PY'
import os, re, sys, tempfile
from pathlib import Path
from urllib.parse import urlsplit
name = os.environ.get('LUMO_TLS_IP') or urlsplit(os.environ.get('LUMO_PUBLIC_ORIGIN', '')).hostname
if not name or not re.fullmatch(r'[A-Za-z0-9.-]+', name):
    raise SystemExit('Set LUMO_TLS_IP or LUMO_PUBLIC_ORIGIN in the deployment environment')
target = Path(sys.argv[2])
body = Path(sys.argv[1]).read_text().replace('__LUMO_SERVER_NAME__', name)
fd, staged = tempfile.mkstemp(dir=target.parent, prefix='.lumo-nginx-')
try:
    with os.fdopen(fd, 'w') as stream:
        stream.write(body)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(staged, 0o644)
    os.replace(staged, target)
finally:
    if os.path.exists(staged): os.unlink(staged)
PY
