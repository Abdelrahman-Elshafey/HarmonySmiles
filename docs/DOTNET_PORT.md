# Stage 13: porting the API to C# / ASP.NET Core, route by route

The working document for Stage 13 (option A, decided by the owner 2026-12-05, Q15 in [MASTER_PLAN](MASTER_PLAN.md)). MASTER_PLAN lists the sub-stages and the owner's questions; this file holds what each sub-stage needs: how both backends run side by side, the traps, and how each step is tested. Update it as each sub-stage lands (rewrite, don't append).

## 1. The idea

The Node API keeps serving while a second API, `backend-dotnet/`, grows next to it on the **same database**. The gateway decides which backend answers each route. One route group moves per sub-stage, and each move is one commit that deploys on its own. Both backends can serve at once because nothing lives inside an API process except the rate-limit counters:

- **Data:** the same tables, constraints, triggers, audit log and app role (`harmonysmiles_app`). Both connect as that role.
- **Sessions:** the same `JWT_SECRET`, algorithm and payload, so a token from either backend works on both (§4.1).
- **Rate limits:** counters live in the process that serves the route. A route moves together with its counter, so no limit is ever split between the two.
- **The end-of-day sweep:** both backends run it before admin reads and changes. It locks the rows it closes (`FOR UPDATE`), so running it in both never closes a day twice or writes two audit rows.

```
visitor ─▶ edge ─▶ gateway ─┬─ routes already moved ─▶ api-dotnet:8080 ─┐
                            ├─ every other /api/*  ─▶ api:3000 (Node) ──┼─▶ postgres
                            └─ the rest            ─▶ frontend/          ┘
```

**The finish line** is `sh api-tests/run.sh` passing with every `/api/*` route on C#, the same suite that passes on Node today. **A rollback** is a deploy of the previous commit: the Caddyfile is in the checkout, so the route goes back to Node together with the image tags (`deploy.sh` handles both images from 13a on).

## 2. Routing in the gateway

Each moved group gets a named matcher above the catch-all, in `docker/gateway/Caddyfile`:

```caddyfile
@dotnet {
	path /api/health /api/health/db
	path /api/available-slots
	# a new line per sub-stage
}
handle @dotnet {
	reverse_proxy api-dotnet:8080
}
handle /api/* {
	reverse_proxy api:3000
}
```

When one path has routes on both sides (e.g. only `POST /api/appointments` moves), the matcher also names the method. Each backend keeps its own `/health` for its own container check. From 13g on, `handle /api/*` points at `api-dotnet`, and Node only waits as a rollback target until 13h removes it.

## 3. Where the code goes

```
backend-dotnet/
  HarmonySmiles.Api/            # minimal APIs, .NET 10 (LTS until Nov 2028)
    Endpoints/                  # like routes/ + controllers/: thin, validated input in, a service call, JSON out
    Validation/                 # like middlewares/validators/: FluentValidation, one per route, the same messages (Q18)
    Services/                   # like services/: plain Npgsql, the only place with SQL, the same statements (Q17)
    Infrastructure/             # like config/ + middlewares/: settings, database, errors, rate limits, auth, logging
    Clinic/                     # like utils/clinicTime.ts + generateSlots.ts + phone.ts
  HarmonySmiles.Api.Tests/      # xUnit: fast tests and DB tests, like *.test.ts and *.db.test.ts
  Dockerfile
```

The same layering rules as `backend/` (CLAUDE.md "Key rules"): SQL only in services, parameterized only, one error handler that turns errors into status codes, settings read and validated in one place at startup (options validated on start, exit with every problem listed), no `DateTime.Now` for business rules.

## 4. The traps

Each is a place where .NET's default differs from what the pages and the black-box contract (`api-tests/src/contract.ts`) expect. Every one of them is caught by `run.sh` or by a C# test written in the sub-stage that meets it.

### 4.1 Sessions across both backends (13d)
- Node accepts a token only if `adminId` is a JSON **number** (`adminIdentitySchema`). .NET's JWT handlers turn claims into strings by default, which would lock admins out of every route still on Node. Write the payload as a typed dictionary (`JsonWebTokenHandler` with `SecurityTokenDescriptor.Claims`), and keep it `{ adminId, username, iat, exp }`.
- Reading Node's tokens: HS256 only, no issuer or audience to check, and `ClockSkew` set to zero (.NET allows 5 minutes by default; `jsonwebtoken` allows none, so an expired token must fail on both).
- 8 hours, and the admin is still looked up in the database on every request.

### 4.2 JSON shape
- Field names in snake_case (`JsonNamingPolicy.SnakeCaseLower`), never .NET's default camelCase.
- `null` fields written, not left out (`email: null`).
- Dates as `"2026-12-07"` (`DateOnly`), slot times as `"10:00:00"` (`TimeOnly`), instants in UTC with `Z` and milliseconds (`"2026-12-04T09:15:00.123Z"`, the format Node writes). The contract's `z.iso.datetime()` refuses `+00:00`, .NET's default for an offset.
- Ids and ages as JSON numbers; `{ success, message?, data? }`; login keeps `token` and `admin` at the top level.

### 4.3 Input: the same strictness and the same messages
- **Unknown fields are a 400.** zod's `.strict()` refuses them; `System.Text.Json` ignores them unless `JsonUnmappedMemberHandling.Disallow` is set, and then it throws a JSON error that still has to become a "Validation failed" answer with one error. Unknown **query** parameters too: minimal APIs ignore them, so each GET checks its query against the allowed names.
- **Coercion:** `birth_year: "1990"` is accepted (`z.coerce`), so allow numbers from strings (`JsonNumberHandling.AllowReadingFromString`). Strings are trimmed before checking, `email: ""` means no email, phones are normalized before the pattern check.
- **Every problem in one answer, in the same order and words** as the zod schemas (the pages show them, and some tests compare whole lists, e.g. `['Username is required', 'Password is required']`). `errors[].path` is not read by the pages, so its exact form is free.
- **The body:** at most 100 KB (`413 "request entity too large"`; Kestrel's default is about 30 MB), and broken JSON is `400 "Invalid JSON body"`.
- Dates through one parser that refuses 31 February; ids as digits within Postgres `integer`; maximum lengths equal to the columns.

### 4.4 Errors
One handler, the same table as `error.middleware.ts`: `unique_active_appointment` → 409; a CHECK in the client-input list, `22001`, `22007`, `22008` → 400; `57014`/`55P03` → 503 "The server is busy…"; anything else → 500 "Internal server error"; an unknown route → `404 "No route for GET /api/…"` (path without the query string). `PostgresException.SqlState` and `ConstraintName` play the part of `DatabaseError.code` and `.constraint`. Never log `Detail` (it holds the row's values).

### 4.5 Rate limits and the visitor's IP
- ASP.NET's built-in rate limiter neither counts **only failures** (the login limit) nor sends the `RateLimit` header, which stays part of the contract (Q19). So: a small fixed-window limiter of our own, sending the same header: the same windows and limits, keyed per IPv4 address or IPv6 /56 block, its 429 through the error handler.
- The visitor's IP: `ForwardedHeaders` trusts only loopback by default and reads one hop. Configure it from `TRUST_PROXY_HOPS` (`ForwardLimit` = hops, the private networks as known networks), or every visitor is the gateway's address. The `TRUST_PROXY_HOPS=1` negative control (build guide part 27) shows exactly that, so it is re-run whenever a limit moves.

### 4.6 Time
- Clinic time through `TimeZoneInfo.FindSystemTimeZoneById("Europe/Zurich")`, from an injected `TimeProvider`: the C# twin of `setNow` (tests use `FakeTimeProvider`). Never `DateTime.Now`, never the database's `now()` for rules.
- The container needs time-zone data. The Debian-based `aspnet` image has it; Alpine and plain "chiseled" images don't (a "chiseled-extra" variant should, to check in 13a). The API checks at startup that the zone resolves, and exits if not.

### 4.7 Database access
- Npgsql runs the **same SQL text** as `backend/`: it accepts positional `$1` parameters. `DATE` ↔ `DateOnly`, `TIME` ↔ `TimeOnly`, `timestamptz` ↔ UTC `DateTime`, `text[]` ↔ `string[]` for `= ANY($2::text[])`.
- The pool: a maximum of 20 (Npgsql's default is 100, and Postgres allows 100 in total for both backends together). The same timeouts as `db.ts`: `statement_timeout` 10 s, `lock_timeout` 5 s, `idle_in_transaction_session_timeout` 10 s, through the connection string's `Options`.
- Transactions where Node has `withTransaction`: booking (advisory lock, upsert, insert) and export (read and audit row together). The single-statement CTEs (status change, delete, sweep) are copied as they are.

### 4.8 Passwords
BCrypt.Net-Next verifies the existing `$2b$` hashes, so no admin needs a new password. Keep the dummy hash for unknown usernames (the same time for "no such user" and "wrong password") and the 72-byte limit counted in bytes.

### 4.9 Running it
- Docker health check without curl: the image has none, so the API itself answers a `--health` argument (request `/health`, exit 0 or 1).
- Memory: workstation GC (`DOTNET_gcServer=0`), `mem_limit` measured like R17, starting at 256m. The server's 4 GB are shared.
- Shutdown: requests in flight finish within 10 s (`HostOptions.ShutdownTimeout`), under the 15 s `stop_grace_period`.
- Logs: one JSON line per request (method, path without the query string, status, time, request id, client IP), `X-Request-Id` sent back, health checks not logged, never patient data.
- Admin answers `Cache-Control: no-store`; production sends no CORS headers.
- Names on the server: service `api-dotnet`, image `harmonysmiles-api-dotnet`. Added by the owner to `docs/PROJECTS.md` in `aelshafey-server` before 13a is deployed.

## 5. Testing each step

- **The gate:** CI's `stack` job runs `run.sh` on the **mixed** stack (`compose.prod.yml` has both APIs from 13a on), so every PR proves the exact combination it will deploy. Nothing is merged red.
- **Negative controls again:** in 13a (routing: a route sent to the wrong backend must turn its tests red) and whenever a rate limit moves (13b, 13c, 13d: `TRUST_PROXY_HOPS=1`).
- **Sessions across backends** are tested for free in 13d: login on C#, the admin routes still on Node.
- **C# white-box tests:** each sub-stage ports the Vitest tests of its route. Fast tests for validators, clinic time and slots (xUnit, `FakeTimeProvider`). DB tests against their own database `harmonysmiles_dotnet_test` in the Docker Postgres (5435), built from the same migration files (Q16). These cover what the black-box suite can't: the exact 1-hour boundary, MRNs past 9999, two bookings racing, timeouts, what goes into the logs.
- **CI:** a `dotnet` job: format check, build with warnings as errors, tests, `dotnet list package --vulnerable`, actions pinned to commits, Dependabot for NuGet.
- **After each deploy:** the smoke test, then one real booking and one admin login on the live site, as after Stage 0b.

## 6. What each sub-stage moves

| Sub-stage | Routes moved to C# | What it adds to the C# API |
|---|---|---|
| 13a groundwork | `/api/health`, `/api/health/db` | the project, settings, logging, error handler, Dockerfile, the second service in compose, `deploy.sh` for two images, the `dotnet` CI job; migrations as `.sql` files (Q16) |
| 13b slots | `GET /api/available-slots` | clinic time, slot generation, validation, the first rate limit |
| 13c booking | `POST /api/appointments` | transactions, advisory lock, patient upsert, the cap, database error mapping |
| 13d login | `POST /api/admin/login` | bcrypt, tokens that Node accepts, the failures-only limit |
| 13e admin reads | `GET` appointments, patients, profile, audit log | the auth check, the sweep, dynamic `WHERE` clauses, `ILIKE` escaping |
| 13f admin writes | status changes, delete, export | the transition table in one `UPDATE`, audit rows, the export transaction |
| 13g cutover | every other `/api/*` (the JSON 404) | nothing new: Node stays deployed for one release, as a rollback target |
| 13h remove Node | — | the migrator, app-role grants and seed in C# (Q16), `backend/` deleted, docs rewritten |
