# Deployment — HarmonySmiles

Today: three Render resources: **Postgres** (free plan), the backend as a **Web Service**, and the frontend as a **Static Site**. Everything here was learned getting the first deploy to work. Check this list before treating a deploy problem as new.

## 1. The database problem (decided: Q6)

A **free Render Postgres expires 30 days after it is created**. After a 14-day grace period Render **deletes it with all its data**, and free databases have no backups ([Render docs](https://render.com/docs/free)). This is fine for testing, and impossible once real patients book.

| Option | Cost | For | Against |
|---|---|---|---|
| **A. Render paid Postgres** (Basic-256mb) | about $6/month + storage | No code change, same dashboard. Point-in-time recovery on paid plans (3 days on the Hobby workspace). | Monthly cost. 256 MB RAM. |
| **B. Neon free Postgres** | $0 | Doesn't expire. 1 GB per project. Only `DB_*` env vars change (and `DB_SSL=true`). | Scales to zero after 5 min idle (first query is a bit slower). Free tier, so no guarantees for production. |
| **C. The owner's existing VPS** (UrConnection's, Docker + Caddy + backups already set up) | $0 extra | Full control and the same skills as UrConnection. Backups already exist. | Shares one server with another project. More to run yourself. Needs a (sub)domain. |

> **Updated 2026-12-03:** the server is no longer "UrConnection's". Its ports 80/443 belong to the server's own **edge** (repo `aelshafey-server`), and every project runs as its own independent stack. HarmonySmiles therefore gets its own gateway, network and backups (see MASTER_PLAN Stage 0b and `docs/PROJECTS.md` in that repo); nothing is added to another project's Caddy or backup job.

**Decision (2026-12-02): C, the owner's VPS** (OVH VPS-1: 2 vCores, 4 GB RAM, 40 GB NVMe, daily backup, already runs UrConnection at about 150 MB RAM). Estimated load: ≈350 bytes per appointment, at most about 4,000 appointments a year = **≈1.5 MB/year**, under 50 MB after 10 years. Postgres + the API need about 150–200 MB RAM. Extra cost: **$0**. Domain: `harmonysmiles.aelshafey.com`. The VPS is probably not in Europe: fine for the portfolio phase, revisit for the real-clinic v2. **The Render free DB already expired (2026-12)**, so the Render demo is down until Stage 0b. Everything below documents the old Render setup until Stage 0b replaces it.

## 2. Render settings that must be right
- **Root Directory** set per service: `backend` (Web Service) and `frontend` (Static Site). There's no root `package.json`, so an empty Root Directory fails the build at once.
- **Web Service**: Build Command `npm ci --include=dev && npm run build` (`npm ci` installs exactly the lockfile, like CI; `--include=dev` because `NODE_ENV=production` makes npm skip the devDependencies the build needs, TypeScript included), Start Command `npm start`. `dist/` is not in git; the build creates it on every deploy. **Since Stage 3 the schema comes from migrations**: run `node dist/db/migrate.js` before `npm start` (e.g. Start Command `node dist/db/migrate.js && npm start`). It applies only what's new, and is safe to run on every deploy.
- **Static Site**: empty Build Command, Publish Directory `.` (`index.html` sits directly in `frontend/`). No env vars: `API_BASE_URL` is set in `page/config.js`.
- **Health Check Path**: `/health`.

## 3. Backend env vars (Render → Web Service → Environment)
`.env` never reaches Render, so add each var by hand: `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SSL=true` (required for managed Postgres; local dev doesn't need it, so it's easy to forget), `JWT_SECRET` (32+ characters), `NODE_ENV=production` (**required**: the server refuses to start without `NODE_ENV`; it also means JSON logs), `CORS_ORIGINS` (the frontend's address, e.g. `https://harmonysmiles.aelshafey.com`; **required in production**) and `TRUST_PROXY_HOPS=1` (one proxy in front of the API: Render's, or Caddy on the VPS; without it every visitor shares one rate limit). A missing or invalid var stops the server at startup, and the log lists each problem (`config/env.ts`).
**Don't set `PORT`**: Render injects its own, and `server.ts` reads it.

## 4. Failure modes already seen

| Symptom | Cause / fix |
|---|---|
| Deploy hangs ~15 min, then "Timed Out", while the logs say "Server is running" | The server wasn't bound to `0.0.0.0`. `server.ts` now passes it explicitly; keep it. |
| `Connection terminated due to connection timeout` from outside Render | The TLS handshake over a real network took longer than 2 s. `connectionTimeoutMillis` is 10000 in `db.ts`; don't lower it. |
| Login says "Invalid username or password" but the DB works | The seed hasn't been run against *this* DB (admin login ≠ DB credentials). |
| First request after a quiet period hangs 30–60 s | A free Web Service sleeps after ~15 min idle. This is a cold start, not a bug. |
| Every frontend request fails after renaming the service | `API_BASE_URL` in both frontend JS files still points to the old name. |

## 5. Seeding the production admin
Render doesn't run `seed.ts`. Run it from your machine, pointed at the production DB's **External** hostname (the Internal one only resolves inside Render), with one-off variables for this PowerShell session only, so `.env` stays untouched (Node's `process.loadEnvFile` never overrides a variable that is already set):
```powershell
cd backend
$env:DB_HOST="<external host>"; $env:DB_USER="..."; $env:DB_PASSWORD="..."; $env:DB_NAME="..."; $env:DB_PORT="5432"; $env:DB_SSL="true"
$env:ADMIN_USERNAME="..."; $env:ADMIN_PASSWORD="..."   # 12+ characters
npm run seed
```
`seed.ts` loads the app's config (`config/env.ts`), which requires a `JWT_SECRET` of 32+ characters even though the seed never uses it. A local `.env` supplies one; without a `.env`, also set `$env:JWT_SECRET` to any 32+ character value for this session.
Close the terminal afterwards so the secrets don't stay in that session.
