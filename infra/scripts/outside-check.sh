#!/usr/bin/env bash
# What an installation shows to the internet. Runs on any computer with bash and curl that is outside your internal
# networks, for example a laptop on a phone's hotspot; it needs nothing else from the bundle. Changes nothing.
#
#   outside-check.sh <public ip> <console> <api> <agent> <mediator> <genesis> <vdr> [--console-open] [--ledger-ports-open]
#
# `init.sh verify` prints the command with your names. --console-open: INTERNAL_NETWORKS is empty on purpose.
# --ledger-ports-open: phones read the ledger on its own ports (LEDGER_READS=ports). CA=file: your own CA's
# certificate, when a public one did not sign yours.
set -euo pipefail

[ $# -ge 7 ] || { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
IP="$1" CONSOLE="$2" API="$3" AGENT="$4" MEDIATOR="$5" GENESIS="$6" VDR="$7"
shift 7
console_open="" ledger_open=""
for option in "$@"; do
  case "$option" in
    --console-open) console_open=1 ;;
    --ledger-ports-open) ledger_open=1 ;;
    *) echo "unknown option $option" >&2; exit 2 ;;
  esac
done
fails=0
ca=()
[ -z "${CA:-}" ] || ca=(--cacert "$CA")

result() { # 1 or 0, text
  if [ "$1" = 1 ]; then echo "  ok    $2"; else echo "  FAIL  $2"; fails=$((fails + 1)); fi
}
page() { # want url what
  local got
  got="$(curl -s -o /dev/null -m 15 "${ca[@]+"${ca[@]}"}" -w '%{http_code}' "$2" || true)"
  if [ "$got" = "$1" ]; then result 1 "$3: $got  $2"; else result 0 "$3: $got (want $1)  $2"; fi
}
answers() { # port: does anything accept a connection there? What it says does not matter.
  local connected
  connected="$(curl -s -o /dev/null --noproxy "$IP" --connect-timeout 4 -m 5 -w '%{time_connect}' "http://$IP:$1/" || true)"
  [[ "$connected" =~ [1-9] ]]
}

echo "For phones, open:"
page 200 "https://$API/v1/ledger" "ledger settings"
page 401 "https://$API/v1/wallet/mediator-invitation" "wallet part of the API"
page 200 "https://$AGENT/readyz" "agent"
page 202 "https://$MEDIATOR/health" "mediator"
page 200 "https://$GENESIS/current/pool_transactions_genesis" "ledger file"
page 200 "https://$VDR/genesis" "ledger reads"

if [ -n "$console_open" ]; then
  echo "Open, because INTERNAL_NETWORKS is empty:"
  page 200 "https://$CONSOLE/api/health" "console"
else
  echo "Internal, closed here:"
  page 404 "https://$CONSOLE/" "console"
  page 404 "https://$API/v1/wallets" "the API for your backends"
fi
echo "Never open:"
page 404 "https://$API/admin/tenants" "operator API"
page 404 "https://$API/internal/alerts" "service API"
page 404 "https://$MEDIATOR/invite" "mediator invitations"

echo "Ports on $IP:"
for port in 9702 9704 9706 9708; do
  if answers "$port"; then
    if [ -n "$ledger_open" ]; then result 1 "$port open (ledger)"; else result 0 "$port open; the ledger's ports should be closed"; fi
  elif [ -n "$ledger_open" ]; then result 0 "$port closed; phones read the ledger there"
  else result 1 "$port closed (ledger)"; fi
done
# Databases, the services behind the edge, monitoring, the local image registry, the validators among themselves.
open=""
for port in 2019 3001 3002 3100 3300 3400 3410 3420 3430 3500 3600 5000 5432 6379 9090 9093 9100 9101 9115 9701 9703 9705 9707; do
  if answers "$port"; then open+=" $port"; fi
done
if [ -z "$open" ]; then result 1 "none of the internal services' ports answers"; else result 0 "nothing should answer on$open"; fi
if answers 22; then echo "  note  22 (SSH) answers here; better only from your management network"; fi

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "All as it should be."
