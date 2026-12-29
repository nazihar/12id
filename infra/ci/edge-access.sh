#!/usr/bin/env bash
# Who reaches what through the edge (implement/58 B, B2): runs the bundle's Caddyfile with stand-in services and
# asks as a visitor from a Docker network, with INTERNAL_NETWORKS and EDGE_TRUSTED_PROXIES set in turn.
#
#   infra/ci/edge-access.sh [caddy image]      default: builds infra/build/caddy
#
# Needs Docker and ports 80, 443, 3001, 3002, 3100, 3400, 3500 and 3600 free. About half a minute.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="${1:-}"
[ -n "$IMAGE" ] || { IMAGE=12id-caddy:edge-access; docker build -q -t "$IMAGE" build/caddy > /dev/null; }
VISITOR_IMAGE=curlimages/curl:8.11.1@sha256:c1fe1679c34d9784c1b0d1e5f62ac0a79fca01fb6377cdd33e90473c6f9f9a69
RUN="12id-edge-access-$$"
LOG="$(mktemp)"
fails=0

cleanup() {
  docker stop -t 1 "$RUN-visitor" "$RUN-caddy" > /dev/null 2>&1 || true
  docker network rm "$RUN" > /dev/null 2>&1 || true
  [ -z "${upstreams:-}" ] || kill "$upstreams" 2> /dev/null || true
}
trap cleanup EXIT

# The services behind the edge: each answers with its port and the X-Forwarded-For it was given.
python3 - <<'PY' &
import http.server, threading
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        port = self.server.server_port
        body = f"{port} xff={self.headers.get('X-Forwarded-For')}".encode()
        self.send_response(202 if port in (3001, 3002) else 200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    do_POST = do_GET
    def log_message(self, *args): pass
for port in (3001, 3002, 3100, 3400, 3500, 3600):
    threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever).start()
PY
upstreams=$!

docker network create "$RUN" > /dev/null
docker run -d --rm --name "$RUN-visitor" --network "$RUN" --entrypoint sleep "$VISITOR_IMAGE" 600 > /dev/null
EDGE="$(docker network inspect "$RUN" -f '{{(index .IPAM.Config 0).Gateway}}')"
VISITOR="$(docker inspect "$RUN-visitor" -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')"

edge_with() { # INTERNAL_NETWORKS EDGE_TRUSTED_PROXIES (empty: the default of compose.edge.yml)
  docker stop -t 1 "$RUN-caddy" > /dev/null 2>&1 || true
  # --rm works in the background: the name is free a moment later.
  for _ in $(seq 50); do docker inspect "$RUN-caddy" > /dev/null 2>&1 || break; sleep 0.1; done
  # In the background instead of -d: its log is still there when the container is not.
  docker run --rm --name "$RUN-caddy" --network host -v "$PWD/compose/caddy:/etc/caddy:ro" --tmpfs /etc/caddy-sites \
    -e EDGE_TLS=internal -e ACME_EMAIL= -e PUBLIC_IP=203.0.113.9 -e "EDGE_RATE_LIMIT_EXEMPT=127.0.0.1/8" \
    -e EDGE_MEDIATOR_LIMIT=500 -e EDGE_AGENT_LIMIT=200 -e EDGE_API_LIMIT="${API_LIMIT:-600}" -e EDGE_LEDGER_LIMIT=200 \
    -e CONSOLE_HOST=console.test -e API_HOST=api.test -e AGENT_HOST=agent.test -e MEDIATOR_HOST=mediator.test \
    -e GENESIS_HOST=genesis.test -e VDR_HOST=vdr.test \
    -e "INTERNAL_NETWORKS=${1:-0.0.0.0/0 ::/0}" -e "EDGE_TRUSTED_PROXIES=${2:-192.0.2.1/32}" "$IMAGE" > "$LOG" 2>&1 &
  local n=0
  until docker exec "$RUN-visitor" curl -sk -o /dev/null -m 2 --resolve "api.test:443:$EDGE" https://api.test/v1/health; do
    n=$((n + 1)); [ "$n" -lt 40 ] || { tail -8 "$LOG"; echo "the edge does not start"; exit 1; }
    sleep 0.25
  done
}
ask() { # want host path [curl args]
  local want="$1" host="$2" path="$3" got; shift 3
  got="$(docker exec "$RUN-visitor" curl -sk -o /dev/null -m 5 -w '%{http_code}' --path-as-is --resolve "$host.test:443:$EDGE" "$@" "https://$host.test$path")"
  if [ "$got" = "$want" ]; then echo "  ok    $got $host$path $*"; else echo "  FAIL  $got (want $want) $host$path $*"; fails=$((fails + 1)); fi
}
xff() { # want-address [curl args]: the address the API is told the visitor has
  local want="$1" got; shift
  got="$(docker exec "$RUN-visitor" curl -sk -m 5 --resolve "api.test:443:$EDGE" "$@" https://api.test/v1/ledger)"
  if [ "$got" = "3500 xff=$want" ]; then echo "  ok    the API sees $want"; else echo "  FAIL  the API sees '$got' (want $want)"; fails=$((fails + 1)); fi
}
always() { # what no setting changes
  ask 200 api /v1/ledger; ask 200 api /v1/wallet/mediator-invitation; ask 200 api /v1/health
  ask 200 vdr /genesis; ask 405 vdr /submit -X POST; ask 200 agent /readyz; ask 202 mediator /health
  ask 404 api /internal/alerts; ask 404 api /admin/stats; ask 404 api /v1/ledger -H 'X-Console-Token: a'; ask 404 mediator /invite
}

echo "INTERNAL_NETWORKS unset: as before the setting existed"
edge_with '' ''
always
ask 200 api /v1/wallets; ask 200 console /; ask 200 console /assets/a.js
xff "$VISITOR" -H 'X-Forwarded-For: 198.51.100.7'

echo "a visitor outside INTERNAL_NETWORKS"
edge_with '10.0.0.0/8' ''
always
for path in /v1/wallets /v1/tenants /v1/wallet /v1/ledgers /v1/wallet/../wallets /v1/wallet/%2e%2e/wallets //v1/wallets /; do ask 404 api "$path"; done
for path in / /assets/a.js /api/health; do ask 404 console "$path"; done
ask 404 console / -H 'X-Forwarded-For: 10.0.0.5'

echo "a visitor inside INTERNAL_NETWORKS"
edge_with "10.0.0.0/8 $VISITOR/32" ''
always
ask 200 api /v1/wallets; ask 200 console /; ask 200 console /assets/a.js

echo "behind a load balancer, whose own address is inside INTERNAL_NETWORKS"
edge_with "10.0.0.0/8 $VISITOR/32" "$VISITOR/32"
always
ask 404 console /                                                   # it does not say for whom it asks
ask 404 console / -H 'X-Forwarded-For: 198.51.100.7'
ask 404 console / -H 'X-Forwarded-For: 10.0.0.5, 198.51.100.7'      # the visitor made up the first address
ask 200 console / -H 'X-Forwarded-For: 10.0.0.5'
ask 200 api /v1/wallets -H 'X-Forwarded-For: 10.0.0.5'
xff 198.51.100.7 -H 'X-Forwarded-For: 10.0.0.5, 198.51.100.7'

echo "behind a load balancer, each phone has its own limit"
API_LIMIT=3 edge_with '10.0.0.0/8' "$VISITOR/32"
for _ in 1 2 3; do ask 200 api /v1/ledger -H 'X-Forwarded-For: 198.51.100.7'; done
ask 429 api /v1/ledger -H 'X-Forwarded-For: 198.51.100.7'
ask 200 api /v1/ledger -H 'X-Forwarded-For: 198.51.100.8'

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all passed"
