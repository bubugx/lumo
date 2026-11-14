#!/usr/bin/env bash
set -euo pipefail
mkdir -p /opt/lumo/shared/backups
chmod 700 /opt/lumo/shared/backups
backup=/opt/lumo/shared/backups/lumo-$(date -u +%Y%m%dT%H%M%SZ).sqlite
# Python's SQLite online backup API includes committed WAL data without downtime.
python3 - "$backup" <<'PY'
import os, sqlite3, sys
source = sqlite3.connect('file:/opt/lumo/shared/data/lumo.sqlite?mode=ro', uri=True)
target = sqlite3.connect(sys.argv[1])
with target:
    source.backup(target)
assert target.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
target.close()
source.close()
os.chmod(sys.argv[1], 0o600)
print(sys.argv[1])
PY
