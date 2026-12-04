# Part 27: Black-box API tests (Stage 12)

Every test before this stage was **white-box**: it imported the backend's own code (`createApp()`, services, validators) and ran inside it. That's the right tool for details, like freezing the clock or checking one SQL rule, but it has two blind spots. It never sees what sits *in front of* the API (the gateway, its headers, its error pages), and it can only test *this* TypeScript code. Stage 12 adds tests that know the API only from the outside. That fixes T14 in [CODE_AUDIT](../CODE_AUDIT.md).

## 1. Black-box: only what the browser sees

`api-tests/` is its own small project, outside `backend/`. Its tests send plain HTTP to an address and check the answers: status codes, the `{ success, message, data }` shape, the exact messages the pages show. Nothing is imported from the backend. That gives two properties:

- **It checks the real chain.** The request goes gateway → API → database, in the production stack, as on the server. The 404 page without security headers (S28) was invisible to the old tests, and this suite catches it.
- **It's language-neutral.** If the backend were ever rewritten, in C# for example (Stage 13), "done" would mean "passes the same tests".

## 2. The tests own their stack

`sh api-tests/run.sh` needs nothing but Docker. It starts the production stack (`compose.prod.yml`) under its **own project name**, `harmonysmiles-apitest`. A compose *project* is the prefix of every container, volume and network it creates, so this copy can't mix with the local stack (`harmonysmiles-prod`). Two more details keep them apart. `compose.apitest.yml` gives the test stack its own edge network, because a second gateway on the shared `edge-harmonysmiles` network, under the same alias, would take some of the local stack's traffic. And `stack.env` gives it its own image tag (`apitest`), so a test build never replaces the image the local stack runs.

A `trap … EXIT` in the script removes the stack, its volumes and the test runner **whatever happens**: a pass, a failure, an error in the script, Ctrl+C. Three things follow from that:

- **Every run starts on an empty database.** No test can pass only because an earlier run left something behind, or fail because it filled the calendar.
- **One command** locally and in CI: no "first start the stack, then seed an admin".
- **Nothing to clean up by hand**, and the owner's own stack is never touched.

## 3. Arrange in SQL, act and check over HTTP

Some states can't be made through the API. It has no sign-up for admins, and it only books the **future**, so the end-of-day sweep, completing a visit, a no-show and a patient's history were out of reach. They need a finished day.

The answer is to set the scene **directly in the database**: `fixtures.sql`, run with `psql` inside the Postgres container, adds the test admin (with a fixed bcrypt hash) and appointments 7 to 28 days in the past. The tests then only act and check through HTTP. That's the **arrange / act / assert** pattern, with the arranging done in the one layer every backend shares. A C# backend uses the same tables, so the same SQL sets up its tests too. Two details:

- **The schema's rules still apply.** The fixtures go through the same CHECKs and indexes as the API's writes. Their medical record numbers use the API's own format, and their dates are in clinic time (`now() AT TIME ZONE 'Europe/Zurich'`), not the database's UTC.
- **Helpers in `pg_temp`.** The SQL defines small functions (`add_patient`, `add_appointments`) in Postgres' per-session temporary schema, so they vanish when psql disconnects and the schema stays exactly what the migrations made.

`src/fixtures.ts` names the same admin and phones for the tests. Each scenario has its own patient, so tests never share one.

## 4. The contract: exact answer shapes

`toMatchObject` checks the fields you name and ignores the rest. That's fine for one test, but it means an answer can quietly **grow** a field (a leaked column, an internal flag) and every test still passes. So `src/contract.ts` holds one **strict** zod schema per answer (`z.strictObject`: an unknown key fails, a missing one fails, a wrong type fails), and `expectAnswer(response, status, schema)` is the only way a test can read an answer. TypeScript enforces that: a response's `body` is typed `unknown`, so a test can't reach into it without a schema. `expectAnswer` also checks that the answer is JSON and carries its `X-Request-Id`.

The file is the **written-down contract**: field by field, what a backend must send for these pages to work. An OpenAPI spec would do the same and also generate documentation, but it's a bigger job; it's part of the Stage 13 decision.

## 5. Outages

The pages must cope when part of the stack is down, and only a black-box test can stop part of it. After the main run, `run.sh` stops Postgres and runs `src/outage/db-down.test.ts`: liveness (`/api/health`) still answers, readiness (`/api/health/db`) is a 503, and a booking gets the usual JSON error with nothing internal in it. Then it stops the API and runs `api-down.test.ts`: `/api/*` is an empty 502 from the gateway, and the pages are still served. An environment variable (`API_TEST_PHASE`) tells `vitest.config.ts` which files a phase runs.

## 6. Proving the tests can fail

A test you have never seen fail proves nothing: it might pass whatever the server does. So each kind of protection was broken on purpose, and the result checked. That's a **negative control**: break one thing and watch the right tests, and only those, go red.

| Break | Red | Why exactly those |
|---|---|---|
| The Caddyfile from before S28 | 1 test: the 404 page's headers | the only thing that file changed |
| `TRUST_PROXY_HOPS=1 sh api-tests/run.sh` | the per-visitor test, the 3 rate-limit tests, and 21 others, every one a 429 | the API reads the gateway's address instead of the visitor's: every request counts as **one** visitor, so the shared allowance runs out. That's what would happen in production, where all patients together would get 10 bookings an hour. The per-visitor test names the cause: two new visitors in a row must each start with the full allowance (the `RateLimit` header's `r=119`) |
| One answer changed by hand (`p.birth_year` added to the appointment list's `SELECT`) | 5 tests: exactly those that read that list | "Unrecognized key: birth_year". The old `toMatchObject` checks would all have passed |

## 7. One machine, many visitors

The API allows 10 bookings an hour and 10 failed logins per 15 minutes **per visitor IP**. Every test runs on one machine, so after ten requests the tests would block each other. The fix copies what the server's edge does for real visitors: it sends the visitor's address in `X-Forwarded-For`, and the gateway trusts that header from private addresses only. The tests run in a container **inside the stack's private network**, so they can do the same. Each request gets its own address from `198.18.0.0/15`, a range reserved for testing.

This isn't a hole: from the internet, a request reaches the gateway only through the edge, which replaces whatever `X-Forwarded-For` a visitor sends (S13). The path through the real edge (HTTPS, that replacement) is the one part this suite doesn't cover: the edge lives in another repository.

## 8. Real time

White-box tests freeze the clock (`setNow`). From outside, the server's clock is real, so the tests take future dates the way a patient would:

- **Ask the API for a free slot**, starting **tomorrow**, never today. A slot an hour from now could pass its 1-hour notice in the middle of a test, and the test would fail only sometimes. A test that fails only sometimes (a *flaky* test) is worse than none, because people learn to ignore it.
- **Use clinic time** (`Europe/Zurich`) to work out "tomorrow" and "Saturday", whatever time zone the test machine is in.
- **The past comes from the fixtures**, days or weeks back, so no test depends on the time of day.

## 9. In CI

The `stack` job still starts the production stack the way `deploy.sh` does and smoke-tests it. Then `sh api-tests/run.sh` starts its own copy (the images are already built, so that's quick), runs the suite and removes it. If a test fails, the script prints the test stack's API and gateway logs before removing it. 45 tests, about 75 seconds locally including the stack build.

Result: 92 fast tests, 85 DB tests and 45 black-box tests.
