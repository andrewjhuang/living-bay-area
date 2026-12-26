#!/bin/sh
# Put Living Bay Area on a fresh Oracle Cloud Ubuntu 24.04 server, with HTTPS from Caddy and a DuckDNS name.
#   sh cities/bay-area/deploy-oracle.sh SERVER_IP NAME.duckdns.org [first]
# "first" also runs the one-time server setup. Later updates: commit, then run it again without "first".
# Before the first run: the subnet's security list allows TCP 80 and 443 from 0.0.0.0/0, and the DuckDNS name points
# at SERVER_IP. The tiles go from this machine (release/, from the packed tiles named in tiles.env).
set -e
IP=$1; SITE=$2; FIRST=$3
[ -n "$IP" ] && [ -n "$SITE" ] || { sed -n '2,6p' "$0"; exit 1; }
cd "$(dirname "$0")/../.."
H=ubuntu@$IP; D=/opt/living-bay-area
. cities/bay-area/tiles.env
[ -s "release/$CITY_FILE" ] || { echo "release/$CITY_FILE is missing: pack the tiles first"; exit 1; }

if [ "$FIRST" = first ]; then
  ssh -o StrictHostKeyChecking=accept-new "$H" true
  scp -q deploy/setup.sh "$H:setup.sh"
  ssh -t "$H" 'sudo CITY=bay-area sh setup.sh'
  # Oracle's Ubuntu images ship iptables rules that reject everything but SSH, beside ufw: open the web ports in both.
  ssh "$H" 'sudo ufw allow 80,443/tcp >/dev/null
    for p in 443 80; do sudo iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 1 -p tcp --dport $p -j ACCEPT; done
    command -v netfilter-persistent >/dev/null && sudo netfilter-persistent save >/dev/null 2>&1 || true'
fi

# The Bay Area's Caddy holds ports 80 and 443 for every city on this server (deploy/compose.shared.yaml).
ssh "$H" 'docker network inspect living-web >/dev/null 2>&1 || docker network create living-web >/dev/null
  [ -d /opt/living-sites ] || { sudo mkdir -p /opt/living-sites && sudo chown "$(id -u):$(id -g)" /opt/living-sites; }'

# The server's settings. push.sh copies .env from here, so the local one is set aside and put back afterward.
[ ! -f .env ] || cp .env .env.local-backup
trap '[ -f .env.local-backup ] && mv .env.local-backup .env' EXIT
cat > .env <<EOF
CITY=bay-area
COMPOSE_PROJECT_NAME=living-bay-area
PUBLIC_URL=https://$SITE
SITE=$SITE
TRUST_PROXY=proxy
COMPOSE_FILE=compose.yaml:deploy/compose.shared.yaml
EOF
# API keys in the local .env go along (511.org's, for transit), never into git
[ ! -f .env.local-backup ] || grep -E '^API_[A-Z0-9_]+=' .env.local-backup >> .env || true
CITY=bay-area DIR=$D sh deploy/push.sh "$H" caddy

echo "checking https://$SITE"
curl -fsS "https://$SITE/api/health" && echo
curl -sN -H 'accept-encoding: gzip' "https://$SITE/api/stream" --max-time 5 | gunzip 2>/dev/null | head -c 80; echo
