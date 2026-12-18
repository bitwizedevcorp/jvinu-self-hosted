# syntax=docker/dockerfile:1

# jvinu — self-hosted storage viewer. Multi-stage: deps → build → a small runtime
# holding only Next's standalone server. Node 22 for the built-in node:sqlite.
#
# Debian slim, not Alpine: DuckDB's and sharp's prebuilt native binaries are made for glibc
# first, and the musl ones are where the surprises are. Built for linux/amd64 and
# linux/arm64, each on its own architecture (.github/workflows/release.yml), never emulated.
ARG NODE_VERSION=22
ARG BASE=trixie-slim

FROM node:${NODE_VERSION}-${BASE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts: only two dependencies have one, both dev tools the build never runs
# (fsevents for macOS, unrs-resolver for the linter). Packages bring prebuilt binaries instead.
RUN npm ci --include=dev --ignore-scripts

FROM node:${NODE_VERSION}-${BASE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:${NODE_VERSION}-${BASE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    JVINU_DATA_DIR=/data
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Backups: docker compose exec -e JVINU_BACKUP_PASSPHRASE jvinu node scripts/backup.mjs /data/backup.jvbak
COPY --chown=node:node scripts/backup.mjs scripts/restore.mjs scripts/pg-connection.mjs scripts/start.mjs ./scripts/
# Post-quantum TLS: OpenSSL 3.5 and later offer the hybrid X25519MLKEM768 key exchange by
# default, so the connections to cloud storage can't be recorded now and decrypted later by a
# quantum computer. Node bundles its own OpenSSL (3.5 in current Node 22 releases); the build
# fails rather than ship one older than that.
RUN node -e 'const [major, minor] = process.versions.openssl.split(".").map(Number); \
      if (major < 3 || (major === 3 && minor < 5)) { \
        console.error(`Node ${process.version} bundles OpenSSL ${process.versions.openssl}: 3.5 or later is needed for post-quantum TLS (X25519MLKEM768).`); \
        process.exit(1); \
      }'
# The server and the backup scripts need only node. npm, npx, corepack and yarn come with the
# base image and are never run here, so they go — and with them their own dependencies'
# vulnerabilities. So do the musl builds of DuckDB and sharp, unused on this glibc image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
      node_modules/@duckdb/node-bindings-linux-*-musl node_modules/@img/*linuxmusl* \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
# On a jvinu Home the server listens on 3001 instead (scripts/start.mjs).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const home=process.env.JVINU_HOME_FILE&&require('fs').existsSync(process.env.JVINU_HOME_FILE);fetch('http://127.0.0.1:'+(home?3001:(process.env.PORT||3000))+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "scripts/start.mjs"]
