#!/bin/bash
set -e
cd /opt/lexisora-hrms

# Edits made by hand on the server to tracked files would stop the pull ("Your local changes would be
# overwritten by merge"). Keep them in a git stash (recover with: git stash list / git stash show -p)
# and deploy exactly what is on main. Untracked files such as .env.prod are not touched.
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Local edits on the server, saved with git stash before deploying:"
  git status --short --untracked-files=no
  git -c user.name=deploy -c user.email=deploy@localhost stash push -m "server edits before deploy $(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
git pull --ff-only origin main

docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker image prune -f

API_PORT="$(grep -E '^API_PORT=' .env.prod | cut -d= -f2)"
API_PORT="${API_PORT:-4000}"

for i in $(seq 1 15); do
  if curl -fsS "http://localhost:${API_PORT}/api/v1/health" > /dev/null; then
    echo "API healthy"
    exit 0
  fi
  sleep 2
done

echo "API health check failed after deploy" >&2
exit 1
