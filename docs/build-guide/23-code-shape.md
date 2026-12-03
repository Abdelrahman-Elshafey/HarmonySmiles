# Part 23: Code Shape (Stage 9)

Nothing in this stage changes what the API does (except one small security fix in §5). It changes how the code is *shaped*, so the next change is harder to get wrong. Two choices were the owner's: controllers get their input through `handle(schema, controller)`, and the big appointment service is split in two without moving to a `modules/` layout.

## 1. The problem with `validate()` + casts

Until now, a route looked like this:
```ts
router.get('/appointments/:id', validate(appointmentIdParamSchema), getAppointmentById);
```
and the controller like this:
```ts
export const getAppointmentById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params as unknown as { id: number };   // "trust me"
    ...
  } catch (error) {
    next(error);
  }
};
```
Two weaknesses:
- **The cast.** `validate()` had checked and coerced `id` to a number, but TypeScript didn't know that, so every controller told it with `as unknown as { id: number }`. A cast is a promise the compiler can't check: change the schema, and the cast keeps compiling while lying. There were seven of them.
- **The try/catch.** Every controller caught errors only to pass them to `next()`. Express 4 needed that, because it ignored rejected promises. **Express 5 forwards a rejected promise to the error middleware by itself**, so all those blocks did nothing.

## 2. `handle(schema, controller)`

```ts
type RequestSchema = ZodType<{ body?: unknown; query?: unknown; params?: unknown }>;

export type Handler<S extends RequestSchema> =
  (input: z.output<S>, req: Request, res: Response) => Promise<void>;

export const handle =
  <S extends RequestSchema>(schema: S, fn: Handler<S>): RequestHandler =>
  async (req, res) => {
    const input = schema.parse({ body: req.body, query: req.query, params: req.params });
    await fn(input, req, res);
  };
```
Now a route reads `handle(appointmentIdParamSchema, getAppointmentById)`, and the controller:
```ts
export const getAppointmentById: Handler<typeof appointmentIdParamSchema> = async ({ params }, _req, res) => {
  const appointment = await getAppointmentByIdService(params.id);   // params.id: number, no cast
  res.status(200).json({ success: true, data: appointment });
};
```
What makes this work is **generics**: `S` is "whatever schema you pass", and `z.output<S>` is the type that schema *produces* after parsing. That's the output, not the input: `z.coerce.number()` turns `'7'` into `7`, and `.default(100)` fills a missing `limit`, so `output` is what the controller really receives.

Why this is safer, concretely:
- **The type comes from the same object that checks the data.** Change the schema, and the controller's type changes with it. If the controller no longer fits, it stops compiling.
- **A wrong pairing doesn't compile.** `handle(appointmentIdParamSchema, login)` is an error, because `login` expects `{ body: { username, password } }`. This was checked with a throwaway file during the stage.
- **No try/catch.** `parse()` throws a `ZodError` (→ 400), a service throws an `AppError` (→ its status), and Express 5 hands both to `errorMiddleware`. `handle.test.ts` proves all three paths on a tiny app.

A side effect: `validate()` used to *replace* `req.query` with the parsed version, and Express 5 makes `req.query` a getter, which needed an `Object.defineProperty` workaround. `handle()` never touches `req`, so the workaround is gone.

### It found a real mismatch straight away

The first compile after the switch failed:
```
Argument of type '{ …; email?: string | undefined; … }' is not assignable to parameter of type 'CreateAppointmentDTO'
```
The booking schema can produce `email: undefined` (an empty email becomes `undefined`), but the hand-written `CreateAppointmentDTO` said `email?: string`. With the project's `exactOptionalPropertyTypes` setting, "may be missing" and "may be `undefined`" are different things. The old `validate()` + untyped `req.body` had hidden this for months. The fix is not another cast, but deriving the type from the schema:
```ts
export type CreateAppointmentDTO = z.output<typeof createAppointmentSchema>['body'];
```

## 3. Say it once: types from lists (D2, D3)

The status list existed twice: `ALLOWED_APPOINTMENT_STATUSES` (used by the validator) and a hand-written `AppointmentStatus` union type. Add a status to one and forget the other, and they disagree silently. Now:
```ts
export const ALLOWED_APPOINTMENT_STATUSES = ['Pending', 'Confirmed', 'Cancelled', 'Completed', 'NoShow'] as const;
export type AppointmentStatus = (typeof ALLOWED_APPOINTMENT_STATUSES)[number];
```
`as const` makes TypeScript keep the exact strings (not just `string[]`), and `[number]` means "the type of any element", so the union is built from the list. The date-range presets (`DATE_RANGE_PRESETS`) work the same way, and the validator's `z.enum(...)` uses the same list.

Three DTO types nobody used were deleted (one was even wrong: it had `age` where the table has `birth_year`). Dead types aren't harmless: the next person assumes they describe something real.

## 4. One factory, four controllers

Confirm, cancel, complete and no-show differed only in the action name and the message, so a small **factory** builds them:
```ts
const statusAction = (action: StatusAction, message: string): Handler<typeof appointmentIdParamSchema> =>
  async ({ params }, req, res) => {
    const appointment = await changeAppointmentStatus(params.id, action, actorOf(req));
    res.status(200).json({ success: true, message, data: appointment });
  };

export const confirmAppointment = statusAction('confirm', 'Appointment confirmed');
```
A function that returns a function: the same idea as `limitRequests()` in Part 19 and `handle()` itself.

## 5. Escaping `LIKE` wildcards (S10)

In `LIKE`/`ILIKE`, `%` means "any characters" and `_` "any one character". The admin search did `ILIKE '%' || search || '%'`, so searching for `%` matched **every** patient. The test was written first and failed (2 rows instead of 0), then the fix:
```ts
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
```
Backslash is LIKE's default escape character, so `\%` means "a real percent sign". The backslash itself is escaped *first*, or a user's `\` could escape the wildcard we add. Note what this is *not*: it isn't about SQL injection. The value was always a parameter (`$1`), which makes injection impossible. Escaping wildcards is about *meaning*: the user's text should match as typed.

## 6. Splitting the service (D5)

`appointment.service.ts` had grown to ~310 lines doing two jobs for two audiences. It's now:
- `booking.service.ts`: the **public** side (the booking transaction, the per-phone cap, free slots).
- `appointmentAdmin.service.ts`: the **admin** side (the end-of-day sweep, lists, the status-transition table, delete).

The cut follows *who calls it*, so each file changes for one kind of reason. The full `modules/` layout (each feature with its own routes, controller, service and validator, as in UrConnection) was considered and not chosen: it would have moved every file for a codebase this size. The split was done with `git mv`, so `git log --follow` still shows the admin file's history.

**Takeaway:** good code shape means each fact lives in one place (a type derived from its list, an input type derived from its schema) and the compiler checks the connections between them. Every cast you delete is a place the compiler can check again.
