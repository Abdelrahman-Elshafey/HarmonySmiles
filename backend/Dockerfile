# syntax=docker/dockerfile:1
# Production image of the API (Stage 0b). The build context is backend/:
#   docker build -t harmonysmiles-api backend
# compose.prod.yml (repo root) does this for you. The same image runs the API, the `migrate` job
# (node dist/db/migrate.js) and the admin seed (node dist/db/seed.js).
#
# Multi-stage build: stage 1 has the full toolchain (TypeScript, dev dependencies) and produces
# dist/; stage 2 starts again from a clean base and gets only dist/ plus the production
# dependencies. The final image has no compiler, no TypeScript sources and no tests.

# Node 24 (backend/.nvmrc) on Debian slim. Not alpine: bcrypt ships prebuilt binaries for glibc,
# and on alpine's musl it could need a compile step.
FROM node:24-bookworm-slim AS base
WORKDIR /app

# ── Stage 1: build ──────────────────────────────────────────────────────────────
FROM base AS build
# The manifests first: Docker caches each step, so as long as they don't change, the slow
# `npm ci` is reused from cache even when the source code changes.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src src
RUN npm run build

# ── Stage 2: runtime ────────────────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# --omit=dev: production dependencies only (no TypeScript, Vitest, ESLint, tsx, ...).
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist dist

# SECURITY: run as the unprivileged "node" user the base image provides, not root. If the API were
# ever compromised, the attacker would not be root inside the container.
USER node
EXPOSE 3000

# Docker (and compose's depends_on) ask this whether the container is "healthy". Liveness only
# (/health): a database hiccup must not mark the API unhealthy and restart it. The slim image has
# no curl, so Node's built-in fetch.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# --enable-source-maps: stack traces point at the TypeScript lines (dist/*.js.map).
CMD ["node", "--enable-source-maps", "dist/server.js"]
