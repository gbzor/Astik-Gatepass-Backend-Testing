# Database contract (for the database developer)

The backend reads and writes data only through `src/db/index.js`, and only the files in
`src/services/` call it (controllers go through a service). That file talks to **PostgreSQL**
(Supabase or Neon) through the `pg` connection pool. The tables are defined in `src/db/schema.sql`.
To add a feature, add its functions to `src/db/index.js` (and its tables to `schema.sql`) and
document them here. Nothing else in the backend needs to change.

**Rules**

1. Keep every function name, its parameters and its return shape. Functions are `async`.
2. Return plain objects with the **camelCase** field names below. Map `snake_case` columns (like `toUser()` does).
3. Return `null` when a single row isn't found.
4. Parameterized queries only (`$1`, `$2`...). Never build SQL by joining strings with user input.
   Dynamic column names must come from a fixed whitelist (see `UPDATABLE` in `db/index.js`).
5. Multi-step writes go in a transaction (`BEGIN` / `COMMIT` / `ROLLBACK` with `pool.connect()`; see `users.create`).
6. Map Postgres error `23505` (duplicate) to `HttpError(409, ...)`. Never leak raw database errors to the client.
   When a delete is blocked because other rows still point at it, Postgres 17 and older report `23503`
   but Postgres 18 reports `23001`. Always check both (`PG_STILL_REFERENCED` in `constants.js`), in code and in tests.
7. Keep this file plain data access: query in, plain object out. No `req`/`res` and no business rules
   (for example "only admins can approve" belongs in a service). Data rules that protect integrity
   (`UNIQUE`, `FOREIGN KEY`, `CHECK`, `NOT NULL`) belong in `schema.sql`.
8. Only files in `src/services/` import this file. `test/layers.test.js` fails if anything else does.
9. Store connection details in `.env` (`DATABASE_URL`), never in code. Tests use a separate, empty
   `TEST_DATABASE_URL`, because they erase all tables.
10. Run `npm test` before opening a pull request.

### Adding a new table's functions

1. Add the table to `src/db/schema.sql`, after the tables it references.
2. Add its functions to `src/db/index.js`, grouped under one object (like `users`).
3. Document the functions and return shapes in this file.
4. Tell the test owner, who must add the new table to the `TRUNCATE` list in `test/auth.test.js`.
5. Don't rename existing tables or columns without telling the people whose services use them.

Hosting: free **Neon** or **Supabase** (Postgres), no card required. Check the current free-tier limits.

## Table: users

| Field | Type | Notes |
|---|---|---|
| id | uuid PK | |
| role | enum `student`, `faculty`, `admin`, `guard` | A guard scans sticker QR codes at the gates. Guards are created by an admin, never get an `admin_accounts` row, and don't own vehicles or apply for stickers (the API enforces that; the database does not) |
| status | enum `active`, `disabled` | Only `active` can sign in |
| firstName, lastName | varchar(60) | |
| email | varchar(254) **unique** | Stored lowercase |
| schoolId | varchar(20) **unique** | Student ID or Employee ID, stored uppercase |
| passwordHash | text | bcrypt hash. Never return it from the API |
| contactNumber | varchar(13), nullable | Philippine mobile in the format `+639XXXXXXXXX`. Agreed with the SMS developer. Sent only to the user themselves and to admins (`publicUser` is a whitelist) |
| roleVerifiedAt | timestamptz, nullable (`role_verified_at`) | When an admin confirmed the role chosen at sign-up. Students and faculty share one email domain, so a `faculty` row with `NULL` here can't get a sticker (the API enforces it). Admin-created accounts (guards) are confirmed at creation |
| roleVerifiedBy | uuid, nullable (`role_verified_by`) | The admin who confirmed it. References `users(id)` `ON DELETE SET NULL` |
| program, yearLevel | varchar(20), varchar(10), nullable (`program`, `year_level`) | **Added 2026-12-08.** Students only; required at sign-up by the API (lists in constants.js) |
| department, position | varchar(80), varchar(40), nullable (`department`, `faculty_position`) | **Added 2026-12-08.** Faculty only; required at sign-up by the API. The column is `faculty_position` so it isn't confused with `admin_accounts.position` |
| licenseNumber | varchar(20), nullable (`license_number`) | **Added 2026-12-08.** Driver's licence, uppercase `[A-Z0-9-]{5,20}`. Personal data: only the user and admins see it |
| createdAt, updatedAt | timestamptz | |

## Functions in `src/db/index.js`

| Function | Returns |
|---|---|
| `users.findById(id)` | user or `null` |
| `users.findByEmail(email)` | user or `null` (case-insensitive) |
| `users.findBySchoolId(schoolId)` | user or `null` (case-insensitive) |
| `users.create(data)` | the new user, with `id`, `createdAt`, `updatedAt` filled in |
| `users.update(id, patch)` | the updated user, or `null` if not found. `roleVerifiedAt` and `roleVerifiedBy` can be patched too |

## Table: vehicles

| Field | Type | Notes |
|---|---|---|
| id | uuid PK | |
| ownerId | uuid FK to `users` | Never changes after creation |
| plateNumber | varchar(15) **unique** | Stored uppercase, 3-15 characters of A-Z, 0-9, space, dash |
| type | enum `car`, `motorcycle`, `tricycle`, `van`, `other` | |
| make, model, color | varchar, nullable | |
| isActive | boolean, default `true` | `false` = deactivated (kept for sticker and parking history) |
| createdAt, updatedAt | timestamptz | |

## Functions: vehicles

| Function | Returns |
|---|---|
| `vehicles.findById(id)` | vehicle or `null` |
| `vehicles.findByPlateNumber(plateNumber)` | vehicle or `null` (case-insensitive) |
| `vehicles.listByOwner(ownerId)` | array of vehicles (active and deactivated), newest first |
| `vehicles.create(data)` | the new vehicle; duplicate plate throws `HttpError(409)` |
| `vehicles.update(id, patch)` | the updated vehicle or `null`; patch may hold `plateNumber, type, make, model, color, isActive` |
| `vehicles.remove(id)` | `true` if deleted, `false` if not found; if stickers or parking records exist it throws `HttpError(409)` (deactivate instead) |

## Table: campus_stickers (sticker applications)

The API queries this table directly (`src/services/stickers.service.js`). **Do not rename** these
columns without telling the API developer: `id, vehicle_id, applicant_id, status, sticker_number,
expires_at, reviewed_by, reviewed_at, rejection_reason, created_at, updated_at`.

| Column | Notes |
|---|---|
| status | `pending`, `approved`, `rejected` or `expired` |
| sticker_number | unique; required when `approved`; assigned automatically if left `NULL` on approval |
| expires_at | required when `approved`; must be after `created_at` |
| reviewed_by | `admin_accounts.user_id`; set for every status except `pending` |
| rejection_reason | required when `rejected` |

**Status flow:** `pending` to `approved` to `expired`, or `pending` to `rejected`. Approved, rejected and
expired applications never change again (the service only updates `pending` ones). A rejected or expired
vehicle can apply again.

**Rules the database enforces (the API relies on them):**

| Rule | Constraint | API reaction |
|---|---|---|
| One pending or approved application per vehicle | `uq_stickers_one_open_per_vehicle` | `23505` to 409 |
| Reviewer fields match the status | `stickers_review_matches_status` | |
| Approved needs a number and an expiry date | `stickers_approved_complete` | |
| Rejected needs a reason | `stickers_rejected_has_reason` | |
| Sticker number is unique | `UNIQUE (sticker_number)` | `23505` to 409 |
| Only an admin account can review | `reviewed_by` references `admin_accounts` (every admin needs a row there; `users.create` adds it) | `23503` to 403 |
| The applicant owns the vehicle | `stickers_vehicle_owner_fk` | |

Inactive vehicles (`vehicles.is_active = false`) can't apply or be approved. That check is in the service.

### Expiry

An approved sticker past `expires_at` used to stay `approved` and block the owner from reapplying (an
index can't use `now()`). Now `expired` is a real status:

- `SELECT expire_stickers();` turns every approved sticker past its date into `expired` and returns how
  many it changed. It is safe to run at any time. **Call it from a scheduled job**, for example once at
  server start and then every hour, so lists and the status filter show the right status.
- Even without that job, saving a **new** application first expires that vehicle's lapsed sticker
  (a `BEFORE INSERT` trigger), so the owner can reapply immediately.
- Status `expired` needs adding to `STICKER_STATUSES` in `src/config/constants.js` so the API accepts it as a filter.

### Approval history: `sticker_application_history`

Insert-only audit trail (updates and deletes are refused). Triggers fill it automatically, so the API
needs no changes.

| Column | Notes |
|---|---|
| id | uuid PK |
| application_id | references `campus_stickers(id)`; indexed with `changed_at` |
| from_status | `NULL` for a brand new application |
| to_status | the new status |
| changed_by | `admin_accounts.user_id`; `NULL` for the applicant's own submit and for automatic expiry |
| reason | the rejection reason when rejected |
| changed_at | timestamptz, default `now()` |

Read it with `SELECT * FROM sticker_application_history WHERE application_id = $1 ORDER BY changed_at`.

### Sticker numbers

Approve with `sticker_number = NULL` and the database assigns the next number like `2026-0001`. The count
restarts every year (campus year, Asia/Manila). `next_sticker_number()` keeps one counter row per year in
`sticker_number_counters` and locks it while it counts, so concurrent approvals can never receive the same
number. Numbers already used by hand-typed stickers are skipped. A number typed by an admin is still accepted.
To use this, the API must allow the number to be omitted and pass `NULL`.

## Table: parking_areas

The API queries this table directly (`src/services/parking.service.js`).

| Column | Notes |
|---|---|
| id | uuid PK |
| name | varchar(80), unique ignoring case, not blank |
| latitude, longitude | numeric(9,6); -90 to 90 and -180 to 180 |
| capacity | integer above 0 |
| is_active | boolean, default `true` |
| description | varchar(500), **optional** (`NULL` allowed), never blank when set; at most **500** characters |
| created_at, updated_at | timestamptz |

`description` was added with `ADD COLUMN IF NOT EXISTS`, so existing databases keep their rows and get the
column when `schema.sql` is run again. A description longer than 500 characters is refused by Postgres
(`22001`), so the API validates the length first. The limit lives in `constants.js` as
`PARKING_AREA_DESCRIPTION_MAX_LENGTH` (500).

## Table: gates

The 3 campus entrances. These are real campus data, not sample data: `schema.sql` inserts them (safe to
re-run) and they match `CAMPUS_GATES` in `constants.js`.

| Column | Notes |
|---|---|
| id | uuid PK |
| code | `'1'`, `'2'` or `'3'`, unique |
| name | varchar(60), not blank (`Gate 1 (Main Gate)`, `Gate 2`, `Gate 3`) |
| street | varchar(100), optional |
| latitude, longitude | numeric(9,6); -90 to 90 and -180 to 180 |
| is_active | boolean, default `true` |
| created_at, updated_at | timestamptz |

## parking_records: gate columns

`entry_gate_id` and `exit_gate_id` are optional (`NULL` for old rows and for API calls that don't send a
gate) and reference `gates(id)` with `ON DELETE RESTRICT`. `exit_gate_id` can only be set when `exited_at`
is set (`records_exit_gate_needs_exit`). `entry_gate_id` is indexed for "cars per gate" reports. A gate
that records point at can't be deleted.

## Table: notification_history

Every email and SMS the system sends, written by `src/services/notifications.service.js` (it queries the
table directly; there are no `db/index.js` functions for it). Before, that service created the table itself
at runtime; now `schema.sql` creates it (section 7), with the same columns, so an existing table is kept.

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | Made by the API (`randomUUID()`) |
| recipient | varchar(255) | Email address or `+639…` number |
| channel | varchar(10) | `email` or `sms` (CHECK) |
| status | varchar(10) | `pending`, `sent` or `failed` (CHECK) |
| subject, message | varchar(255), text | |
| deduplication_key | varchar(255), nullable | Same key within 5 minutes = not sent again (indexed with `created_at`) |
| attempts | integer ≥ 0 | |
| error | text, nullable | Provider error, with emails and phone numbers masked |
| created_at, sent_at, failed_at | timestamptz | `created_at` is indexed (newest-first lists) |

## Added 2026-12-08 (please review: written by the API developer with the user's permission)

| Table / column | Purpose |
|---|---|
| `campus_stickers.allowed_days` smallint[] | Sticker restriction: ISO weekdays (1 = Mon … 7 = Sun) the sticker may enter; `NULL` = every day. Checked at the gate |
| `application_documents` | One uploaded file per (application, type): `drivers_license`, `official_receipt`, `school_id`, `certificate_of_registration`. `storage_key` is the file's random name in storage (private Supabase bucket, or a local folder in development). PDF/JPEG/PNG, ≤ 4 MB. Used by `services/documents.service.js` |
| `revoked_tokens` | Signed-out login tokens (`jti`, `expires_at`), so logout works on every Vercel server copy. Old rows deleted daily |
| `rate_limit_hits` (UNLOGGED) | Rate-limit counters shared by all server copies. `key` is a SHA-256 hash (no IPs or emails stored). Old rows deleted daily |

## Added 2026-12-12: Supabase lockdown (please review: written by the full-stack tester with the user's permission)

Supabase also publishes every `public` table through its own REST API (PostgREST), which anyone holding
the public `anon` key can call. This app never uses that API: only the backend talks to Postgres, as the
database owner. So section 11 of `schema.sql` (always the **last** section) does two things on each migrate:

- turns on **Row Level Security** for every table in `public`, with no policies. Nobody but the owner can read or write a row;
- if the Supabase roles `anon` and `authenticated` exist, **revokes** all their rights on tables, sequences
  and functions, now and for tables created later. On a plain Postgres (your PC, tests) these roles don't exist and this part is skipped.

The backend connects as the owner, so it is not affected. Checked on a test database with both roles:
13/13 tables had RLS, `anon` SELECT and `authenticated` INSERT were refused, and the owner could still read.
A new table added to `schema.sql` must go **above** section 11 so the lockdown covers it.

## Other tables (created in `src/db/schema.sql`, functions still to come)

`admin_accounts` (one row per admin user; created automatically by `users.create` for role `admin`),
`parking_records`. Relationships and rules are documented inside `schema.sql`.

## Setup

1. Put your connection string in `.env` as `DATABASE_URL=...` (never commit it).
2. Build the tables with `npm run db:migrate` (or paste `src/db/schema.sql` into the Supabase/Neon SQL editor).
   It is safe to run again later: it upgrades an existing database without deleting data.
3. `npm test` uses `TEST_DATABASE_URL`, a separate empty database, never `DATABASE_URL`. It runs
   `schema.sql` there and **erases every table** before each run, so it can be repeated.
4. Optional sample data for development: `npm run db:sample`. See `docs/DATABASE_STRUCTURE.md` for the
   diagram, every table and the SQL files.

## SSL note

`src/db/index.js` connects with `ssl: { rejectUnauthorized: true }` (hosted databases only; local
ones skip SSL). This works with Neon. Supabase signs its certificate with its own authority, so set
`DATABASE_CA_CERT` to the certificate text from Supabase (Database settings → SSL configuration → Download
certificate). It is passed as `ssl.ca`. Never set `rejectUnauthorized` to `false`.

Pool size: `DB_POOL_MAX` (default 10). On Vercel use about `3`, because every server copy opens its own pool.
Use Supabase's **transaction pooler** connection string (port 6543) there.

## Starting over (development only)

`src/db/reset.sql` drops every table. Run it, then `schema.sql`, only on a throwaway database.
