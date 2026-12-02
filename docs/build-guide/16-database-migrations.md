# Part 16 — Database Migrations (Stage 3)

Until now, the schema was one file, `database/schema.sql`, run by hand with `psql` on each new database. This part replaces it with **migrations**: numbered, ordered steps that a small program applies, and that each database remembers having run.

## The problem with one hand-applied schema file

`schema.sql` describes the database *as it should be*. A running database holds data, though, and you can't simply re-run the file:
- **Nothing records which version a database has.** If you add a column to `schema.sql`, which databases already have it? The answer lives only in someone's memory.
- **Re-running it fails.** The `CREATE TABLE` statements used `IF NOT EXISTS`, but `CREATE UNIQUE INDEX` didn't, so a second run broke halfway (audit B16). Even if it had worked, `IF NOT EXISTS` skips an existing table and never applies a *change* to it.
- **Changes need different SQL than creation.** Making `status` `NOT NULL` on a live table is `ALTER TABLE … SET NOT NULL`, not a different `CREATE TABLE`.

A migration is that "change" step, written down: *"from the previous state, do this"*. Every database runs the same steps in the same order, so every database ends up identical. That includes a new production DB, your local Docker DB, the test DB and CI.

## How it's built here

```
src/db/migrations/0001_initial.ts      export const up = `CREATE TABLE admins (...); ...`
src/db/migrations/0002_constraints.ts  export const up = `ALTER TABLE ...; CREATE TRIGGER ...`
src/db/migrations/index.ts             the ordered list: [{ name: '0001_initial', up }, ...]
src/db/migrator.ts                     runMigrations(client)
src/db/migrate.ts                      the CLI: npm run db:migrate / db:reset
```

**Our own migrator, in raw SQL.** UrConnection uses Kysely's migrator, but this project's spec says `pg` only, no ORM or query builder. A migrator is small enough to write yourself (about 60 lines), and writing it shows what tools like Kysely, Prisma or Flyway do underneath:

1. `CREATE TABLE IF NOT EXISTS schema_migrations (name, checksum, applied_at)`: the database's own record of what has run.
2. For each migration in the list that isn't recorded yet: `BEGIN` → run its SQL → insert its name → `COMMIT`. If anything fails, `ROLLBACK`, so the half-done migration leaves nothing behind and isn't recorded. Postgres can roll back even `CREATE TABLE` and `ALTER TABLE`, which many databases can't.
3. All of it runs under `pg_advisory_lock(n)`. If two copies of the app start at once (two deploys, or a deploy and you), the second one waits instead of applying the same migration twice.

**Why `.ts` files and not `.sql`?** `tsc` only copies `.ts` into `dist/`. As TypeScript modules, the migrations end up in the build automatically, and production runs `node dist/db/migrate.js` with nothing else to copy. The explicit list in `index.ts` makes the order obvious and type-checked. `migrations.test.ts` checks that names are unique, consecutive and in order.

**Checksums: "never edit a migration that has run", enforced.** If you edit `0001` after it ran somewhere, that database will never re-run it. The code would then describe a schema that the database doesn't have, which is the worst kind of drift because nothing complains. So the migrator stores a sha256 of each migration's SQL and refuses to continue if an applied migration's SQL changed, or if it was deleted from the code:
```
Migration 0001_initial was changed after it ran. Revert the edit and add a new migration instead.
```
One detail that's easy to miss: the hash is computed after turning Windows line endings (CRLF) into LF. git checks the same file out as CRLF on Windows and LF on Linux, and without that step, running the migrator from your PC against the server's database would report every migration as "changed".

To change something, always add the next number. Migrations are **forward-only**: to undo something, write a new migration that reverses it. That's also how you'd fix a mistake on a production database with real data.

## Migration 0002: let the database enforce its own rules

The API validates input, but the database is the last line of defense: a future endpoint, a script or a bug can skip the API. `0002_constraints` adds:

| Rule | Why |
|---|---|
| `status`, `created_at`, `updated_at` → `NOT NULL` | A `CHECK (status IN (...))` **passes on NULL** (in SQL, `NULL IN (...)` is "unknown", not false), so a NULL status could slip in (B15). |
| `set_updated_at()` trigger on all three tables | `updated_at` used to be set by hand in some queries and never in others (`patients.updated_at` never changed). Now the database sets it on every `UPDATE`, and no query can forget it. |
| `check_appointment_slot`: 10:00–17:30, on :00 or :30 | The booking API accepted any time (B1). Opening *days* and the 1-month window depend on "today", which a `CHECK` can't use (it must give the same answer forever), so those stay in the API. |
| phone format, birth year 1900–2100, non-blank names, no `''` email | The same shapes the API checks, now guaranteed. `''` means "no email", so the service stores NULL. |

A warning for real data: on a table that already holds rows, adding a `CHECK` fails if any existing row breaks it. You'd first find and fix those rows (`SELECT … WHERE NOT (…)`). Here there was no production data, which is the cheapest moment to add constraints.

## The 400 backstop

When the database rejects a value, pg throws a `DatabaseError` with a code. `errorMiddleware` now maps the ones that mean "bad input" to a **400** instead of a 500:

| Code | Meaning | Example that used to be a 500 |
|---|---|---|
| `23514` | check_violation | booking at 10:15 |
| `22001` | value too long | a 300-character visit reason (column holds 255) |
| `22007` / `22008` | bad date/time | 31 February |

That's why B1–B3 are now `[~]` in the audit: the bad data can't get in, and the patient sees a 400. The proper fix is still the API's own validation with clear messages ("10:15 is not a clinic slot"), which comes in Stage 4. The B1–B3 `it.fails` tests on the validators stay until then.

## Daily use

```bash
npm run db:up        # start the Docker Postgres (empty the first time)
npm run db:migrate   # apply what's new (prints "already up to date" otherwise)
npm run db:reset     # dev only: drop everything, re-run all migrations (refuses in production)
```
A local DB created before this stage (from the old `schema.sql`) has the tables but no `schema_migrations`, so `db:migrate` stops with a hint: run `npm run db:reset` once. The test DB is rebuilt from the migrations on every `npm run test:db`, so every test run also proves that the migrations work from an empty database.
