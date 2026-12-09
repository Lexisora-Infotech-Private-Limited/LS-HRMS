#!/bin/bash
# One-time setup on the Linux server: turns on Comms hub calls (audio, video, screen share).
#
#   cd /opt/lexisora-hrms && bash deploy/enable-calls.sh            # finds the server IP itself
#   cd /opt/lexisora-hrms && bash deploy/enable-calls.sh 10.0.0.5   # or give the IP colleagues use
#
# It adds the LiveKit settings to .env.prod (new random keys; kept if already there), opens the
# firewall ports when ufw is active, starts the "calls" services, and saves the certificate the office
# PCs must trust to deploy/certs/ (with install-hrms-cert.cmd next to it). Safe to run again.
set -e
cd "$(dirname "$0")/.."
ENV=.env.prod
[ -f "$ENV" ] || { echo "No $ENV in $(pwd). Run this from the HRMS folder on the server." >&2; exit 1; }
COMPOSE=(docker compose -f docker-compose.prod.yml --env-file "$ENV")
SUDO=; [ "$(id -u)" = 0 ] || SUDO=sudo

# 1. The address colleagues open.
IP="$1"
[ -n "$IP" ] || IP="$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')"
[ -n "$IP" ] || IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -n "$IP" ] || { echo "Could not find the server IP. Run: bash deploy/enable-calls.sh <SERVER_IP>" >&2; exit 1; }
echo "Server address: $IP  (colleagues will open https://$IP)"

# 2. Port 443 must be free, unless it is our own caddy from an earlier run.
if ! "${COMPOSE[@]}" ps --services --status running 2>/dev/null | grep -qx caddy; then
  if ss -ltn 2>/dev/null | awk 'NR>1{print $4}' | grep -qE '[:.]443$'; then
    echo "Port 443 is already used by another program on this server (nginx/apache?). Nothing was changed." >&2
    exit 1
  fi
fi

# 3. Settings in .env.prod.
get_env() { grep -E "^$1=" "$ENV" | tail -n 1 | cut -d= -f2-; }
set_env() {
  if grep -qE "^$1=" "$ENV"; then
    local tmp; tmp="$(mktemp)"
    awk -v k="$1" -v v="$2" 'index($0, k"=")==1{print k"="v; next} {print}' "$ENV" > "$tmp"
    cat "$tmp" > "$ENV"; rm -f "$tmp"
  else
    [ -z "$(tail -c1 "$ENV")" ] || echo >> "$ENV"
    printf '%s=%s\n' "$1" "$2" >> "$ENV"
  fi
}
KEY="$(get_env LIVEKIT_API_KEY)"; SECRET="$(get_env LIVEKIT_API_SECRET)"
if [ -z "$KEY" ] || [ -z "$SECRET" ]; then
  KEY="API$(openssl rand -hex 6)"; SECRET="$(openssl rand -hex 32)"
  echo "New LiveKit keys created (stored only in $ENV)."
fi
PROFILES="$(get_env COMPOSE_PROFILES)"
case ",$PROFILES," in *,calls,*) ;; ,,) PROFILES=calls ;; *) PROFILES="$PROFILES,calls" ;; esac
set_env COMPOSE_PROFILES "$PROFILES"
set_env LIVEKIT_NODE_IP "$IP"
set_env LIVEKIT_URL "wss://$IP/livekit"
set_env LIVEKIT_SERVER_URL "http://livekit:7880"
set_env LIVEKIT_API_KEY "$KEY"
set_env LIVEKIT_API_SECRET "$SECRET"
set_env LIVEKIT_KEYS "$KEY: $SECRET"

# 4. Firewall (only when ufw is in use; cloud servers also need these in the provider's security group).
if command -v ufw > /dev/null && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
  $SUDO ufw allow 443/tcp > /dev/null && $SUDO ufw allow 7881/tcp > /dev/null && $SUDO ufw allow 7882/udp > /dev/null
  echo "Firewall: opened 443/tcp, 7881/tcp, 7882/udp."
else
  echo "Firewall: ufw not active, nothing to open here. (Cloud server? Open 443/tcp, 7881/tcp, 7882/udp in its security group.)"
fi

# 5. Start everything with the new settings.
"${COMPOSE[@]}" up -d --build

# 6. The certificate the office PCs trust (caddy creates it on first start).
mkdir -p deploy/certs
for i in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > deploy/certs/hrms-root.crt 2>/dev/null \
     && [ -s deploy/certs/hrms-root.crt ]; then
    break
  fi
  sleep 2
done
[ -s deploy/certs/hrms-root.crt ] || { echo "Calls started, but the certificate was not ready yet. Run this script again in a minute." >&2; exit 1; }
cp deploy/install-hrms-cert.cmd deploy/certs/

echo
echo "Done. Calls are on."
echo "  1. Copy the folder $(pwd)/deploy/certs to your PC (WinSCP, or: scp -r <user>@$IP:$(pwd)/deploy/certs .)"
echo "  2. Every office PC: double-click install-hrms-cert.cmd once, reopen the browser."
echo "  3. Open https://$IP"
