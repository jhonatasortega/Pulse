#!/bin/bash
set -euo pipefail
# Deploy Pulse to a remote server
# Usage: ./deploy.sh user@host [remote_dir]

if [ -z "${1:-}" ]; then
  echo "Usage: ./deploy.sh user@host [remote_dir]"
  echo "Example: ./deploy.sh usuario@ip-do-pi /caminho/no/pi"
  exit 1
fi

TARGET="$1"
REMOTE_DIR="${2:-/opt/pulse}"

if command -v npm >/dev/null 2>&1; then
  echo "==> Building frontend locally for fast ARM deploy..."
  (cd frontend && (test -d node_modules || npm ci --no-audit --no-fund) && npm run build)
fi

echo "==> Deploying Pulse to ${TARGET}:${REMOTE_DIR}"

ssh "$TARGET" "mkdir -p '$REMOTE_DIR'"

rsync -avz --progress \
  --exclude 'node_modules' \
  --exclude '.vite' \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  --exclude 'data/' \
  --exclude '.git' \
  . "${TARGET}:${REMOTE_DIR}/"

echo "==> Building and starting containers..."
ssh "$TARGET" "cd '$REMOTE_DIR' && docker compose up -d --build --remove-orphans"

# First start only: Pulse prints the generated admin password once in its log
sleep 5
ssh "$TARGET" "docker logs pulse_backend 2>&1 | grep -A4 'Pulse: primeiro acesso' | tail -5" || true

echo ""
echo "Pulse deployed to $TARGET"
echo "  Access: http://$(echo "$TARGET" | cut -d@ -f2):3000"
