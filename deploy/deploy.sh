#!/usr/bin/env bash
# Builds the web app and landing page, ships them and the API to the server, and restarts.
# Usage: deploy/deploy.sh   (env: SERVER, SITE_HOST, APP_HOST to override)
set -euo pipefail
cd "$(dirname "$0")/.."

SERVER=${SERVER:-hetzner}
SITE_HOST=${SITE_HOST:-ledjah.91-98-196-78.sslip.io}
APP_HOST=${APP_HOST:-app.ledjah.91-98-196-78.sslip.io}
APP_DIR=/opt/apps/ledjah

echo "→ building web and site"
# OTP_ENABLED on the server and VITE_OTP_ENABLED here must match. Both stay false until SMS is set up.
VITE_API_URL= VITE_OTP_ENABLED=${VITE_OTP_ENABLED:-false} pnpm --filter ./apps/web build
VITE_APP_URL="https://$APP_HOST/" pnpm --filter ./apps/site build

echo "→ uploading"
ssh "$SERVER" "mkdir -p $APP_DIR/api /var/www/ledjah-web /var/www/ledjah-site"
rsync -az --delete --exclude bin --exclude '.env*' apps/api/ "$SERVER:$APP_DIR/api/"
rsync -az deploy/docker-compose.yml "$SERVER:$APP_DIR/"
rsync -az --delete apps/web/dist/ "$SERVER:/var/www/ledjah-web/"
rsync -az --delete apps/site/dist/ "$SERVER:/var/www/ledjah-site/"
sed -e "s/__SITE_HOST__/$SITE_HOST/" -e "s/__APP_HOST__/$APP_HOST/" deploy/ledjah.caddy | ssh "$SERVER" "cat > /etc/caddy/ledjah.caddy.new"

echo "→ starting on the server"
ssh "$SERVER" APP_HOST="$APP_HOST" APP_DIR="$APP_DIR" bash -s <<'REMOTE'
set -euo pipefail
cd "$APP_DIR"
# Secrets are made once and stay on the server.
if [ ! -f .env ]; then
  umask 077
  cat > .env <<ENV
APP_ENV=prod
OTP_ENABLED=false
CORS_ORIGIN=https://$APP_HOST
POSTGRES_PASSWORD=$(openssl rand -hex 24)
OTP_PEPPER=$(openssl rand -hex 32)
PAYMENT_WEBHOOK_SECRET=$(openssl rand -hex 32)
ENV
fi
docker compose up -d --build --wait
chmod -R a+rX /var/www/ledjah-web /var/www/ledjah-site

# Caddy: back up, add the import once, validate, then reload. Roll back if invalid.
if ! cmp -s /etc/caddy/ledjah.caddy.new /etc/caddy/ledjah.caddy 2>/dev/null || ! grep -q 'import /etc/caddy/ledjah.caddy' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-ledjah-$(date -u +%Y%m%dT%H%M%SZ)"
  [ -f /etc/caddy/ledjah.caddy ] && cp /etc/caddy/ledjah.caddy /etc/caddy/ledjah.caddy.prev
  mv /etc/caddy/ledjah.caddy.new /etc/caddy/ledjah.caddy
  grep -q 'import /etc/caddy/ledjah.caddy' /etc/caddy/Caddyfile || printf '\nimport /etc/caddy/ledjah.caddy\n' >> /etc/caddy/Caddyfile
  if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
    systemctl reload caddy
  else
    echo "Caddy config invalid, rolling back" >&2
    if [ -f /etc/caddy/ledjah.caddy.prev ]; then mv /etc/caddy/ledjah.caddy.prev /etc/caddy/ledjah.caddy; else rm /etc/caddy/ledjah.caddy; sed -i '\#import /etc/caddy/ledjah.caddy#d' /etc/caddy/Caddyfile; fi
    exit 1
  fi
else
  rm -f /etc/caddy/ledjah.caddy.new
fi
docker compose ps
REMOTE

echo "✓ site: https://$SITE_HOST"
echo "✓ app:  https://$APP_HOST"
