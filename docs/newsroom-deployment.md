# Payload newsroom deployment

The newsroom uses PostgreSQL, persistent media and publication volumes, and a prebuilt production image published by GitHub Actions.

## Staff entrance

Weekly Wildcat staff use `https://byline.weeklywildcat.com/`. Route that hostname to the newsroom web service and set `BYLINE_NEWSROOM_URL=https://byline.weeklywildcat.com` in its environment. The root redirects to `/admin`, where Payload sends signed-out staff to the Byline login and signed-in staff to Byline Home.

If Google sign-in is enabled, register the HTTPS origin and its `/api/byline/auth/google/callback` URL with the Google OAuth client.

Verify the root redirects to the newsroom login and staff can reach Byline Home after every production change.

## Immutable production image

Every push to `main` builds the production newsroom once in GitHub Actions. The image build runs concurrently with unit tests, three isolated PostgreSQL integration shards, migration/snapshot parity, and public-site validation. The build job smoke-tests the actual runtime image (migrations, publication status, and HTTP startup), then uploads a run-specific candidate tag. Only after all validation jobs succeed does the final newsroom gate promote that exact image digest to the deployable commit tag in GitHub Container Registry:

```text
ghcr.io/weeklywildcat/byline-newsroom:<full-git-sha>
ghcr.io/weeklywildcat/byline-newsroom:main
```

Deployments always pull the full commit SHA. The `main` tag is only a convenient pointer for humans. Candidate tags are never used for production; a failed, cancelled or superseded validation cannot promote its candidate. Pull requests build and test locally on the runner, without registry writes.

The final newsroom check remains named **Newsroom (Payload + PostgreSQL)** for branch protection. Individual integration files still run serially within each shard, using the existing test databases and temporary media directories, while matrix runners operate independently. Newsroom TypeScript checking (including production route validators generated with `next typegen`) runs in a mandatory separate job alongside compilation. Only the CI image build passes `BYLINE_CI_TYPECHECK_SEPARATE=1`; normal builds retain Next's built-in TypeScript check. The staff sign-in browser checks, snapshot parity, and three isolated public-site browser shards use the version-matched Playwright container to avoid reinstalling OS dependencies on every run; update all three image tags when updating the locked Playwright version. Each browser shard independently builds the same static fixture.

The image is built from `apps/newsroom/Dockerfile`. The builder installs the monorepo dependencies and compiles the Next/Payload production server against CI's throwaway PostgreSQL service. The runtime stage installs only the newsroom production dependency tree, retains the Payload source and operational scripts, and copies in the finished build. Next.js standalone output is not used because the same image serves the Payload CLI and all workers.

Docker layer caching preserves dependency installs. Optional BuildKit exports have a 60-second budget; errors or timeouts do not prevent the validated image from being promoted. A timed-out cold cache may require a cold rebuild next time. The compiler cache remains separate. Turbopack's build cache is restored separately into a BuildKit cache mount keyed by dependency lockfile and Dockerfile, and is not included in the runtime image. Cache misses remain valid cold builds. Compiled output lives in:

```text
/app/apps/newsroom/.byline-prebuilt-next
```

`BYLINE_NEXT_DIST_DIR=.byline-prebuilt-next` makes the web process serve that build. The directory intentionally does not live under `.next`, because existing production installations may still mount the old persistent `.next` release volume. That legacy volume can remain mounted during migration without hiding the build baked into the image.

The build database URL and Payload secret used by CI are synthetic build-time values and are passed through BuildKit secret mounts, not Docker build arguments. Production database credentials and production secrets are not baked into the image or recorded in image metadata.

The image carries `org.opencontainers.image.revision=<full-git-sha>`. Both CI and the production deploy script verify the revision and the Next `BUILD_ID` before using the image.

### Building the image locally

A production image build needs a reachable PostgreSQL database because Payload participates in the Next build. With the development PostgreSQL service running on port 54329:

```sh
export BYLINE_IMAGE_BUILD_DATABASE_URL=postgres://byline:byline@127.0.0.1:54329/byline_newsroom
export BYLINE_IMAGE_BUILD_PAYLOAD_SECRET=local-image-build-secret-0123456789abcdef

docker build --network host \
  -f apps/newsroom/Dockerfile \
  --secret id=byline_build_database_url,env=BYLINE_IMAGE_BUILD_DATABASE_URL \
  --secret id=byline_build_payload_secret,env=BYLINE_IMAGE_BUILD_PAYLOAD_SECRET \
  --build-arg BYLINE_BUILD_SHA=local \
  -t byline-newsroom:local .

unset BYLINE_IMAGE_BUILD_DATABASE_URL BYLINE_IMAGE_BUILD_PAYLOAD_SECRET
```

This manual build is for local verification. For an urgent production update without the CI image, use the explicit host-build option below.

## Production process model

Use the same image for:

- the Next/Payload web process;
- media jobs;
- publication snapshot jobs;
- scheduled publishing jobs;
- maintenance jobs; and
- one-shot migrations.

The web and media worker must share the private Media and prepared publication-media volumes.

The `publication-worker` also owns public-site deploy-hook delivery. Set `BYLINE_DEPLOY_HOOK_URL` to the provider's private production deploy-hook URL. A successful current snapshot queues the coalescing public-site deployment job; transient HTTP/network failures retry in the publication queue. The URL must be HTTPS and must not be committed to the repository.

On startup the publication worker reconciles the current snapshot and deployment handoff. If the current snapshot artifact is missing it requeues snapshot preparation. If the exact current snapshot has no pending or successfully triggered deploy job, it requeues deployment.

For an event-night recovery, inspect status and, only when the current snapshot is ready, trigger the same validated deploy hook directly:

```sh
npm run publication:snapshot:status --workspace @byline/newsroom
npm run publication:deploy:now --workspace @byline/newsroom
```

`publication:deploy:now` never prints the hook URL. It refuses to deploy if the current revision lacks a verified snapshot artifact.

## One-time production registry setup

The production host must be able to pull `ghcr.io/weeklywildcat/byline-newsroom`.

The simplest setup for this public repository is to make the container package public after GitHub creates it for the first time. If the package remains private, authenticate Docker on the production host with a GitHub credential that has permission to read packages:

```sh
docker login ghcr.io
```

Do not put a registry token in the repository or in the Compose file.

The existing production Compose project may continue to reference:

```text
byline-newsroom:local
```

The deploy script pulls the immutable SHA image, verifies it, then retags it to that stable local name before Compose recreates services. This keeps existing service definitions, environment configuration, volumes, commands and worker wiring intact.

Override the defaults only when necessary:

```sh
BYLINE_NEWSROOM_IMAGE_REPOSITORY=ghcr.io/weeklywildcat/byline-newsroom
BYLINE_NEWSROOM_LOCAL_IMAGE=byline-newsroom:local
```

## Updating production

The canonical production update command remains:

```sh
npm run deploy:newsroom
```

Run it from a clean `main` checkout on the production host. The command:

1. verifies the checkout is clean and on `main`;
2. fast-forwards to `origin/main` and restarts itself from the updated commit;
3. validates the required production Compose services;
4. pulls `ghcr.io/weeklywildcat/byline-newsroom:<full-git-sha>`;
5. verifies the image's OCI revision label and baked Next `BUILD_ID`;
6. retags the verified image to the stable local image name used by Compose;
7. starts a one-shot `newsroom` container to prove the production Compose wiring can still see the baked build;
8. runs committed Payload migrations while the old newsroom continues serving;
9. recreates the web process and workers;
10. performs an HTTP health check against `/admin`; and
11. verifies the publication worker still has a configured public deploy hook and can report snapshot status.

The script prints elapsed seconds for the checkout update, preflight, image pull/verification, migrations, service recreation and health/publication checks. Use these timings to separate CI image availability from host deployment latency. If the image for a new commit is not yet available, wait for the final newsroom gate to succeed and retry.

The production host does **not** run `npm ci`, `docker build`, or `next build` during a normal deployment.

By default the script expects the production Compose project one directory above the repository checkout. For example, a checkout at `/opt/byline/src` uses the Compose project at `/opt/byline`. Other layouts can set:

```sh
BYLINE_DEPLOY_ROOT=/path/to/compose-project npm run deploy:newsroom
```

### On-demand host build

When a fix on `main` needs to be deployed before its CI image is available, run:

```sh
npm run deploy:newsroom -- --local
```

If upgrading from a checkout that predates this option, run `git pull --ff-only origin main` once before invoking it; the old wrapper does not forward command-line arguments when it restarts.

This is an explicit emergency override, not an automatic fallback. It still
requires a clean checkout on `main` and fast-forwards to `origin/main`. It
builds the same production Dockerfile for that exact commit using local
BuildKit caches and a temporary PostgreSQL 17 container on a random
loopback-only port. The temporary database is removed after the build,
including on build failure. The build uses synthetic secrets, never the
production database or its credentials. Next's type checking remains enabled.

The local image is staged under a revision-specific tag and is not pushed to
the registry. After building, the same revision/BUILD_ID and Compose checks,
migrations, service recreation, health checks and rollback handling apply.
The running newsroom stays online during compilation. No host npm install
is required; the host still needs access to Docker base images and npm
dependencies on cache misses.

**The local option bypasses CI promotion and does not run the full CI suite.**
Use it deliberately, check that the database backup is current before
schema changes, and avoid overlapping deployments. Image rollback does not
undo database migrations. Normal deployments remain unchanged; simply
omit `--local` to resume using the validated GitHub image.

### Failure and rollback behavior

The current newsroom is left running while the new image is pulled, checked and migrated.

- A pull, local build or candidate image-verification failure leaves the running newsroom and stable image tag unchanged.
- A Compose-compatibility failure restores the previous stable image tag before exiting.
- A migration failure restores the previous stable image tag; the current containers remain online.
- A service recreation or health-check failure restores the previous image tag and recreates the newsroom services from it.

The first deployment using this model can still roll back to the previous host-built image. The legacy `.next/active-release` pointer is not changed by the new deploy, so an old image restored during rollback continues to find the old release exactly as before.

### Manual / recovery procedure

Prefer the wrapper because it includes the revision, compatibility, rollback and health checks. If manual recovery is required:

```sh
cd /path/to/byline/repository
git pull --ff-only origin main
sha="$(git rev-parse HEAD)"
remote="ghcr.io/weeklywildcat/byline-newsroom:$sha"

docker pull "$remote"
docker image inspect "$remote"
docker tag "$remote" byline-newsroom:local

cd /path/to/compose-project
docker compose run --rm migrate
docker compose up -d --no-deps --force-recreate \
  newsroom \
  media-worker \
  publication-worker \
  scheduled-worker \
  maintenance-worker
```

Before a manual cutover, keep the previous local image ID so it can be retagged if recovery is needed.

## Legacy host-built releases

Older Byline deployments compiled versioned builds into a shared `.next` volume using `newsroom-build` and `scripts/newsroom-release.mjs`.

Those components can remain in the production Compose project during the transition. Normal deploys no longer require the `newsroom-build` service and no longer read or mutate the persistent `.next` release store because the image explicitly sets `BYLINE_NEXT_DIST_DIR=.byline-prebuilt-next`.

Once the prebuilt-image deployment has been proven in production and the rollback window has passed, the unused `newsroom-build` service and persistent `.next` release volume may be removed from the host configuration separately. Keeping that cleanup out of this migration makes the first cutover reversible.

Production must keep `BYLINE_DB_PUSH=0` and run committed Payload migrations. Do not expose PostgreSQL publicly. The newsroom may be published through a reverse proxy or Cloudflare Tunnel while its host port remains bound to loopback.
