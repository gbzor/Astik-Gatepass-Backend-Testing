# Frontend gaps + Vercel readiness: design (2026-12-08)

## Why
The frontend team listed fields and uploads that its pages show but the API doesn't store. The system will be deployed for free on Vercel (frontend and backend as two projects) with Supabase. The backend must therefore work as short-lived serverless copies. Deployment itself is NOT part of this work.

## Decisions (by the user, 2026-12-08)
- Database files may be edited for this task. Mark the changes for the DB developer's review.
- **4 documents for everyone:** driversLicense, officialReceipt, schoolId, certificateOfRegistration. Approval needs all 4.
- **Sticker restriction = allowed days of the week**, set by the admin on approval. The gate refuses entry on other days (Asia/Manila). If not set, every day is allowed (older stickers).
- **HR Office** verifies faculty (backend messages change from "Security Office" to HR Office, for faculty verification only).
- Storage: **Supabase Storage, private bucket**, uploaded by the backend. A local-folder driver is used for development and tests.
- Shared state goes in **Postgres** (no Redis).
- Forgot password / Remember me: out of scope (backlog #5, #11).

## Approaches considered
- Files: Supabase Storage via the backend (chosen) / bytea in Postgres (fills 500 MB fast) / direct browser upload with signed URLs (the file is checked only after it is stored, so it's more complex).
- Shared state: Postgres tables (chosen, no new account) / Upstash Redis (another account and secret).

## Design
**Profile fields** (users columns, nullable): `program`, `year_level`, `department`, `faculty_position` (the API calls it `position`; the different column name avoids a clash with `admin_accounts.position`), `license_number`. Option lists live in constants.js and mirror the frontend's lists. Register: students must send program + yearLevel, faculty must send department + position, and the other role's fields are refused. `PATCH /users/me` can update the fields of the user's own role plus licenseNumber. An admin role change clears the old role's fields. `publicUser` returns the fields, including licenseNumber; publicUser only goes to the user themselves or to admins. The admin application view gains the applicant's contact number, program, year level, department, position and licence number.

**Documents:** table `application_documents` (application_id, type, storage_key, mime_type, size_bytes, uploaded_by, created_at, UNIQUE(application_id, type)).
- `PUT /api/sticker-applications/:id/documents/:type`: the request body is the raw file (any Content-Type), at most 4 MB. Only the applicant may upload, and only while the application is pending. The type is sniffed from the magic bytes: PDF, PNG or JPEG only. Storage key = `<applicationId>/<random uuid>`. Re-uploading replaces the old file, which is deleted after commit.
- `GET .../documents/:type`: the owner or an admin. Headers: attachment, nosniff, no-store, `Content-Security-Policy: default-src 'none'; sandbox`.
- Application responses gain `requirements: { driversLicense: {url, mimeType, sizeBytes, uploadedAt} | null, ... }`.
- Approval is refused with 409 if any of the 4 documents is missing (checked in the same UPDATE).

**Allowed days:** `campus_stickers.allowed_days SMALLINT[]` (ISO days 1–7). In the API: `allowedDays: ['mon',…]`, optional on approve, returned on applications. Checked in `entryCheck` (scan and entry). Exit is always allowed.

**Vercel readiness**
- `api/index.js` (exports the Express app after seeding) and `vercel.json` (rewrite everything to /api, maxDuration 300, a daily cron).
- `revoked_tokens` table: logout writes to it, and requireAuth reads it in parallel with the user lookup. The memory copy stays as a fast path for the rate limiter.
- `rate_limit_hits` table, plus a Postgres store for express-rate-limit (keys are SHA-256 hashed, so no IPs or emails are stored). The store is chosen with `RATE_LIMIT_STORE` (default: postgres in production, memory otherwise).
- Live map: while streams are open, each instance re-reads the counts every `PARKING_LIVE.pollMs`, and sends them only if they changed. Max stream length is under 300 s.
- `GET /api/internal/cron/daily`: requires `Authorization: Bearer CRON_SECRET` (timing-safe check), and is 404 when CRON_SECRET isn't set. It expires stickers, sends renewal reminders and prunes revoked tokens and rate-limit rows.
- `Cache-Control: no-store` on every /api response.
- DB: optional `DATABASE_CA_CERT` (Supabase CA) and `DB_POOL_MAX` (small on serverless).
- Production on Vercel refuses to start if STORAGE_DRIVER isn't supabase or CRON_SECRET is missing.

## Left to the builder
Exact limits and constant names, test layout, and the doc wording.
