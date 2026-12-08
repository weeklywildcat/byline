#!/usr/bin/env bash
# CI-only smoke test of the exact image that will be promoted to production.
# The database is the isolated PostgreSQL service on the runner, not production.
set -euo pipefail

image="${1:?expected local image reference}"
revision="${2:?expected full revision}"
test "$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")" = "$revision"

docker run --rm --entrypoint sh "$image" -ec '
  test "$BYLINE_NEXT_DIST_DIR" = ".byline-prebuilt-next"
  test -s /app/apps/newsroom/.byline-prebuilt-next/BUILD_ID
  test ! -d /app/node_modules/vitest
  test ! -d /app/node_modules/astro
  test -z "$(find /app/apps/newsroom/.byline-prebuilt-next/cache/turbopack -type f -print -quit 2>/dev/null || true)"
'

PGPASSWORD=byline psql -h localhost -U byline -d postgres -v ON_ERROR_STOP=1 -c 'CREATE DATABASE byline_newsroom_image_smoke'
args=(--network host
  -e DATABASE_URL=postgres://byline:byline@127.0.0.1:5432/byline_newsroom_image_smoke
  -e PAYLOAD_SECRET=ci-image-smoke-secret-0123456789abcdef
  -e BYLINE_DB_PUSH=0
  -e BYLINE_NEWSROOM_URL=http://localhost:3010
  -e BYLINE_MEDIA_LOCAL_DIR=/tmp/byline-smoke-media
  -e BYLINE_PUBLICATION_MEDIA_DIR=/tmp/byline-smoke-publication
  -e BYLINE_REPORTING_LOCAL_DIR=/tmp/byline-smoke-reporting)

# Run real Payload CLI operations against the runtime-only dependency tree.
docker run --rm "${args[@]}" "$image" npm run migrate --workspace @byline/newsroom
docker run --rm "${args[@]}" "$image" npm run publication:snapshot:status --workspace @byline/newsroom

container="$(docker run -d "${args[@]}" "$image")"
cleanup() {
  docker logs "$container" || true
  docker rm -f "$container" >/dev/null || true
}
trap cleanup EXIT
for attempt in $(seq 1 30); do
  if docker exec "$container" node -e 'fetch("http://127.0.0.1:3010/admin", {redirect:"manual"}).then(r => {if (r.status < 200 || r.status >= 400) process.exit(1)}).catch(() => process.exit(1))'; then
    echo "Verified compiled newsroom, migration CLI and publication CLI."
    exit 0
  fi
  sleep 2
done
echo 'Production image did not become healthy' >&2
exit 1
