#!/bin/bash
# Local development only: starts Postgres, Redis and Mailpit in Docker, then the API and web app.
set -e
cd "$(dirname "$0")"

if ! docker info > /dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop and try again." >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies..."
  pnpm install
fi

echo "Starting Docker services..."
docker compose up -d --wait

echo "Starting API (http://localhost:4000/api/v1) and web (http://localhost:5173)..."
pnpm dev
