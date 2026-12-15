FROM node:24-bookworm-slim AS check

# Git is used only for disposable test repositories.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /app && chown node:node /app
WORKDIR /app
USER node

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY --chown=node:node tsconfig.json ./
COPY --chown=node:node assets/runfacet.svg ./assets/
COPY --chown=node:node scripts/ ./scripts/
COPY --chown=node:node src/ ./src/
COPY --chown=node:node test/ ./test/
COPY --chown=node:node examples/ ./examples/

# npm test rebuilds the app. Loopback is enough for the demo HTTP servers.
RUN --network=none npm run typecheck && npm test
