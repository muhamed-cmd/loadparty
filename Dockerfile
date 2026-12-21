# LoadParty — single image for app + embedded probe + CLI
FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm run build && pnpm prune --prod

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4310
ENV HOST=::
ENV DATA_DIR=/data
COPY --from=build /app/node_modules ./node_modules
COPY package.json pnpm-workspace.yaml ./
# Chromium + system dependencies for Playwright, plus curl & ca-certificates for healthchecks/HTTPS.
RUN --mount=type=secret,id=extra_ca_cert,required=false \
  apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && if [ -s /run/secrets/extra_ca_cert ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca_cert; fi \
  && pnpm exec playwright install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
COPY --from=build /app/deploy/private /opt/loadparty/private
COPY --from=build /app/deploy/gcp /opt/loadparty/gcp
RUN mkdir -p /data /var/lib/loadparty-soak /backups /ms-playwright \
  && chown -R node:node /data /var/lib/loadparty-soak /backups /app /opt/loadparty /ms-playwright
USER node
EXPOSE 4310
VOLUME ["/data"]
HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=5 \
  CMD curl -fsS http://127.0.0.1:4310/api/health || exit 1
CMD ["node", "dist/server.js"]
