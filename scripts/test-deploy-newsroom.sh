#!/usr/bin/env bash
# Exercise the real deploy wrapper (including its git update/re-exec) without
# Docker, a network connection, or a production database.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/source/scripts" "$tmp/host" "$tmp/bin"
cp "$script_dir/deploy-newsroom.sh" "$tmp/source/scripts/"
git -C "$tmp/source" init -q -b main
git -C "$tmp/source" add .
git -C "$tmp/source" -c user.name=Test -c user.email=test@example.invalid commit -qm initial
git clone -q --bare "$tmp/source" "$tmp/origin"
git clone -q "$tmp/origin" "$tmp/host/src"

export TEST_REVISION="$(git -C "$tmp/source" rev-parse HEAD)"
export DOCKER_LOG="$tmp/docker.log"
export PATH="$tmp/bin:$PATH"

cat > "$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$DOCKER_LOG"

case "$1 ${2:-} ${3:-} ${4:-}" in
  "compose config --services ")
    printf '%s\n' newsroom migrate media-worker publication-worker scheduled-worker maintenance-worker ;;
  "compose config --images ")
    printf '%s\n' byline-newsroom:local ;;
  "compose ps -q newsroom")
    echo running-newsroom ;;
  "inspect --format {{.Image}} running-newsroom")
    echo sha256:previous ;;
  "inspect --format {{.Config.Image}} running-newsroom")
    echo byline-newsroom:local ;;
  "run -d --rm -p")
    [[ "$5" == "127.0.0.1::5432" && "${*: -1}" == "postgres:17-alpine" ]]
    echo temporary-db ;;
  "exec temporary-db pg_isready -h") ;;
  "port temporary-db 5432/tcp ")
    if [[ "${FAIL_MODE:-}" == port ]]; then echo 0.0.0.0:49152; else echo 127.0.0.1:49152; fi ;;
  "build --network host -f")
    [[ "$BYLINE_IMAGE_BUILD_DATABASE_URL" == "postgres://byline:byline@127.0.0.1:49152/postgres" ]]
    [[ "$BYLINE_IMAGE_BUILD_PAYLOAD_SECRET" == "local-image-build-secret-0123456789abcdef" ]]
    [[ "$*" == *"--build-arg BYLINE_BUILD_SHA=$TEST_REVISION"* ]]
    [[ "$*" == *"-t byline-newsroom-host-build:$TEST_REVISION ."* ]]
    [[ "${FAIL_MODE:-}" != build ]] ;;
  "rm -f temporary-db ") ;;
  "pull ghcr.io/weeklywildcat/byline-newsroom:$TEST_REVISION  ")
    [[ "${FAIL_MODE:-}" != pull ]] ;;
  "image inspect --format {{ index .Config.Labels \"org.opencontainers.image.revision\" }}")
    if [[ "${FAIL_MODE:-}" == revision ]]; then echo wrong; else echo "$TEST_REVISION"; fi ;;
  "run --rm --entrypoint sh") ;;
  "tag "*) ;;
  "compose run --rm --no-deps") ;;
  "compose run --rm migrate")
    [[ "${FAIL_MODE:-}" != migration ]] ;;
  "compose up -d --no-deps") ;;
  "compose exec -T newsroom") ;;
  "compose exec -T publication-worker")
    if [[ "$5" == npm ]]; then echo '{"configured":true}'; fi ;;
  "image rm "*) ;;
  "compose ps newsroom media-worker") ;;
  *) echo "Unexpected docker invocation: $*" >&2; exit 1 ;;
esac
DOCKER
chmod +x "$tmp/bin/docker"

# Inherit neither production settings nor a re-exec flag from the caller.
unset FAIL_MODE BYLINE_DEPLOY_REEXEC BYLINE_DEPLOY_ROOT BYLINE_NEWSROOM_LOCAL_IMAGE BYLINE_NEWSROOM_IMAGE_REPOSITORY
export DATABASE_URL=postgres://production.example.invalid/database
export PAYLOAD_SECRET=production-secret
export BYLINE_IMAGE_BUILD_DATABASE_URL="$DATABASE_URL"
export BYLINE_IMAGE_BUILD_PAYLOAD_SECRET="$PAYLOAD_SECRET"

run_deploy() {
  : > "$DOCKER_LOG"
  status=0
  (cd "$tmp/host/src"; bash scripts/deploy-newsroom.sh "$@") > "$tmp/output" 2>&1 || status=$?
}

expect_status() {
  if [[ "$status" != "$1" ]]; then
    cat "$tmp/output" "$DOCKER_LOG" >&2
    echo "Expected deployment exit code $1, got $status" >&2
    exit 1
  fi
}

assert_log() {
  grep -Fq -- "$1" "$DOCKER_LOG" || { cat "$DOCKER_LOG" >&2; echo "Missing: $1" >&2; exit 1; }
}

reject_log() {
  if grep -Fq -- "$1" "$DOCKER_LOG"; then
    cat "$DOCKER_LOG" >&2
    echo "Unexpected: $1" >&2
    exit 1
  fi
}

run_deploy
expect_status 0
assert_log "pull ghcr.io/weeklywildcat/byline-newsroom:$TEST_REVISION"
assert_log "tag ghcr.io/weeklywildcat/byline-newsroom:$TEST_REVISION byline-newsroom:local"
reject_log "build --network"
echo "PASS: normal deploy still pulls the CI-promoted SHA"

FAIL_MODE=pull run_deploy
expect_status 1
reject_log "build --network"
reject_log "tag "
echo "PASS: unavailable CI image never silently falls back to a local build"

run_deploy --local
expect_status 0
assert_log "build --network host -f apps/newsroom/Dockerfile"
assert_log "rm -f temporary-db"
assert_log "tag byline-newsroom-host-build:$TEST_REVISION byline-newsroom:local"
assert_log "compose run --rm migrate"
assert_log "compose up -d --no-deps --force-recreate"
assert_log "compose exec -T newsroom"
reject_log "pull ghcr.io"
reject_log "push "
grep -q "WARNING: --local bypasses GitHub CI promotion" "$tmp/output"
echo "PASS: --local survives checkout re-execution, builds in isolation and uses normal cutover"

FAIL_MODE=build run_deploy --local
expect_status 1
assert_log "rm -f temporary-db"
reject_log "tag "
reject_log "compose run --rm migrate"
reject_log "compose up "
echo "PASS: failed local build cleans up and never changes the stable image"

FAIL_MODE=port run_deploy --local
expect_status 1
assert_log "rm -f temporary-db"
reject_log "build --network"
reject_log "tag "
echo "PASS: unexpected database binding aborts before compilation"

FAIL_MODE=revision run_deploy --local
expect_status 1
assert_log "rm -f temporary-db"
reject_log "tag "
reject_log "compose run --rm migrate"
echo "PASS: mismatched local image revision cannot be deployed"

FAIL_MODE=migration run_deploy --local
expect_status 1
assert_log "tag sha256:previous byline-newsroom:local"
reject_log "compose up "
echo "PASS: migration failure restores the previous tag without restarting services"

run_deploy --locall
expect_status 1
test ! -s "$DOCKER_LOG"
echo "PASS: mistyped flag fails rather than performing a normal deployment"

run_deploy --help
expect_status 0
test ! -s "$DOCKER_LOG"
grep -q -- '--local' "$tmp/output"
echo "PASS: help is side-effect free"
