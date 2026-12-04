# Deployment — HarmonySmiles

Production is one Docker stack on the owner's VPS, at **https://harmonysmiles.aelshafey.com**, behind the server's shared edge. Live since **2026-12-03** (first deploy: `4bcbe17`, from `dev`). §2 is the first-deploy record, in the order it was done.

## 1. How it runs

```
visitor ──https──▶ edge ──http, network edge-harmonysmiles──▶ gateway ─┬─ /api/*   ─▶ api:3000 ─▶ postgres
                   (aelshafey-server)                          (Caddy)  └─ the rest ─▶ frontend/ (static files)
                                                                         backup ─▶ volume backups ─▶ offsite ─▶ R2
```

- **The edge** (repo `aelshafey-server`, `~/apps/edge`) owns ports 80/443 for every project on the server: certificates, the `http://` → `https://` redirect, HSTS. It knows only "this hostname → that project's gateway".
- **This stack** (`compose.prod.yml`, `~/apps/harmonysmiles`, compose project `harmonysmiles-prod`) publishes **no ports**. Its gateway joins the network `edge-harmonysmiles` as `harmonysmiles-gateway`; nothing else of the stack is reachable from outside it.

| Service | What it is |
|---|---|
| `gateway` | `caddy:2.11-alpine` with `docker/gateway/Caddyfile`: routes, the CSP and other security headers (S21), trusts the edge for the visitor's IP (S13). Serves `frontend/` from the checkout, mounted read-only. |
| `api` | `harmonysmiles-api:<commit>`, built from `backend/Dockerfile`. Connects as the DB role `harmonysmiles_app` (S14). `TRUST_PROXY_HOPS=2`. |
| `migrate` | Same image, `node dist/db/migrate.js`, as the schema's owner: new migrations, then the app role's rights. Runs before every start of `api`. |
| `postgres` | `postgres:18-alpine`, volume `harmonysmiles-prod_pgdata`. |
| `backup` | `pg_dump` at start and every 24 h into the volume `harmonysmiles-prod_backups`, 14 days kept (`docker/backup/backup.sh`). Each dump pings the healthchecks.io check in `BACKUP_PING_URL` (a failed one pings `/fail`), so the owner gets an email when backups fail or stop. |
| `offsite` | rclone: every 6 h, new dumps go to the R2 bucket `harmonysmiles-backups` (key scoped to that bucket, bucket lock against deletes). 30 days kept, but never fewer than the newest 10 (`OFFSITE_KEEP_MIN`): if backups stop, the last good dumps don't age out. Server only (`COMPOSE_PROFILES=offsite`). |
| `local-edge` | Your computer only (`--profile local-edge`): a stand-in for the server's edge on https://localhost:8443. |

Every service has a memory limit (R17, §8). The names (folder, compose project, network, alias, image, deploy lock, bucket, subdomain) are registered in `aelshafey-server` `docs/PROJECTS.md`, the one file that lists every project on the server: check it before adding a name, and update it when something here changes.

**Rules of the shared server:** no published ports; a deploy touches only this stack (no `docker system/image/network prune`, nothing of another project); this project's backups are its own (never added to another project's job).

**History.** Until 2026-12 the demo ran on Render (free Postgres, Web Service, Static Site). The free database expired, and the owner chose the VPS (Q6, 2026-12-02): about $0 extra, ≈1.5 MB of data a year, Postgres + API ≈100 MB of RAM. The VPS is probably outside Europe: fine for the portfolio phase, revisited for the real-clinic v2 together with TLS to the DB (S4) and backup encryption.

## 2. First deploy (first time, in this order)

**1. Server repo (`aelshafey-server`).** Its README, "Adding a project", is the how-to. In short:
1. Memory check: `docker stats --no-stream`. This stack needs about 120 MB and is limited to 900 MB in total (§8).
2. Cloudflare DNS: `A harmonysmiles → 15.235.241.21`, **proxy off** (grey cloud). Check: `nslookup harmonysmiles.aelshafey.com 1.1.1.1`. Grey, not orange: with Cloudflare proxying there would be a third proxy, and `TRUST_PROXY_HOPS=2` would be wrong (S13).
3. On the server: `docker network create edge-harmonysmiles`. **Before** the edge's `compose.yml` names it: the edge refuses to start with a missing network, and then every site on the server is down.
4. In the server repo: the network in `compose.yml` and `caddy/sites/harmonysmiles.caddy`; push, wait for the Validate check, then on the server `git pull`, `docker network connect edge-harmonysmiles edge-caddy-1`, `caddy reload`. Update `docs/PROJECTS.md` (HarmonySmiles: live).

**2. Off-site bucket.** Cloudflare → R2: create the bucket `harmonysmiles-backups`, then an API token with **Object Read & Write on that bucket only**. Note the endpoint (`https://<account-id>.r2.cloudflarestorage.com`), the key id and the secret. Then the bucket's **Settings → Bucket lock rules**: a rule for all objects (no prefix), retention **30 days**. The key must be allowed to delete (retention), so without the lock anyone who reads `.env.prod` on a broken-into server could delete every dump; with it, nobody (that key included) can delete or overwrite a dump younger than 30 days. Check once: `dc run --rm --no-deps --entrypoint rclone offsite deletefile r2:harmonysmiles-backups/<a fresh dump>` must be refused.

**3. The stack**, on the server:
```bash
cd ~/apps && git clone https://github.com/Abdelrahman-Elshafey/HarmonySmiles.git harmonysmiles
cd harmonysmiles
cp .env.prod.example .env.prod && chmod 600 .env.prod
# The three secrets, written straight into the file (never on screen, in the clipboard or the history):
for key in POSTGRES_PASSWORD DB_APP_PASSWORD JWT_SECRET; do
  sed -i "s/^$key=\$/$key=$(openssl rand -hex 32)/" .env.prod
done
nano .env.prod      # remove the "# " before COMPOSE_PROFILES=offsite; the OFFSITE_* values from step 2
# Check: the first prints nothing (no empty setting), the second prints 1 (offsite will start)
grep -E '^(POSTGRES_PASSWORD|DB_APP_PASSWORD|JWT_SECRET|OFFSITE_S3_[A-Z_]+)=$' .env.prod
grep -c '^COMPOSE_PROFILES=offsite$' .env.prod
git fetch && sh scripts/deploy.sh "$(git rev-parse origin/dev)"
```
A commented `# COMPOSE_PROFILES=offsite` fails silently: everything else starts, but nothing is ever copied off the server. The first deploy has no database to back up yet, so it skips that step. It ends with `{"status":"ok","db":"up"}` and `deploy: <commit> is live`.

**4. The first admin** (§5), then sign in at https://harmonysmiles.aelshafey.com/page/admin/login.html.

**5. Check the visitor IP once (S13).** Sign in, then `docker compose -f compose.prod.yml --env-file .env.prod logs api | grep admin/login`: the line's `"ip"` must be **your own public IP** (compare with https://ifconfig.me). The edge's or the gateway's address (`172.x`) means a hop is missing; an address you don't know means one hop too many.

**6. Check the rest:**
```bash
curl -sI https://harmonysmiles.aelshafey.com/ | grep -iE 'strict-transport|content-security|^server'   # HSTS + CSP, no Server
curl -s https://harmonysmiles.aelshafey.com/api/health/db                                            # {"status":"ok","db":"up"}
docker compose -f compose.prod.yml --env-file .env.prod exec -T offsite sh /scripts/offsite.sh once  # "copied to r2:harmonysmiles-backups (1 dumps there)"
```
The last one copies now instead of reading the log: on the first start, `offsite` runs its first copy while `backup` is still waiting for `migrate`, so the log says "0 dumps", and the next copy is 6 hours later.

**7. Monitoring.** An UptimeRobot (or similar) HTTP monitor on `https://harmonysmiles.aelshafey.com/api/health/db` every 5 minutes (B31: the database too, not only the process). Add it to `docs/PROJECTS.md` §2.

**8. Backup alert (R26).** A failed backup only reaches `dc logs`, which nobody reads daily. On https://healthchecks.io (free plan): **Add Check** `harmonysmiles-backup`, **Period 1 day**, **Grace 2 hours**, your email under Notifications. Copy its ping URL (`https://hc-ping.com/<id>`) into `.env.prod` as `BACKUP_PING_URL=` (a secret: whoever has it can fake a "backup OK"; never in git or a chat), then deploy. From then on a failed dump emails you at once, and so does a day without any ping (the `backup` container or the server down). Check after the deploy: the check is green, and `dc logs backup` says `alert service told (success)`.

## 3. Day to day

On the server, in `~/apps/harmonysmiles`. `dc` below is short for `docker compose -f compose.prod.yml --env-file .env.prod`.

**Release:** for now, from **`dev`** (owner's decision, 2026-12-03): `main` stays untouched until the end of the plan, so it doesn't have this stack. Once the plan is done, releases become a PR `dev` → `main`, and `origin/dev` below becomes `origin/main`. **Deploy** (by hand, after a merge into `dev`):
```bash
git fetch && sh scripts/deploy.sh "$(git rev-parse origin/dev)"
```
`deploy.sh`, in order:
1. checks out exactly that commit;
2. takes a backup whenever a database exists (a one-off container, so it works even if `backup` is stopped) and copies it to R2 at once. A failed backup stops the deploy; a failed upload doesn't (the 6-hourly copy retries);
3. builds `harmonysmiles-api:<commit>` on the server;
4. runs `migrate` with the new image **while the old API keeps serving**. A failing migration is rolled back by its own transaction, and nothing else has changed;
5. only then writes `IMAGE_TAG` into `.env.prod` and replaces the API (`--wait` until healthy);
6. reloads the gateway if its Caddyfile changed, restarts `backup`/`offsite` if their script changed;
7. deletes this project's older images (keeps the previous one) and ends with a smoke test through the gateway.

**If any step fails, it goes back on its own:** the old checkout (the gateway serves `frontend/` straight from it, so new pages would otherwise talk to the old API), and, if the API was already being replaced, the old `IMAGE_TAG` and image, and the old gateway config. It ends with `deploy: FAILED, back on <old commit>`; the cause is the first error above that line. One deploy at a time (`/tmp/harmonysmiles-deploy.lock`). A page or style change is live as soon as the checkout has it.

**Rollback:** `sh scripts/deploy.sh <older commit>`. Migrations are **not** undone: the older code runs on the newer schema, and its `migrate` logs `Database … is ahead of this code (rollback?)` and carries on. That works because of one rule for every migration: **expand, then contract**. It must keep the previous release working: add a column, table or rule in one release, and remove what it replaces in a later one (never rename or drop in the same release that stops using it). Two limits: a rollback to a commit **older than the Stage 0b review** (`stage-00b-review`) can't cross a migration (that migrator refuses a database that is ahead), and a migration that broke data needs a new migration or a restore (§4), not a rollback.

```bash
dc ps                          # what runs, and health
dc logs -f api                 # JSON request logs (no query strings, no patient data)
dc exec -T backup sh /scripts/backup.sh once    # a backup now
dc exec -T backup ls -lh /backups               # the local dumps
```

## 4. Restore a backup

```bash
dc exec -T backup ls -1t /backups | head        # pick a dump
dc stop api                                     # nobody writes while it restores
dc exec -T backup pg_restore --clean --if-exists --no-owner -d harmonysmiles /backups/<file>.dump
dc up -d --wait                                 # migrate runs again: re-applies the app role's rights
```
From R2 (the server's disk is gone): set up the server and the stack as in §2, then copy a dump into the backups volume and restore it the same way:
```bash
dc run --rm --no-deps -v harmonysmiles-prod_backups:/restore --entrypoint rclone offsite \
  copy r2:harmonysmiles-backups/<file>.dump /restore
```
A restore test (dump → empty database → row counts, the audit log and its trigger) passed on the local stack on 2026-12-03; repeat it after any change to the backup scripts.

## 5. Admin accounts

There's no sign-up page. The seed is built into the image (R13) and runs inside the `api` container, with its database role. Type the password into the shell without echo, so it never lands in the shell history:
```bash
read -r ADMIN_USERNAME; read -rs ADMIN_PASSWORD; export ADMIN_USERNAME ADMIN_PASSWORD
dc exec -T -e ADMIN_USERNAME -e ADMIN_PASSWORD api node dist/db/seed.js                    # create
dc exec -T -e ADMIN_USERNAME -e ADMIN_PASSWORD api node dist/db/seed.js --reset-password   # new password
unset ADMIN_PASSWORD
```
The password needs 12+ characters and at most 72 bytes. A reset doesn't end sessions that are already open; they expire within 8 hours (S5, v2). Locally: `npm run seed` / `npm run seed:reset-password` in `backend/`, with the two variables set in the shell.

## 6. Secrets (`.env.prod`)

Only on the server, `chmod 600`, never in git (`.gitignore`), never copied anywhere else. The template `.env.prod.example` lists every setting. `compose.prod.yml` refuses to start with a missing or empty secret.

| Setting | Changing it |
|---|---|
| `JWT_SECRET` | Next deploy (or `dc up -d`); every admin is signed out. |
| `DB_APP_PASSWORD` | Next deploy: `migrate` sets the new password before `api` starts with it. |
| `POSTGRES_PASSWORD` | Read by Postgres only when the volume is created. Change it in the database first (`ALTER ROLE harmonysmiles PASSWORD …` as that role), then in `.env.prod`. |
| `OFFSITE_*` | `dc up -d offsite`. |
| `BACKUP_PING_URL` | `dc up -d backup`: the new container backs up at start, so the check gets its first ping at once. |

## 7. On your computer

The same stack, with a stand-in for the edge, at https://localhost:8443 (127.0.0.1 only; UrConnections' local stack holds 443). Docker Desktop must run.
```bash
cp .env.prod.example .env.prod      # fill the three secrets with any long values (only for this computer)
docker network create edge-harmonysmiles        # once
docker compose -f compose.prod.yml --env-file .env.prod --profile local-edge up -d --build --wait
docker compose -f compose.prod.yml --env-file .env.prod --profile local-edge down       # stop (add -v to delete the data)
```
The browser warns about the certificate until you trust Caddy's local root (`docker compose … cp local-edge:/data/caddy/pki/authorities/local/root.crt .`, then import it as a trusted root), or accept the warning for this site. In Git Bash, put `MSYS_NO_PATHCONV=1` in front of `docker compose … exec` commands with container paths (`/scripts/…`), or Git Bash rewrites them into Windows paths. CI starts this stack on every push too (job `stack`).

**The black-box API tests** don't use this stack. `sh api-tests/run.sh` (Git Bash or any shell; only Docker needed) starts its own throwaway copy under the project name `harmonysmiles-apitest` (its own network, volumes, settings from `api-tests/stack.env` and image tag `harmonysmiles-api:apitest`), writes `api-tests/fixtures.sql` into its database, runs the tests, and removes it again, even when they fail or you press Ctrl+C. Every run starts on an empty database, and a local stack that is running is never touched. Only the `apitest` image stays, as build cache. The script never talks to the server.

## 8. Memory (R17)

Docker sets no memory limit by default, and the server's 4 GB are shared by independent projects. Every service here has one (`mem_limit` in `compose.prod.yml`); a container that goes over is killed and restarted, and only this project is affected.

| Service | Measured (local stack, after a booking, a confirm and a backup) | Limit |
|---|---|---|
| postgres | 62 MB | 256 MB (its `shared_buffers`, 128 MB by default, fill as data is read) |
| api | 31 MB | 256 MB |
| gateway | 15 MB | 64 MB |
| backup, offsite | < 1 MB idle | 128 MB each |

Measure again on the server after a week (`docker stats --no-stream`) and adjust.

## 9. Failure modes

| Symptom | Cause / fix |
|---|---|
| `network edge-harmonysmiles declared as external, but could not be found` | Create it (`docker network create edge-harmonysmiles`); `deploy.sh` also does. |
| `curl: SSL… handshake failed` / the browser can't connect over HTTPS, right after the site was added | The edge has no certificate yet. `docker logs edge-caddy-1 2>&1 \| grep -i harmonysmiles \| tail`: NXDOMAIN means its first try ran before the DNS record existed, and a try can hang. In `~/apps/edge`: `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile --force` starts a new one (graceful, other sites unaffected). Happened on the first deploy. |
| The site answers 502 from the edge | The gateway isn't on `edge-harmonysmiles` or isn't running: `dc ps`, `docker network inspect edge-harmonysmiles`. |
| `deploy: FAILED, back on <commit>` | The deploy went back to the old version by itself (§3); the cause is the first error above. A failing migration is rolled back and named in `migrate`'s output (fix it in a new commit); an edited one is refused on purpose (checksum); `container … is unhealthy` = the new API didn't start (`dc logs api` shows why, but now for the old one: reproduce with the local stack, §7). |
| `deploy: the old version did not come back either` | Rare: going back failed too (e.g. a rollback target older than the Stage 0b review, whose migrator refuses a newer database). `dc ps`, `dc logs migrate api`; if the schema is the problem, restore the pre-deploy dump (§4). |
| `Migration … ran on this database but is missing from the code` | Code from another branch, or a migration deleted from the middle of the list: refused on purpose. A database that is only *ahead* (a rollback) is accepted with a warning. |
| healthchecks.io emails "DOWN", or `backup: could not reach the alert service` | DOWN: `dc logs backup` (a failed dump says why) and `dc ps` (the container may be stopped). The log line alone: the dump is fine, only the ping failed 3 times (network, or a wrong `BACKUP_PING_URL`); the next success turns the check green again. |
| `offsite: set OFFSITE_S3_ENDPOINT, …` at start | One of the four `OFFSITE_S3_*` settings in `.env.prod` is empty. |
| Every visitor shares one rate limit, or login is locked for everyone | `TRUST_PROXY_HOPS` doesn't match the real chain (§2 step 5). Orange-cloud DNS adds a hop. |
| `permission denied for table …` (42501) in the API's log | A table the app role has no rights on: `dc up -d migrate` re-applies them. If the API needs a new kind of right, change `db/appRole.ts` (and its test). |
| `sh: …\r: not found` in `backup` or `offsite` | A script with Windows line endings. `.gitattributes` keeps `*.sh` as LF; a file copied by hand may not be. |
| Login says "Invalid username or password" but the DB works | No admin in *this* database yet (§5). Admin logins are not DB credentials. |
| A page is blank or unstyled, the console shows "violates the following Content Security Policy" | A new external script, style, font or frame: allow its host in the CSP (`docker/gateway/Caddyfile`), or better, serve the file from `frontend/`. |
| Old pages after a deploy | They're `no-cache`, so a reload fetches them; check that the server's checkout is the commit you expect (`git log -1`). |
