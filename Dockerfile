FROM node:22-alpine AS build

WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY vite.config.mjs ./
COPY scripts/provider-catalog-browser.mjs ./scripts/provider-catalog-browser.mjs
COPY frontend ./frontend
COPY shared ./shared
RUN npm run build

FROM node:22-alpine AS updater
WORKDIR /app
RUN apk add --no-cache docker-cli docker-cli-compose \
    && mkdir -p /updates \
    && chown 1000:1000 /updates \
    && chmod 700 /updates
COPY package.json release-config.json ./
COPY src/releases.js src/update-control.js ./src/
COPY updater ./updater
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "const s=JSON.parse(require('fs').readFileSync('/updates/status.json'));process.exit(Date.now()-Date.parse(s.heartbeat_at)<45000?0:1)"
CMD ["node", "updater/worker.js"]

FROM node:22-alpine AS runtime

ARG APP_VERSION=0.0.2
ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/linjianyan0229/Cherry-blossoms" \
      org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$VCS_REF
ENV NODE_ENV=production
ENV SESSION_STORE_PATH=/app/data/sessions.json
WORKDIR /app

COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && mkdir -p /app/data /app/updates \
    && chown node:node /app/data /app/updates \
    && chmod 700 /app/data /app/updates

COPY --chown=node:node release-config.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node shared ./shared
COPY --chown=node:node THIRD_PARTY_NOTICES.md ./
COPY --from=build --chown=node:node /app/dist ./dist

USER node
VOLUME ["/app/data"]
EXPOSE 3003 3004 3005 3006

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3003/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
