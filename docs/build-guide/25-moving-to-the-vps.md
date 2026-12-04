# Part 25: Moving to the VPS (Stage 0b)

Render's free database expired, so the app moved to the owner's own server. That server already runs other, independent projects, and that one fact shapes almost every decision here: this project must not be able to break, slow down or see the others. This part goes through the pieces in the order a request meets them, then the database, the backups and the memory. The how-to for the server lives in [DEPLOYMENT.md](../DEPLOYMENT.md); this part is the *why*.

## 1. The image: build in one stage, run in another

`backend/Dockerfile` has two `FROM` lines. The first stage installs every dependency (TypeScript, Vitest, ESLint…) and runs `npm run build`. The second starts again from a clean Node image, installs only the production dependencies (`npm ci --omit=dev`) and copies in `dist/` from the first. The compiler, the sources and the tests never reach the image that runs.

**Why:** a smaller image, and less inside it that an attacker could use. Two more details:
- `COPY package.json package-lock.json` comes *before* `COPY src`. Docker caches each step and reuses it while its inputs don't change, so editing code doesn't re-run the slow `npm ci`.
- `USER node`: the API runs as an unprivileged user. If it were ever taken over, the attacker wouldn't be root inside the container.

The same image runs three things: the API, the `migrate` job and the admin seed. That's why the seed moved from `backend/seed.ts` into `src/db/seed.ts` (R13): only `src/` is compiled, so the old seed never existed in production, and with the database no longer reachable from outside, it couldn't be run from home either.

## 2. No published ports: the edge and the gateway

A container port is reachable from the internet only if it's **published** (`ports:` in compose). Docker writes its own firewall rules for published ports, which go *around* the server's firewall (ufw). So the rule on this server is: only the server's **edge** publishes ports (80 and 443). Every project's stack publishes none.

```
visitor ──https──▶ edge ──http──▶ harmonysmiles-gateway ─┬─ /api/*   ─▶ api
                                                         └─ the rest ─▶ frontend/
```

- The **edge** (another repo) does only what belongs with HTTPS: certificates, the redirect to `https://`, HSTS. It knows hostnames, nothing about paths.
- Our **gateway** (`docker/gateway/Caddyfile`) knows everything that is this project's: `/api/*` goes to the API, everything else is a file from `frontend/`, and the security headers. We can change any of it without touching the edge, and the edge's owner can't break it by accident.
- They meet on a Docker network, `edge-harmonysmiles`, that only the edge and our gateway join. Projects can't reach each other's containers. The gateway joins it under a unique alias, `harmonysmiles-gateway`, because the edge is on *every* project's network: two gateways both called `gateway` would be ambiguous to it.
- The network is created by hand and marked `external` in compose, so no stack owns it: `docker compose down` here can never delete it, and with it the edge's ability to start.

## 3. One origin, so no CORS (R18)

CORS exists because a browser normally refuses to let a page read a response from a *different* origin (scheme + host + port). On Render, the site and the API were two origins, so the API had to say "this site may read me" (`Access-Control-Allow-Origin`). Behind the gateway they are **one** origin: the pages call `/api/...`, a relative path. The browser never asks a CORS question.

So `CORS_ORIGINS` became optional. In production without it, the API sends **no** CORS headers at all, which is the strictest answer: every other site is refused by the browser. Locally, the pages come from a static server on another port, so there "no list" still means "any origin". Keeping a required setting that does nothing is worse than removing it: it's one more thing that must be right for the server to start, and it suggests a protection that isn't there.

`page/config.js` follows the same idea: `/api` everywhere, except on a plain `http://localhost` page, which calls the dev API on port 3000.

## 4. A Content Security Policy for the pages (S21)

`helmet` adds security headers, but only to the API's JSON answers. The HTML pages, the ones a browser actually runs, had none. That matters more after the move: the admin's token sits in `localStorage`, which **every page of the same origin** can read, and now the marketing pages and the admin pages share one origin. One injected script on any page could read the token.

A **CSP** is a header that tells the browser which sources it may load and run things from. Ours says, in short: scripts only from this site and the pinned Bootstrap CDN; fetches only to this site; frames only Google Maps; nobody may frame us. An injected `<script>` from anywhere else simply doesn't run.

How we know it doesn't break the site: every page was loaded in a real (headless) browser, reading its console over the DevTools protocol. First with a deliberately *wrong* policy, which must report a violation (otherwise silence would prove nothing: that's called a **negative control**), then with the real one: no violations. The one report that came up was a font injected by one of the browser's own built-in extensions, not by our pages; the network log's "initiator" field showed it.

Two compromises, written down in the Caddyfile: `style-src-attr 'unsafe-inline'` (a few `style="…"` attributes; they can't run code) and `img-src https:` (the marketing pages still hotlink other sites' images, S22). Both tighten when the frontend pass fixes their cause.

## 5. Proxy hops: who is the visitor? (S13)

Part 19 explained `trust proxy`: behind a proxy, the connection comes from the proxy, and the visitor's address is in `X-Forwarded-For`. Now there are **two** proxies. The edge writes the visitor's address; the gateway appends the edge's. The API reads the list from the right and skips the proxies it trusts:

```
X-Forwarded-For: 203.0.113.7, 172.18.0.2
                 ^ visitor     ^ edge        + the gateway is the connection itself
```

With `TRUST_PROXY_HOPS=2`, Express takes `203.0.113.7`. Anything further left would have been written by the visitor, and is ignored: a forged header can't buy a fresh rate limit. (The edge doesn't trust visitors, so it already replaces a forged header; the API's count is the second wall, and a test sends `1.2.3.4, 203.0.113.7, 172.18.0.2` to prove it.) The gateway, though, *must* keep what the edge wrote: Caddy replaces `X-Forwarded-For` from anyone it doesn't trust, so the gateway is told to trust private addresses, which on our network means only the edge.

Count wrong in either direction and it fails quietly. Too few: everyone shares the edge's address, so ten wrong passwords from one person lock *every* admin out. Too many: the visitor's own fake entry is believed. Hence the one-time check on the server: sign in, and compare the logged IP with your own.

## 6. A database role that can't do much (S14)

The role that **owns** a table may do anything to it: `TRUNCATE` it, drop its triggers, drop it. Part 22's audit log is append-only through a trigger, but the API connected as the owner, so a single SQL injection could have dropped the trigger and rewritten history.

Now there are two roles. The owner runs the migrations and the backups. The API connects as `harmonysmiles_app`, which `migrate.ts` creates and grants after every run (`db/appRole.ts`):

```sql
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM harmonysmiles_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO harmonysmiles_app;
REVOKE UPDATE, DELETE ON admin_audit_log FROM harmonysmiles_app;
REVOKE ALL ON schema_migrations FROM harmonysmiles_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO harmonysmiles_app;   -- SERIAL ids need nextval()
```

**Why every run, and why revoke first:** a table added by a later migration gets its rights on the next deploy without anyone remembering, and a right removed from this list is really taken away. It all happens in one transaction, so the API never sees a moment without rights.

**Why role names can't be `$1`:** parameters work only for *values* in a query. Names (tables, roles) and the password in `CREATE ROLE … PASSWORD` are part of the statement itself, so they're quoted with `pg.escapeIdentifier` and `pg.escapeLiteral`, and `env.ts` accepts only a plain lowercase role name in the first place.

The test connects **as that role** and checks what Postgres answers: rows yes; `UPDATE`/`DELETE`/`TRUNCATE` on the log, `DROP TRIGGER`, `DROP TABLE`, `CREATE TABLE` all fail with `42501` (insufficient privilege). Testing the permission itself, not the code that grants it, is what proves the wall is there.

## 7. Backups you have restored (and their own bucket)

A `backup` service runs `pg_dump` every day into a volume; an `offsite` service copies new dumps to Cloudflare R2 every 6 hours, because a backup on the same disk dies with that disk. Two decisions come from the shared server: the bucket and its key belong to **this** project only (a leaked key exposes one project's dumps, not all), and the backups never join another project's job.

The dump is written as `.tmp` and renamed only on success, so a half-written file is never mistaken for a backup. And a backup counts only once it has been **restored**: the local stack's dump went into an empty database and came back with its appointment, its audit row, all five migrations and the append-only trigger.

## 8. Memory limits (R17)

Docker sets no memory limit by default. On a server shared by several projects, one runaway container (a leak, a giant query) makes the kernel start killing processes, and it doesn't care which project they belong to. Each service now has a `mem_limit`, a few times what `docker stats` measured (API 31 MB, Postgres 62 MB, gateway 15 MB). Going over the limit kills only that container, and `restart: unless-stopped` brings it back.

## 9. Deploys that only touch their own things

`scripts/deploy.sh <commit>` runs on the server: backup first, build the image tagged with the commit, run the migrations while the old API still serves, then `docker compose up --wait` (the new API, until healthy), reload the gateway if its config changed, a smoke test through the gateway, and on any failure it goes back to the old version by itself (that order and the undo came with the Stage 0b review: [Part 26](26-when-a-deploy-fails.md)). It deletes only `harmonysmiles-api` images and keeps the previous one for a quick rollback. A global `docker image prune` would also delete *other projects'* rollback images: on a shared server, cleanup is something you do by hand, knowing what's whose.

Two traps it avoids:
- **Single-file mounts.** Mounting `Caddyfile` as a file pins the container to that file's old version after `git pull` replaces it. Folders are mounted instead, so the gateway sees new pages at once and `caddy reload` reads the current config.
- **Line endings.** On Windows, git turns LF into CRLF, and `sh` inside a Linux container fails on the `\r`. `.gitattributes` keeps `*.sh` and Caddyfiles LF.

CI now also starts the whole production stack on every push (job `stack`) and asks the gateway for `/api/health/db`, which since B31 is reachable from outside too: the gateway only forwards `/api/*`, so a bare `/health` could only ever be checked from inside.

## What's left

The server steps were done on 2026-12-03, and two of them taught something:
- **Order matters for certificates.** The edge's site file was loaded before the DNS record existed, so Let's Encrypt answered "no such domain", and the retry hung. A forced reload started a fresh attempt. DNS first, then the site.
- **A silent setting.** `COMPOSE_PROFILES=offsite` was left commented out. Nothing failed: the stack ran fine without the service that copies backups away. A check that something *is* there (`grep -c … = 1`) catches what an error message never will. For the same reason, `deploy.sh` now copies its pre-deploy dump to R2 at once instead of leaving it for the next 6-hourly run.

Then: deploying from GitHub Actions instead of by hand (as UrConnection does), an `HttpOnly` cookie instead of `localStorage` (S21, v2), and the frontend pass that lets the CSP drop its two compromises.

Result: 89 fast tests and 82 DB tests, lint and typecheck clean, and a CI job that builds and starts the production stack.
