# ─── Stage 1: Build React frontend (uses pre-built dist if synced, else builds) ─
# Runs on the machine doing the build (its output is plain static files). Building it under
# QEMU for arm64 crashed node with "Illegal instruction" in CI; the Pi (Docker with BuildKit)
# builds natively either way.
FROM --platform=$BUILDPLATFORM node:20-alpine AS frontend-builder
WORKDIR /frontend
ENV NODE_OPTIONS="--max-old-space-size=512"
COPY frontend/ ./
RUN if [ ! -f dist/index.html ]; then \
      echo "[Pulse] Building frontend with Vite..." && \
      npm ci --no-audit --no-fund && \
      npm run build; \
    else \
      echo "[Pulse] Using pre-built frontend/dist"; \
    fi

# ─── Stage 2: Lightweight static Docker CLI binary (no daemon bloat) ─────────
FROM docker:27-cli AS docker-cli

# ─── Stage 3: FastAPI runtime ────────────────────────────────────────────────
FROM python:3.12-slim

WORKDIR /app

# Install lightweight host utilities (nsenter, lsblk, blkid, mount)
RUN apt-get update && apt-get install -y --no-install-recommends \
    util-linux \
    procps \
    && rm -rf /var/lib/apt/lists/*

# Copy standalone docker CLI binary for container terminal exec,
# plus the compose plugin so `docker compose -p ...` works in Pulse's terminal
COPY --from=docker-cli /usr/local/bin/docker /usr/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose

# Install Python deps (psutil has pre-built wheels for arm64)
COPY core/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Copy backend source & built-in templates
COPY core/ /app/
COPY apps/templates/ /app/apps/templates/

# Version + release notes (shown in Configurações > Sobre)
COPY VERSION CHANGELOG.md /app/

# Copy compiled frontend SPA from Stage 1
COPY --from=frontend-builder /frontend/dist/ /app/frontend/dist/

# Copy entrypoint
COPY docker/entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

# Create data dirs
RUN mkdir -p /app/data/apps /app/data/configs

EXPOSE 3000

ENTRYPOINT ["/entrypoint.sh"]
