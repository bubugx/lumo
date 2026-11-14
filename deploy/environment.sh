#!/usr/bin/env bash
# Trusted operator configuration; command-line environment values take priority.
lumo_load_environment() {
  local file=${LUMO_DEPLOY_CONFIG:-/opt/lumo/shared/deploy.env}
  local key assignment
  local overrides=()
  if [[ ! -f "$file" && -n ${LUMO_DEPLOY_CONFIG:-} ]]; then
    echo "Deployment configuration not found: $file" >&2
    return 1
  fi
  if [[ ! -f "$file" ]]; then file="$(dirname -- "${BASH_SOURCE[0]}")/.env.local"; fi
  if [[ ! -f "$file" ]]; then return 0; fi
  for key in LUMO_PUBLIC_ORIGIN LUMO_TLS_IP LUMO_TLS_DOMAIN LUMO_DEPLOY_ADMIN; do
    if printenv "$key" >/dev/null; then overrides+=("$key=${!key}"); fi
  done
  set -a
  source "$file"
  set +a
  if (( ${#overrides[@]} )); then
    for assignment in "${overrides[@]}"; do export "$assignment"; done
  fi
}
lumo_load_environment
unset -f lumo_load_environment
