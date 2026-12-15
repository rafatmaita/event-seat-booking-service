# One image for the API, the workers and the migrations; the command decides which one runs.
FROM node:24.24.0-alpine3.24 AS base
RUN npm install --global pnpm@12.29.0
WORKDIR /app

# Every workspace manifest, so the install layer is cached until a dependency changes.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/booking-core/package.json packages/booking-core/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/messaging/package.json packages/messaging/

FROM manifests AS production-modules
# The web page has its own image (web.Dockerfile); its manifest is here only so the lockfile matches.
RUN pnpm install --frozen-lockfile --prod --filter '!@booking/web'

FROM manifests AS build
RUN pnpm install --frozen-lockfile --filter '!@booking/web'
COPY tsconfig.json tsconfig.base.json ./
COPY apps apps
COPY packages packages
RUN pnpm run build \
 && find apps packages -maxdepth 2 -name dist -type d -print0 | xargs -0 tar -cf /dist.tar

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=production-modules /app /app
COPY --from=build /dist.tar /tmp/dist.tar
RUN tar -xf /tmp/dist.tar -C /app && rm /tmp/dist.tar
# The migrate job runs the Prisma CLI against these files.
COPY packages/database/prisma.config.ts packages/database/
COPY packages/database/prisma packages/database/prisma
USER node
