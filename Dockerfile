FROM node:22-slim AS builder

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY apps/dashboard/package.json apps/dashboard/

RUN pnpm install --frozen-lockfile --config.dangerously-allow-all-builds=true

COPY packages/core packages/core
COPY packages/cli packages/cli

RUN pnpm run build:core && pnpm run build:cli

FROM node:22-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV SENTINEL_STATE_FILE=/app/data/sentinel-state.json

RUN mkdir -p /app/data && chown -R node:node /app/data

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/core/package.json ./packages/core/
COPY --from=builder --chown=node:node /app/packages/core/dist ./packages/core/dist
COPY --from=builder --chown=node:node /app/packages/core/node_modules ./packages/core/node_modules
COPY --from=builder --chown=node:node /app/packages/cli/package.json ./packages/cli/
COPY --from=builder --chown=node:node /app/packages/cli/dist ./packages/cli/dist
COPY --from=builder --chown=node:node /app/packages/cli/node_modules ./packages/cli/node_modules

USER node
VOLUME ["/app/data"]

ENTRYPOINT ["node", "packages/cli/dist/index.js"]
CMD ["watch", "--config", "/app/sentinel.config.json"]
