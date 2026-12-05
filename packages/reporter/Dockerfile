# Couchbase Traces isolated headless Chromium reporting worker.
# Build context is the repository root. Holds zero Couchbase SDK dependencies
# or cluster credentials; communicates solely with packages/api and packages/app.

ARG NODE_VERSION=22.23.4

FROM node:${NODE_VERSION}-bookworm-slim AS builder
WORKDIR /app

COPY package.json yarn.lock .yarnrc.yml tsconfig.base.json ./
COPY .yarn ./.yarn
COPY packages/common-utils/package.json packages/common-utils/package.json
COPY packages/otel-node/package.json packages/otel-node/package.json
COPY packages/reporter/package.json packages/reporter/package.json

RUN --mount=type=cache,target=/root/.yarn/berry/cache,id=yarn-cache,sharing=locked \
    corepack enable && yarn install --mode=skip-build

COPY packages/common-utils packages/common-utils
RUN yarn workspace @couchbase-traces/common-utils build

COPY packages/otel-node packages/otel-node
RUN yarn workspace @couchbase-traces/otel-node build

COPY packages/reporter packages/reporter
RUN yarn workspace @couchbase-traces/reporter build
RUN --mount=type=cache,target=/root/.yarn/berry/cache,id=yarn-cache,sharing=locked \
    rm -rf node_modules && yarn workspaces focus @couchbase-traces/reporter --production && \
    rm -rf node_modules/couchbase node_modules/@couchbase*

FROM node:${NODE_VERSION}-bookworm-slim AS prod
WORKDIR /app

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/common-utils/package.json ./packages/common-utils/package.json
COPY --from=builder /app/packages/common-utils/dist ./packages/common-utils/dist
COPY --from=builder /app/packages/otel-node/package.json ./packages/otel-node/package.json
COPY --from=builder /app/packages/otel-node/dist ./packages/otel-node/dist
COPY --from=builder /app/packages/reporter/package.json ./packages/reporter/package.json
COPY --from=builder /app/packages/reporter/dist ./packages/reporter/dist

# Install Chromium headless shell, required shared libraries, and open-source
# metric-compatible / Unicode font families for crisp PDF & PNG rendering.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      fonts-liberation \
      fonts-noto-core \
      fonts-noto-color-emoji && \
    ./node_modules/.bin/playwright-core install --with-deps chromium-headless-shell && \
    chmod -R a+rX /ms-playwright && \
    rm -rf /var/lib/apt/lists/*

LABEL org.opencontainers.image.vendor="Couchbase Traces" \
      org.opencontainers.image.title="Couchbase Traces Reporter" \
      org.opencontainers.image.description="Couchbase Traces isolated headless Chromium PDF and PNG reporting worker" \
      org.opencontainers.image.source="https://github.com/mminichino/couchbase-traces" \
      org.opencontainers.image.licenses="MIT"

ARG CODE_VERSION
ARG GIT_SHA
LABEL org.opencontainers.image.version="$CODE_VERSION" \
      org.opencontainers.image.revision="$GIT_SHA"
ENV CODE_VERSION=$CODE_VERSION \
    OTEL_RESOURCE_ATTRIBUTES="service.version=$CODE_VERSION" \
    OTEL_SERVICE_NAME=cbt-oss-reporter

USER node
EXPOSE 4340
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.CBT_REPORTER_PORT||4340)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "packages/reporter/dist/index.js"]
