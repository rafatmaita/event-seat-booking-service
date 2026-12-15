# The web page. The address of the gateway is fixed by `next build` (SPEC section 8), so it is a build argument.
FROM node:24.24.0-alpine3.24 AS base
RUN npm install --global pnpm@12.29.0
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
ARG API_REWRITE_TARGET=http://gateway:8080
ENV API_REWRITE_TARGET=${API_REWRITE_TARGET}
# Every workspace manifest, so pnpm accepts the lockfile; only the web page and what it needs are installed.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/booking-core/package.json packages/booking-core/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/messaging/package.json packages/messaging/
RUN pnpm install --frozen-lockfile --filter '@booking/web...'
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN cd apps/web && ./node_modules/.bin/tsc -b ../../packages/contracts && ./node_modules/.bin/next build

FROM node:24.24.0-alpine3.24 AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
