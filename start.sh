#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

API_PID=""
WEB_PID=""
cleanup() {
  trap - EXIT INT TERM
  [ -n "$WEB_PID" ] && kill "$WEB_PID" 2>/dev/null || true
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

[ -f "$ROOT/backend/.env" ] || cp "$ROOT/.env.example" "$ROOT/backend/.env"

# 1. Start PostgreSQL & Redis
if docker inspect decentrawill-postgres >/dev/null 2>&1 && docker inspect decentrawill-redis >/dev/null 2>&1; then
  docker start decentrawill-postgres decentrawill-redis >/dev/null
  docker inspect decentrawill-anvil >/dev/null 2>&1 && docker start decentrawill-anvil >/dev/null || true
else
  [ -f "$ROOT/.env" ] || cp "$ROOT/.env.example" "$ROOT/.env"
  docker compose up -d postgres redis
fi

echo "Waiting for PostgreSQL (5434) and Redis (6380)..."
for _ in $(seq 1 30); do
  if (echo >/dev/tcp/127.0.0.1/5434) 2>/dev/null && (echo >/dev/tcp/127.0.0.1/6380) 2>/dev/null; then
    break
  fi
  sleep 1
done

# 2. Backend dependencies, migrations, seed & build
cd "$ROOT/backend"
[ -d node_modules ] || npm install
npx prisma generate >/dev/null
npx prisma migrate deploy
npm run prisma:seed
npm run build

# 3. Frontend dependencies & production build
cd "$ROOT/frontend"
[ -d node_modules ] || npm install
npm run build

# 4. Launch backend (API + workers) and frontend preview server
cd "$ROOT/backend"
node --env-file=.env dist/src/main.js &
API_PID=$!

cd "$ROOT/frontend"
npm run preview -- --port 3000 &
WEB_PID=$!

echo "Waiting for API (:4000) and Frontend (:3000)..."
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4000/health/ready >/dev/null 2>&1 && curl -fsS http://127.0.0.1:3000/ >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo ""
echo "DecentraWill is running:"
echo "  Web App:  http://localhost:3000"
echo "  API:      http://localhost:4000/api/v1"
echo "  Swagger:  http://localhost:4000/api/docs"
echo "  Health:   http://localhost:4000/health/ready"
echo "  Demo login: testator@decentrawill.org / SecureP@ssw0rd!2026"
echo "Press Ctrl+C to stop."

wait -n "$API_PID" "$WEB_PID"
