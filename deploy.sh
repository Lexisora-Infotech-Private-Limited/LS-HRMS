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

COMPOSE=(docker compose -f docker-compose.prod.yml --env-file .env.prod)
"${COMPOSE[@]}" up -d --build
docker image prune -f

# Desktop tracker installers: the GitHub deploy job copies what CI built (plus latest.json) into
# .tracker-release/ (Windows), .tracker-release-linux/ (Linux) and .tracker-release-mac/ (macOS).
# Publish each into the API's storage, under tracker-releases/<platform>/ — what My profile -> Devices
# serves — unless the same or a newer version is already published there.
#   $1 platform (win | linux)   $2 local dir (.tracker-release[-linux])   $3 glob for the installer file
publish_tracker_release() {
  local platform=$1 dir=$2 glob=$3 exe name new cur remote
  [ -f "$dir/latest.json" ] || return 0
  exe="$(ls $dir/$glob 2>/dev/null | head -n 1)"
  name="$(basename "${exe:-none}")"
  new="$(sed -nE 's/.*"version": *"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' "$dir/latest.json" | head -n 1)"
  if [ ! -f "$exe" ] || [ -z "$new" ]; then
    echo "Tracker ($platform): no installer in $dir" >&2
    rm -rf "$dir"
    return 1
  fi
  remote="tracker-releases/$platform"
  cur="$("${COMPOSE[@]}" exec -T api sh -c "cat \"\${STORAGE_DIR:-/data/storage}/$remote/latest.json\" 2>/dev/null" \
    | sed -nE 's/.*"version": *"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' | head -n 1)"
  if [ -n "$cur" ] && [ "$(printf '%s\n%s\n' "$cur" "$new" | sort -V | tail -n 1)" = "$cur" ]; then
    echo "Tracker ($platform): v$cur is already published (this build is v$new), kept."
    rm -rf "$dir"
    return 0
  fi
  # Written through the container (not docker cp) so the files belong to the API's user.
  "${COMPOSE[@]}" exec -T -e REMOTE="$remote" api sh -c 'd="${STORAGE_DIR:-/data/storage}/$REMOTE"; mkdir -p "$d" && cat > "$d/.deploy.part"' \
    < "$exe" || return 1
  "${COMPOSE[@]}" exec -T -e REMOTE="$remote" -e NAME="$name" api sh -c 'd="${STORAGE_DIR:-/data/storage}/$REMOTE"
    mv "$d/.deploy.part" "$d/$NAME" && cat > "$d/latest.json.tmp" && mv "$d/latest.json.tmp" "$d/latest.json" \
      && find "$d" -maxdepth 1 -type f ! -name "$NAME" ! -name latest.json -delete' \
    < "$dir/latest.json" || return 1
  rm -rf "$dir"
  echo "Tracker ($platform): published v$new (My profile -> Devices)."
}

API_PORT="$(grep -E '^API_PORT=' .env.prod | cut -d= -f2)"
API_PORT="${API_PORT:-4000}"

healthy=
for i in $(seq 1 15); do
  if curl -fsS "http://localhost:${API_PORT}/api/v1/health" > /dev/null; then
    healthy=1
    break
  fi
  sleep 2
done
if [ -z "$healthy" ]; then
  echo "API health check failed after deploy" >&2
  exit 1
fi
echo "API healthy"

publish_tracker_release win .tracker-release 'Lexisora-Tracker-Setup-*-x64.exe' \
  || echo "WARNING: the Windows tracker installer was not published; the deploy itself is fine." >&2
publish_tracker_release linux .tracker-release-linux 'Lexisora-Tracker-*-x86_64.AppImage' \
  || echo "WARNING: the Linux tracker installer was not published; the deploy itself is fine." >&2
publish_tracker_release mac .tracker-release-mac 'Lexisora-Tracker-*-arm64.dmg' \
  || echo "WARNING: the macOS tracker installer was not published; the deploy itself is fine." >&2
exit 0
