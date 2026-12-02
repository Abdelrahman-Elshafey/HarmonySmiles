# CLAUDE.md — HarmonySmiles

Booking site and admin dashboard for a dental clinic in **Switzerland** (`Europe/Zurich`; closed Saturday and Sunday; every comment and user-facing string is in English).
Patients book without an account. Admins log in to confirm, cancel or complete appointments and to see patients.
Three independent parts with no root `package.json`: `backend/` (Express 5 + TypeScript + PostgreSQL), `frontend/` (static HTML/CSS/Bootstrap 5, no build step) and `database/schema.sql`.
Deployed on Render: Web Service (backend), Static Site (frontend) and a free Postgres that **expires**, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Commands
Run everything from `backend/`:
```bash
npm run dev     # tsx watch src/server.ts (tsx type-strips only: run `npx tsc --noEmit` to typecheck)
npm run build   # tsc -> backend/dist/ (gitignored; Render builds it on every deploy)
npm start       # node dist/server.js
npm run seed    # create the first admin: needs ADMIN_USERNAME + ADMIN_PASSWORD env vars
```
There are no tests, lint or CI yet (Stage 1 of the plan adds them), so don't invent `npm test` or `npm run lint` until they exist.
The schema is applied by hand: `psql -f database/schema.sql` (migrations come in Stage 3).
The package is ESM (`"type": "module"`, `"module": "nodenext"`), so relative imports end in `.js`. Don't add `ts-node`: its ESM loader doesn't resolve `.js` back to `.ts`.

## Env vars (`backend/.env`, gitignored)
`PORT`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SSL` (`true` for Render/managed Postgres), `JWT_SECRET` (the server throws at import if it's missing). `ADMIN_USERNAME`/`ADMIN_PASSWORD` are only for `npm run seed`. Never print or commit `.env`.

## Direction (decided 2026-12-02)
The backend and DB are being brought to the standard of the owner's UrConnection project (`d:\urconnection`).
**[docs/MASTER_PLAN.md](docs/MASTER_PLAN.md) is the plan**: stages 0–9, one branch and PR each, with the owner's decisions (Q1–Q7).
Every finding has an ID in **[docs/CODE_AUDIT.md](docs/CODE_AUDIT.md)** (`B4`, `S1`, …); start there before changing behavior.
The owner's goal is also **learning**: explain the *why* of each new concept while implementing it. The original spec requires **raw SQL with `pg`, no ORM**.

## Where to look
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**: file map, request flow, API routes, DB schema, business rules, conventions and gotchas.
- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**: Render setup, deploy gotchas, seeding production, and the DB-hosting decision.
- **[docs/build-guide/](docs/build-guide/00-README.md)**: the 13-part learning guide to how the backend was built (a teaching record, not the spec).
- **[.agents/rules/](.agents/rules/)**: the owner's standing rules. [.agents/workflows/harmonysmiles.md](.agents/workflows/harmonysmiles.md) is the original assignment; where it disagrees with `docs/`, `docs/` wins.

## Key rules
- Layering: `routes/` → `validate(schema)` → `controllers/` → `services/` → SQL through `config/db.ts` (`query`, `withTransaction`). Controllers stay thin; SQL lives only in services.
- Only parameterized SQL (`$1`, `$2`). Never interpolate values. Build dynamic `WHERE` clauses from fixed fragments plus pushed params, as `listAppointmentsService` does.
- Only `error.middleware.ts` decides error status codes: throw `AppError(message, status)` for expected failures and plain `Error` for "can't happen" (500).
- Every route validates its input with a zod schema in `middlewares/validators/` through `validate()`. Schemas are `.strict()`. The API enforces every rule itself; the frontend's checks are only UX.
- Clinic-local time only via `utils/clinicTime.ts`. Never use `new Date()` "now" or the DB's `now()` for business rules.
- `appointment_date` is a `'YYYY-MM-DD'` **string** end to end (`db.ts` overrides pg's DATE parser). Never turn it into a JS `Date` for storage or comparison.
- The booking-conflict guard is the partial unique index `unique_active_appointment`. Catch it by constraint name and return 409.
- Keep the response shape `{ success, message?, data? }`: the frontend depends on it.

## Working conventions
- Base every new branch on **`origin/dev`** (`git fetch origin` first), named `stage-XX-name`, with its PR into `dev`. `main` is production. **Ask the owner before every push, and push only the stage branch itself, never `dev` or `main`.** The owner opens the PR and merges it into `dev`. `gh` isn't installed: after a push, give a prefilled compare link `https://github.com/Abdelrahman-Elshafey/HarmonySmiles/compare/dev...<branch>?expand=1`.
- `origin` = `Abdelrahman-Elshafey/HarmonySmiles` (the owner's, formerly `BoudiHamed`). `upstream` = `GiovannaMagistrati/HarmonySmiles` (a collaborator's repo, where the marketing-page `feat/*` branches live); never push there or open PRs against it; it and `main` stay untouched until the end of the plan.
- Commits are authored as **A.Elshafey** only. Never mention Claude or AI in commits or PRs: no `Co-Authored-By`, no "Generated with" line.
- Code style: single quotes in backend TS, `async`/`await`, short one-line English comments that explain *why*.
- After changes, run `npx tsc --noEmit` and `npm run build` in `backend/`.
- **Docs checklist for every stage**: tick the stage in MASTER_PLAN, mark the fixed items in CODE_AUDIT, and update ARCHITECTURE and this file when they change. Rewrite stale text; don't add notes on top of it.
