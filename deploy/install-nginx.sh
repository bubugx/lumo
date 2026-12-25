#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/environment.sh"
template=${1:?Usage: install-nginx.sh TEMPLATE [DESTINATION]}
destination=${2:-/etc/nginx/conf.d/lumo.conf}
# Windows can expose a python3 Store alias that exists but cannot run Python.
has_python3() {
  "$@" -c 'import sys; sys.exit(sys.version_info[0] != 3)' >/dev/null 2>&1
}
if has_python3 python3; then
  python_cmd=(python3)
elif has_python3 python; then
  python_cmd=(python)
elif has_python3 py -3; then
  python_cmd=(py -3)
else
  echo "Python 3 is required to render the nginx configuration" >&2
  exit 1
fi
"${python_cmd[@]}" - "$template" "$destination" <<'PY'
import os, re, sys, tempfile
from pathlib import Path
from urllib.parse import urlsplit
name = os.environ.get('LUMO_TLS_IP') or urlsplit(os.environ.get('LUMO_PUBLIC_ORIGIN', '')).hostname
if not name or not re.fullmatch(r'[A-Za-z0-9.-]+', name):
    raise SystemExit('Set LUMO_TLS_IP or LUMO_PUBLIC_ORIGIN in the deployment environment')
target = Path(sys.argv[2])
# Binary I/O avoids newline conversion by both the reader and the Windows writer.
body = Path(sys.argv[1]).read_bytes().replace(b'__LUMO_SERVER_NAME__', name.encode('ascii'))
fd, staged = tempfile.mkstemp(dir=target.parent, prefix='.lumo-nginx-')
try:
    with os.fdopen(fd, 'wb') as stream:
        stream.write(body)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(staged, 0o644)
    os.replace(staged, target)
finally:
    if os.path.exists(staged): os.unlink(staged)
PY
