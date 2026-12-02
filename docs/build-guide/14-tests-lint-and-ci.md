# Part 14 — Tests, Lint and CI (Stage 1)

Parts 01–13 built a working backend, checked by hand: start the server, click through the site, look at the result. This part adds the **safety net** that checks the same things automatically, on every change. It mirrors the setup of the UrConnection project, so both projects work the same way.

## The problem

Every bug in [CODE_AUDIT.md](../CODE_AUDIT.md) passed a manual click-through. The booking form never *sends* `10:15` or `2026-02-31`, so nobody noticed that the API accepts them (B1, B2). Manual checks only test what the frontend happens to do. An attacker, or the next refactor, can do anything. A test sends exactly the request you choose, on every run, in about a second.

## The pieces

| Tool | Job | Command (in `backend/`) |
|---|---|---|
| **Vitest** | Runs the test files and reports pass or fail. | `npm test` (fast, no DB) · `npm run test:db` (real Postgres) |
| **Supertest** | Sends real HTTP requests to the Express `app` without opening a port. | used inside tests |
| **ESLint** | Reads code without running it and flags likely mistakes (unused variables, `any`, …). | `npm run lint` |
| **`tsc`** | Type-checks everything, including tests and `seed.ts`, without emitting files. | `npm run typecheck` |
| **Docker Postgres** | A disposable local database on port 5434. Since Part 16, `npm run db:migrate` builds its schema. | `npm run db:up` / `db:down` |
| **GitHub Actions** | Runs all of the above on GitHub for every push and PR. | `.github/workflows/ci.yml` |

## Why it's shaped this way

**Two kinds of tests.** `*.test.ts` files never touch a database: pure functions (`generateSlots`, `clinicTime`), zod schemas, and HTTP requests answered before any service runs (validation, auth, bad JSON). They run in about 2 seconds without Docker. `*.db.test.ts` files go through the real routes into a real Postgres, because the most important rules in this app *live in the database*: the partial unique index, the patient upsert, the NoShow sweep. Faking the database would test the fake, not those rules.

**The tests sit next to the code** (`generateSlots.test.ts` beside `generateSlots.ts`), so you see at a glance what is covered. `tsconfig.build.json` leaves them out of `dist/`, so tests never ship to production. `tsconfig.json` itself now only type-checks (`noEmit`), and covers more than before: tests, `seed.ts` and the config files.

**Freezing time.** Every business rule asks "what time is it in Zurich?". A test that says "tomorrow is bookable" would pass on a Tuesday and fail on a Friday. `setNow()` in `src/test/helpers.ts` uses `vi.useFakeTimers({ toFake: ['Date'] })` to freeze `new Date()` at Monday 2 March 2026, 09:00 in Zurich. Only `Date` is faked, not timers, so Express, pg and Supertest keep working. The suite also passes with `TZ=UTC`, `TZ=America/Los_Angeles` and `TZ=Asia/Tokyo`, which shows that the clinic-time logic doesn't depend on the server's own time zone (Render runs in UTC).

**`it.fails` for known bugs.** A test such as `it.fails('B1: rejects a time that is not one of the clinic slots')` describes the *correct* behavior and is expected to fail today. That makes each audit bug executable: CI stays green, the bug is written down where the code is, and the moment Stage 4 fixes B1, Vitest reports that the test "unexpectedly passed". You then change `it.fails` to `it`, and the bug can never quietly come back.

**The test database can't be a real one.** DB tests wipe every table. `vitest.db.config.ts` reads only `TEST_DB_*` variables (defaulting to the Docker DB), never your normal `DB_*`, and `src/test/globalSetup.ts` refuses any database whose name doesn't end in `_test`. Before the run it rebuilds the schema by running every migration on an empty database (Part 16), so tests run against exactly what production is built from. The fast tests point `DB_PORT` at port 1, which refuses connections at once: a "fast" test that touches the DB by mistake fails loudly.

**Port 5434.** 5432 is the Postgres installed on Windows, and 5433 is UrConnection's Docker Postgres. A third port means both projects' databases can run at the same time.

**CI.** Your laptop has things CI doesn't: a `.env`, an already-built `dist/`, packages installed by hand. GitHub starts from a clean machine, runs `npm ci` (exactly the lockfile), `npm audit` (fails on high or critical vulnerabilities in production dependencies), lint, typecheck, both test suites against its own throwaway Postgres, and the build. A green check on a PR means "works from a clean checkout", which is what Render does on every deploy.

**npm 11 and install scripts.** Newer npm no longer runs packages' install scripts by default. `bcrypt` (native code) still works because it ships prebuilt binaries for Windows and Linux, and `esbuild` (used by `tsx`) gets its binary through an optional dependency. That's why the install warns about skipped scripts, and nothing breaks.

## What you should have now

```bash
npm run db:up      # once per boot (Docker Desktop must be running)
npm run lint && npm run typecheck && npm test && npm run test:db && npm run build
```
All green, with the known bugs listed as "expected fail". Every later stage adds tests first, then the fix.
