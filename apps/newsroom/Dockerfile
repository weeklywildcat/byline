FROM node:24.22.1-bookworm-slim AS manifests

WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

# Keep dependency installation in its own cacheable layer. Normal source-only
# builds should not re-run npm ci; changing package-lock.json or any workspace
# manifest intentionally invalidates this layer.
COPY package.json package-lock.json ./
COPY apps/newsroom/package.json ./apps/newsroom/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/admin-runtime/package.json ./packages/admin-runtime/package.json
COPY packages/article-body/package.json ./packages/article-body/package.json
COPY packages/content/package.json ./packages/content/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/data/package.json ./packages/data/package.json
COPY packages/data-presentations/package.json ./packages/data-presentations/package.json
COPY packages/design/package.json ./packages/design/package.json
COPY packages/editor/package.json ./packages/editor/package.json
COPY packages/newsroom-screens/package.json ./packages/newsroom-screens/package.json
COPY packages/newsroom-ui/package.json ./packages/newsroom-ui/package.json
COPY packages/story-presentations/package.json ./packages/story-presentations/package.json
COPY packages/theme-contract/package.json ./packages/theme-contract/package.json
COPY packages/theme-weekly-wildcat/package.json ./packages/theme-weekly-wildcat/package.json
COPY packages/ui/package.json ./packages/ui/package.json
# Makes Payload's Lexical nodes constructible for collaborative editing (root postinstall).
COPY scripts/patch-payload-lexical.mjs ./scripts/patch-payload-lexical.mjs

FROM manifests AS build
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-audit --no-fund

COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY schemas ./schemas
COPY tests ./tests
COPY tsconfig.packages.json ./

# Production images carry the compiled Next/Payload server. The build directory
# deliberately lives outside .next because the existing production Compose
# project mounts a legacy .next release volume there. BYLINE_NEXT_DIST_DIR is
# already the supported Next config override, so the image can ignore that
# legacy volume while remaining compatible with the current host configuration.
ENV BYLINE_NEXT_DIST_DIR=.byline-prebuilt-next
# The release workflow validates TypeScript in a mandatory parallel job.
# Default/local builds still run Next's built-in type checker.
ARG BYLINE_CI_TYPECHECK_SEPARATE=0
RUN --mount=type=secret,id=byline_build_database_url,required=true \
    --mount=type=secret,id=byline_build_payload_secret,required=true \
    --mount=type=cache,target=/app/apps/newsroom/.byline-prebuilt-next/cache/turbopack \
    DATABASE_URL="$(cat /run/secrets/byline_build_database_url)" \
    PAYLOAD_SECRET="$(cat /run/secrets/byline_build_payload_secret)" \
    BYLINE_DB_PUSH=0 \
    BYLINE_CI_TYPECHECK_SEPARATE="$BYLINE_CI_TYPECHECK_SEPARATE" \
    npm run build --workspace @byline/newsroom \
    && rm -rf apps/newsroom/.byline-prebuilt-next/cache/fetch-cache

# The web server and Payload CLI workers require the newsroom's production
# dependencies and workspace source (not Next standalone output). Install the
# scoped dependency tree in a separate cacheable layer, without test/browser
# or public-site tooling, and keep the compiler cache only in the builder.
FROM manifests AS runtime
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace=@byline/newsroom --include-workspace-root=false --prefer-offline --no-audit --no-fund \
    && node scripts/patch-payload-lexical.mjs

ENV BYLINE_NEXT_DIST_DIR=.byline-prebuilt-next
COPY apps/newsroom/src ./apps/newsroom/src
COPY apps/newsroom/scripts ./apps/newsroom/scripts
COPY apps/newsroom/public ./apps/newsroom/public
COPY apps/newsroom/next.config.mjs apps/newsroom/tsconfig.json ./apps/newsroom/
COPY apps/web/public/fonts ./apps/web/public/fonts
COPY packages ./packages
COPY --from=build /app/apps/newsroom/.byline-prebuilt-next ./apps/newsroom/.byline-prebuilt-next

# Revision metadata must not invalidate compilation for an unchanged source tree.
ARG BYLINE_BUILD_SHA=unknown

LABEL org.opencontainers.image.source="https://github.com/weeklywildcat/byline" \
      org.opencontainers.image.revision="${BYLINE_BUILD_SHA}"

ENV NODE_ENV=production

EXPOSE 3010

CMD ["npm", "run", "start", "--workspace", "@byline/newsroom"]
