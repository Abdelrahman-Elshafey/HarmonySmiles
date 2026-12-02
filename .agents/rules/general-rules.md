---
trigger: always_on
---

# Standing rules — HarmonySmiles backend + database

The owner's intended standards. The code doesn't meet all of them yet: [docs/CODE_AUDIT.md](../../docs/CODE_AUDIT.md) lists the gaps.

1. **Raw SQL with `pg`, no ORM.** Learning SQL deeply is a goal of the project. Use parameterized queries only (`$1`, `$2`); never concatenate values into SQL.
2. **Clean layering.** Routes → validators → controllers (HTTP only) → services (business logic + SQL). SOLID, small functions, descriptive names.
3. **Assume the client is compromised.** Every rule the frontend checks is enforced again by the API (zod validation, status transitions inside the SQL `WHERE`) and, where possible, by the database (`NOT NULL`, `CHECK`, unique indexes).
4. **Select explicit columns, not `*`**, in anything sent to a client. A private column added later must not leak into a response by accident.
5. **Atomic writes use `withTransaction`.** Map expected DB constraint violations to an `AppError` (409/400) by constraint name; never let them become a 500.
6. **Errors are JSON with meaningful status codes**, decided only in `error.middleware.ts`.
7. **Clinic time (`Europe/Zurich`) only through `utils/clinicTime.ts`.**
8. **Explain the *why*.** Short English comments on the reasons for non-obvious choices, and an explanation of each new concept when it's introduced.
9. **Schema changes go through migrations** (from Stage 3). Never edit a migration that has already run.
10. **No secrets in git.** Env vars are validated at startup (from Stage 2).
