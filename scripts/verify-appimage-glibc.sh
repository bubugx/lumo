#!/usr/bin/env bash
set -euo pipefail

for file in "$@"; do
  if ! versions=$(LC_ALL=C readelf --version-info "$file" 2>/dev/null); then
    continue
  fi
  if ! awk -v artifact="$file" '
    /^Version .* section / { needs = /^Version needs section / }
    needs && /Name: GLIBC_/ {
      for (i = 1; i < NF; i++) {
        if ($i != "Name:" || $(i + 1) !~ /^GLIBC_/) continue
        name = $(i + 1)
        split(substr(name, 7), version, ".")
        if (name !~ /^GLIBC_[0-9]+\.[0-9]+(\.[0-9]+)?$/ ||
            version[1] + 0 > 2 || (version[1] + 0 == 2 && version[2] + 0 > 35)) {
          print artifact ": " name > "/dev/stderr"
          failed = 1
        }
      }
    }
    END { exit failed }
  ' <<< "$versions"; then
    echo "Incompatible glibc requirements in $file" >&2
    exit 1
  fi
done
