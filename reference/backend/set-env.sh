#!/usr/bin/env bash
# Asks for settings of .env one by one and writes them there. What you type is not shown and lands in no history.
#   ./set-env.sh PLATFORM_API_KEY WEBHOOK_SECRET ACCESS_CODE
# Enter alone keeps what is there. Afterwards: docker compose up -d --force-recreate
set -euo pipefail
cd "$(dirname "$0")"
umask 077
[ -f .env ] || cp env.example .env
chmod 600 .env
for key in "$@"; do
  [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || { echo "not a setting: $key" >&2; exit 2; }
  read -rs -p "$key (hidden): " value; echo
  value="${value//[[:space:]]/}"
  [ -n "$value" ] || { echo "  kept"; continue; }
  # Compose would read a $, a quote or a # in the file as something else.
  [[ "$value" =~ ^[A-Za-z0-9_.:/+=@-]+$ ]] || { echo "  only letters, digits and _ . : / + = @ -; nothing changed" >&2; exit 1; }
  case "$key:$value" in
    PLATFORM_API_KEY:12id_sk_* | WEBHOOK_SECRET:whsec_*) ;;
    PLATFORM_API_KEY:*) echo "  an API key starts with 12id_sk_; nothing changed" >&2; exit 1 ;;
    WEBHOOK_SECRET:*) echo "  a webhook secret starts with whsec_; nothing changed" >&2; exit 1 ;;
  esac
  new="$(mktemp .env.XXXXXX)"
  { grep -v "^$key=" .env || true; printf '%s=%s\n' "$key" "$value"; } > "$new"
  mv "$new" .env
  echo "  set"
done
