# Astik Gate Pass API

Base URL (local): `http://localhost:3000/api`

## How the frontend calls it

- Send and receive **JSON**. Add `Content-Type: application/json` on POST/PATCH.
- Login uses an **HttpOnly cookie** (`gp_session`). The browser stores and sends it automatically,
  but only if every `fetch` includes `credentials: 'include'`:
  ```js
  const res = await fetch('http://localhost:3000/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) showError(data.error.message);
  ```
- The frontend never sees or stores the token. Call `GET /auth/me` on page load to know who is signed in.
- **Deployed (Vercel):** the frontend calls `/api/...` on its **own** address and Vercel forwards it to the
  backend (a rewrite in the frontend's `vercel.json`). The browser then sees one site, so the `SameSite=strict`
  cookie works and no CORS is needed. See *Deploying* in the README.
- Every API response has `Cache-Control: no-store`.

## Errors

Every error has the same shape:
```json
{ "error": { "message": "Incorrect email or password." } }
```
Validation errors (400) also list the fields to highlight:
```json
{ "error": { "message": "Please check the highlighted fields.",
             "fields": [{ "field": "email", "message": "Use your school email (@adnu.edu.ph)." }] } }
```

| Code | Meaning |
|---|---|
| 200 / 201 / 204 | OK / Created / OK with no body |
| 400 | Invalid input |
| 401 | Not signed in, or wrong email/password |
| 403 | Signed in but not allowed (wrong role, disabled account) |
| 404 | Not found |
| 409 | Conflict: already exists (email, ID number, plate number, sticker number), the record is in use, or it was already reviewed |
| 429 | Too many requests. Wait and try again (see "Rate limits" below) |
| 500 | Server error (details are only in the server log) |

### Rate limits
Everyone on the campus Wi-Fi shares one public IP address, so limits are counted **per account** wherever possible:

| What | Limit (per 15 minutes) | Counted per |
|---|---|---|
| Requests while signed in | 300 | account |
| Requests while not signed in (login pages, the `/auth/me` check on page load) | 1500 | IP address |
| **Failed** sign-ins / sign-ups for one email | 10 | IP address + email |
| **Failed** sign-ins / sign-ups for any email | 100 | IP address |
| Opening the live map stream (`GET /parking/live`) | 120 | account (not counted in the general limit) |
| Gate scans, entries and exits (`POST /parking/scan`, `/entry`, `/exit`) by a guard or admin | 1200 | account (not counted in the general limit, so a busy gate isn't blocked) |

A `429` response says how long to wait in its `RateLimit` header. Successful sign-ins never count.

---

## Public

### `GET /health`
Checks the server and its database connection.
→ `200 { "status": "ok", "database": "ok", "time": "2026-11-04T..." }`
→ `503 { "status": "degraded", "database": "unreachable", ... }` if the database is down.

## Authentication

Sign-in and sign-up allow **10 failed attempts per 15 minutes for one email** from one IP, and 100 failed
attempts for all emails together (then `429`). Successful sign-ins don't count, so students sharing the campus
Wi-Fi aren't locked out by someone else's typos.

### `POST /auth/register`
Creates a **student** or **faculty** account. Admin accounts can't be created here.
```json
{
  "role": "student",
  "firstName": "Juan",
  "lastName": "Dela Cruz",
  "email": "juan@gbox.adnu.edu.ph",
  "schoolId": "2023-12345",
  "contactNumber": "0917 123 4567",
  "program": "BSIT",
  "yearLevel": "2nd Year",
  "password": "Student-Pass-1!",
  "confirmPassword": "Student-Pass-1!"
}
```
**Role details (required, added 2026-12-08):**

| Role | Must send | Allowed values (`src/config/constants.js`) |
|---|---|---|
| `student` | `program`, `yearLevel` | `program`: `BSIT` · `yearLevel`: `1st Year`, `2nd Year`, `3rd Year`, `4th Year` |
| `faculty` | `department`, `position` | `department`: `College of Computer Studies` · `position`: `Instructor`, `Assistant Professor`, `Associate Professor`, `Professor` |

Sending the other role's fields (e.g. a student sending `position`) is a `400`. To offer more programs or
departments, add them to `PROGRAMS` / `DEPARTMENTS` in constants.js and to the frontend's dropdowns.

Rules: school email only (`@adnu.edu.ph` or a subdomain), password 8–72 characters with a letter, a number and a symbol.
`contactNumber` is **optional** (it can be added later with `PATCH /users/me`). It's needed to receive SMS
notifications. Any common Philippine mobile format works (`0917 123 4567`, `+63 917-123-4567`, `639171234567`);
it's saved as `+639171234567`.

→ `201 { "user": { ...user }, "message": "Account created. You can now sign in." }`
→ `409` if the email or ID number is already used.

**Faculty accounts start unconfirmed.** Students and faculty share the same email domain, so anyone could
choose "faculty". A new faculty account has `roleVerified: false` and its `message` says an admin must
confirm the role (the **HR Office** checks faculty IDs). Until an admin does (`PATCH /users/:id/verify-role`), it can sign in and register
vehicles but **can't apply for a sticker** (`403`), and an admin can't approve one for it. This keeps
students out of the faculty-only sections (A and E).

### `POST /auth/login`
Login page for **students and faculty only**. Admins and gate guards are refused here (`401`, the same
answer as a wrong password, so the page doesn't reveal which accounts exist).
```json
{ "email": "juan@gbox.adnu.edu.ph", "password": "Student-Pass-1!" }
```
→ `200 { "user": { ...user } }` and sets the session cookie.

### `POST /auth/admin/login`
Staff login page. Same body and response as `/auth/login`. Only `admin` and `guard` accounts are accepted;
students and faculty get `401`. The frontend sends admins to `/admin/dashboard` and guards to `/gate`.

### `POST /auth/logout`
Signs out: the session token stops working at once (even a copy of it, on every server copy: the signed-out
token is saved in the database), and the cookie is cleared.
Other devices the user is signed in on stay signed in. → `204`

### `GET /auth/me` 🔒
Returns the signed-in user. → `200 { "user": { ...user } }`, or `401` if not signed in.

### The `user` object
```json
{
  "id": "2f1c...uuid",
  "role": "student",
  "status": "active",
  "firstName": "Juan",
  "lastName": "Dela Cruz",
  "fullName": "Juan Dela Cruz",
  "email": "juan@gbox.adnu.edu.ph",
  "schoolId": "2023-12345",
  "contactNumber": "+639171234567",
  "program": "BSIT",
  "yearLevel": "2nd Year",
  "department": null,
  "position": null,
  "licenseNumber": "N01-23-456789",
  "roleVerified": true,
  "createdAt": "2026-11-04T..."
}
```
`contactNumber` is `null` when the user hasn't added one. Only the user themselves and admins ever see it.
The same goes for `licenseNumber` (the driver's licence, personal data). `program`/`yearLevel` are filled for
students, `department`/`position` for faculty; the others are `null`.
`roleVerified` is `false` only for a faculty account an admin hasn't confirmed yet (students, guards and
admins are always `true`). Show a "waiting for confirmation" note to such users.

---

## Lists: paging, sorting and search

Admin lists (`GET /users`, `GET /vehicles`, `GET /sticker-applications`) accept these query parameters:

| Parameter | Default | Notes |
|---|---|---|
| `page` | `1` | Page number |
| `limit` | `20` | Rows per page, at most `100` |
| `sort` | `createdAt` | See each endpoint for allowed values |
| `order` | `desc` | `asc` or `desc` |
| `q` | none | Search text, up to 100 characters (letters, numbers, spaces, `@ . ' _ -`) |
| `from` | none | Created on or after this day, e.g. `2026-08-01` (campus time, UTC+8) |
| `to` | none | Created on or before this day, e.g. `2026-08-31`. Must not be before `from`; range at most 1830 days |

Every list response includes:
```json
"pagination": { "page": 1, "limit": 20, "total": 57, "totalPages": 3 }
```
Example: `fetch(`${api}/users?role=student&q=${encodeURIComponent(search)}&page=2`, { credentials: 'include' })`

---

## Users

### `PATCH /users/me` 🔒 any signed-in user
Edits your own name, mobile number, driver's licence number and your role's details. Send only the fields
that change. Email, ID number, role and status can't be changed here.
```json
{ "firstName": "Juan", "lastName": "Dela Cruz", "contactNumber": "0917 123 4567",
  "yearLevel": "3rd Year", "licenseNumber": "N01-23-456789" }
```
- `licenseNumber`: 5–20 letters, numbers or hyphens (spaces removed, saved in capitals). `null` or `""` removes it.
  The vehicle form should send it here (it belongs to the driver, not the vehicle).
- Students may change `program`/`yearLevel`, faculty `department`/`position`. The other role's fields → `400`.
- `contactNumber`: Philippine mobile number, any common format; saved as `+639XXXXXXXXX`. Send `null` or `""` to
  remove it (then only emails are sent, no SMS). `400` with `field: "contactNumber"` if it isn't a PH mobile number.
→ `200 { "user": { ...user } }`

### `GET /users` 🔒 admin
User records. Filters: `role` (`student`, `faculty`, `admin`, `guard`), `status` (`active`, `disabled`),
`roleVerified` (`false` = faculty accounts waiting for an admin to confirm them), `q` (name, email or ID number).
Sort: `createdAt`, `lastName`, `firstName`, `email`, `schoolId`.
```
GET /users?role=faculty&status=active&q=mendoza&sort=lastName&order=asc
```
→ `200`
```json
{
  "users": [
    { "id": "…", "role": "faculty", "status": "active", "firstName": "Carla", "lastName": "Mendoza",
      "email": "cmendoza@adnu.edu.ph", "schoolId": "EMP-0100", "roleVerified": true, "createdAt": "…", "vehicleCount": 2 }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

### `GET /users/:id` 🔒 admin
One user with their vehicles. → `200 { "user": { ...user }, "vehicles": [ ...vehicle ] }`, or `404`.

### `PATCH /users/:id/status` 🔒 admin
Enables or disables a student or faculty account. A disabled user is signed out on their next request
and can't sign in again until re-enabled.
```json
{ "status": "disabled" }
```
→ `200 { "user": { ...user } }`
→ `400` for your own account, `403` for another admin account, `404` if the user doesn't exist.
Guard accounts are enabled and disabled the same way.

### `PATCH /users/:id/verify-role` 🔒 admin
Confirms the role a student or faculty member chose at sign-up, after the admin checked it (for example
their faculty ID at the Security Office). No body. Confirming twice changes nothing.
→ `200 { "user": { ...user, "roleVerified": true } }` → `403` for admin and guard accounts. → `404` if not found.

### `PATCH /users/:id/role` 🔒 admin
(Changing the role clears the old role's details, e.g. `department`/`position` when faculty becomes student;
the user fills in the new ones with `PATCH /users/me`.)

Corrects a wrong role, for example a student who signed up as faculty. The new role counts as confirmed.
```json
{ "role": "student" }
```
`role`: `student` or `faculty`. Stickers already approved stay approved; the section rule uses the new role
from the next gate entry.
→ `200 { "user": { ...user } }` → `400` for any other role. → `403` for admin and guard accounts. → `404` if not found.

### `POST /users/guards` 🔒 admin
Creates a **gate guard** account. Guards sign in on `/auth/admin/login`, scan stickers and record entries and
exits at the gates, and see the campus map. Nothing else (every admin list answers `403`).
```json
{
  "firstName": "Ramon",
  "lastName": "Bautista",
  "email": "ramon.bautista@agency.example.com",
  "employeeId": "GRD-0001",
  "contactNumber": "0917 555 0101",
  "password": "Guard-Pass-1!",
  "confirmPassword": "Guard-Pass-1!"
}
```
- `email`: **any** domain (security agency staff may not have a school email).
- `employeeId`: guard or employee ID, same rules as a school ID (saved in capitals, as the user's `schoolId`).
- `password`: same rules as sign-up. `contactNumber` is optional.

→ `201 { "user": { ...user, "role": "guard" } }` → `409` if the email or ID is already used.

---

## Vehicles

### `POST /vehicles` 🔒 student, faculty
Registers a vehicle to the signed-in user (the owner always comes from the session).
```json
{ "plateNumber": "ABC 1234", "type": "car", "make": "Toyota", "model": "Vios", "color": "White" }
```
- `type`: `car`, `motorcycle`, `tricycle`, `van` or `other`.
- `make`, `model`, `color` are optional.
- The plate is saved in capitals with single spaces (`abc  1234` → `ABC 1234`). 3–15 letters, numbers, spaces or hyphens.
- Up to 5 vehicles per user.

→ `201 { "vehicle": { ...vehicle } }`
→ `409` if the plate is already registered, or the user already has 5 vehicles.

### `GET /vehicles/mine` 🔒 student, faculty
Your own vehicles, newest first. → `200 { "vehicles": [ ...vehicle ] }`

### `GET /vehicles` 🔒 admin
All vehicles, with owner details. Filters: `type`, `ownerRole` (`student`, `faculty`), `ownerId`,
`isActive` (`true` or `false`), `q` (plate, make, model, color, owner name or ID number). Sort: `createdAt`, `plateNumber`, `type`, `make`.
→ `200 { "vehicles": [ ...vehicle with owner ], "pagination": { … } }`

### `GET /vehicles/:id` 🔒 owner or admin
→ `200 { "vehicle": { ...vehicle } }`. Admins also get `owner`.
→ `404` if it doesn't exist **or belongs to someone else** (so vehicle IDs can't be guessed).

### `PATCH /vehicles/:id` 🔒 owner or admin
Send only the fields that change. `null` or `""` clears `make`, `model` or `color`.
```json
{ "color": "Pearl White" }
```
→ `200 { "vehicle": { ...vehicle } }`
→ `409` if the new plate is taken, or the vehicle already has a sticker application (its plate is then locked).
→ `409` if the **owner** changes `type`, `make`, `model` or `color` while the vehicle has a pending or valid
sticker: the guard compares these with the real car at the gate. An admin can still change them (e.g. after a repaint).

### `DELETE /vehicles/:id` 🔒 owner or admin
→ `204`. → `409` if the vehicle has sticker or parking records (they're kept for the records).

### The `vehicle` object
```json
{
  "id": "9b06…uuid",
  "ownerId": "4cc0…uuid",
  "plateNumber": "ABC 1234",
  "type": "car",
  "make": "Toyota",
  "model": "Vios",
  "color": "White",
  "isActive": true,
  "createdAt": "2026-11-09T…",
  "updatedAt": "2026-11-09T…",
  "owner": { "id": "…", "firstName": "Ana", "lastName": "Reyes", "fullName": "Ana Reyes",
             "schoolId": "2023-00001", "email": "ana@gbox.adnu.edu.ph", "role": "student" }
}
```
`owner` is only included in admin views. `isActive: false` means the vehicle is deactivated: it stays
in the records but can't get a campus sticker (hide or disable its "Apply for sticker" button).

---

## Campus sticker applications

A student or faculty member applies for a sticker for one of their vehicles. An admin then approves it
(giving a sticker number and an expiry date) or rejects it (giving a reason).

| Status | Meaning | Can change to |
|---|---|---|
| `pending` | Waiting for an admin | `approved` or `rejected` |
| `approved` | Sticker issued (`stickerNumber`, `expiresAt` are set) | (final) |
| `rejected` | Refused (`rejectionReason` is set) | (final); the vehicle can be applied for again |

A vehicle can have only **one** `pending` or `approved` application at a time.

**Required documents (added 2026-12-08).** After applying, the applicant uploads **all four** documents.
An admin can't approve until they are all there:

| `type` (in the URL) | Document |
|---|---|
| `driversLicense` | Driver's license |
| `officialReceipt` | Official receipt (OR) |
| `schoolId` | School ID |
| `certificateOfRegistration` | Certificate of registration (COR) |

### `PUT /sticker-applications/:id/documents/:type` 🔒 the applicant
Uploads (or replaces) one document. **The request body is the file itself**, not JSON and not a form:
```js
await fetch(`/api/sticker-applications/${id}/documents/driversLicense`, {
  method: 'PUT', credentials: 'include', headers: { 'Content-Type': file.type }, body: file,
});
```
- PDF, JPG or PNG only, at most **4 MB**. The type is read from the file's contents, so a renamed file is refused.
  (Vercel refuses requests over 4.5 MB, so send one file per request; shrink big phone photos first.)
- Only while the application is `pending`. Uploading the same `type` again replaces the old file.

→ `201 { "document": { "type": "driversLicense", "url": "/api/sticker-applications/…/documents/driversLicense", "mimeType": "image/jpeg", "sizeBytes": 123456, "uploadedAt": "…" } }`
→ `400` empty or unknown type · `404` not yours · `409` already reviewed · `413` over 4 MB · `415` not a PDF/JPG/PNG.

### `GET /sticker-applications/:id/documents/:type` 🔒 the applicant or admin
Downloads one document (always as a file download, never shown inside the page). Use the `url` from
`requirements` in a normal link: `<a href={url}>Driver's License</a>`.
→ `200` the file · `404` not uploaded yet, or not yours.

### `GET /sticker-applications/counts` 🔒 admin
How many applications have each status, in **one** request (use it instead of four filtered list requests).
→ `200 { "counts": { "pending": 4, "approved": 20, "rejected": 2, "expired": 1, "total": 27 } }`

### `POST /sticker-applications` 🔒 student, faculty
Applies for a sticker for one of **your own active** vehicles. The applicant always comes from the session.
```json
{ "vehicleId": "9b06…uuid" }
```
→ `201 { "application": { ...application } }` with `status: "pending"`
→ `403` if you signed up as faculty and an admin hasn't confirmed your role yet.
→ `404` if the vehicle doesn't exist **or isn't yours**.
→ `409` if the vehicle already has a pending or approved application, or is deactivated.

### `GET /sticker-applications/mine` 🔒 student, faculty
Your own applications, newest first (up to 100). Optional filter: `status` (`pending`, `approved`, `rejected`, `expired`).
```
GET /sticker-applications/mine?status=pending
```
→ `200 { "applications": [ ...application ] }`

### `GET /sticker-applications` 🔒 admin
Every application, with applicant details. Paging, sorting and search work like the other admin lists.
Filters: `status`, `applicantRole` (`student`, `faculty`), `applicantId`, `vehicleId`,
`q` (plate number, sticker number, applicant name or ID number).
Sort: `createdAt`, `reviewedAt`, `status`, `plateNumber`, `stickerNumber`, `expiresAt`.
```
GET /sticker-applications?status=pending&sort=createdAt&order=asc
```
→ `200 { "applications": [ ...application with applicant ], "pagination": { … } }`

### `GET /sticker-applications/:id` 🔒 applicant or admin
→ `200 { "application": { ...application } }`. Admins also get `applicant` and `reviewedBy`.
→ `404` if it doesn't exist **or belongs to someone else**.

### `GET /sticker-applications/:id/qr` 🔒 applicant or admin
The sticker's **QR code** as a 512 × 512 PNG image, to print on the sticker. The guard scans it at the gate.
```html
<img src="/api/sticker-applications/…uuid/qr" alt="QR code for sticker 2026-0001">
```
- The code contains `ASTIK-STICKER:`, the sticker number and a **signature**
  (e.g. `ASTIK-STICKER:2026-0001.IpJFsaTTNOtZmXc41AvipA`): no names, plates or other personal data.
  The signature is made with `STICKER_QR_SECRET`, so a QR code printed with a guessed sticker number is
  refused at the gate. Stickers printed before signatures existed must be printed again.
- Sent with `Cache-Control: private, no-store`, so shared computers don't keep a copy.

→ `200` PNG image. → `409` if the sticker isn't approved, or has expired. → `404` if it doesn't exist **or belongs
to someone else**.

### `PATCH /sticker-applications/:id/approve` 🔒 admin
Approves a **pending** application and issues the sticker.
```json
{ "stickerNumber": "2026-0001", "expiresAt": "2027-06-30", "allowedDays": ["mon", "tue", "wed", "thu", "fri"] }
```
- `stickerNumber`: 1–20 letters, numbers or hyphens, saved in capitals. Must be unique.
- `allowedDays` (optional, the **sticker restriction**): days of the week the car may **enter** campus
  (`mon` … `sun`). Left out or `[]` = every day. The gate refuses entry on other days (Philippine time); exits are never blocked.
- `expiresAt` (optional): a date (`YYYY-MM-DD`, from `<input type="date">`), meaning the **end of that day, Philippine time**,
  or a full ISO date-time with a time zone (`2027-06-30T17:00:00+08:00`). Must be in the future and at most 730 days away.
  If omitted, defaults to **exactly 2 years** upon approval.

→ `200 { "application": { ...application } }` with `status: "approved"`
→ `409` if it was already reviewed (approved, rejected or expired), the sticker number is taken, the vehicle was
deactivated, or **not all four documents are uploaded**.

> **Expiry:** an approved sticker becomes `status: "expired"` once `expiresAt` passes. On a normal server this is
> checked at start-up and every hour; on Vercel a daily cron job does it. The gate always checks `expiresAt` itself,
> and the database also expires it right before the vehicle applies again, so the owner can reapply straight away.
> Admins never set `expired` themselves.
→ `409` if the applicant signed up as faculty and the role isn't confirmed yet (`PATCH /users/:id/verify-role` first).

### `PATCH /sticker-applications/:id/reject` 🔒 admin
Rejects a **pending** application. The reason is shown to the applicant, so write it for them.
```json
{ "reason": "The OR/CR photo is unreadable. Please apply again." }
```
- `reason`: 3–500 characters. Line breaks are allowed.

→ `200 { "application": { ...application } }` with `status: "rejected"`
→ `409` if it was already approved or rejected.

### `POST /sticker-applications/reminders` 🔒 admin
Dispatches 3-month (~90 days) and 1-month (~30 days urgent) renewal reminder emails and SMS for approved stickers approaching expiration.
```json
{ "targetMonths": 3 }
```
- `targetMonths` (optional): filter reminders to only `3` or `1` month(s) remaining. Omit to process both windows.

→ `200 { "result": { "processed": 12, "sentCount": 2, "sent": [{ "id": "…uuid", "stickerNumber": "2026-0001", "applicantId": "…uuid", "monthsRemaining": 3 }] } }`

### The `application` object
```json
{
  "id": "5d2e…uuid",
  "status": "approved",
  "vehicleId": "9b06…uuid",
  "applicantId": "4cc0…uuid",
  "stickerNumber": "2026-0001",
  "expiresAt": "2027-06-30T15:59:59.999Z",
  "rejectionReason": null,
  "reviewedAt": "2026-11-15T…",
  "allowedDays": ["mon", "tue", "wed", "thu", "fri"],
  "createdAt": "2026-11-15T…",
  "updatedAt": "2026-11-15T…",
  "vehicle": { "id": "9b06…uuid", "plateNumber": "ABC 1234", "type": "car", "make": "Toyota",
               "model": "Vios", "color": "White", "isActive": true },
  "requirements": {
    "driversLicense": { "url": "/api/sticker-applications/5d2e…/documents/driversLicense",
                        "mimeType": "application/pdf", "sizeBytes": 183221, "uploadedAt": "…" },
    "officialReceipt": null, "schoolId": { … }, "certificateOfRegistration": { … }
  },
  "applicant": { "id": "…", "firstName": "Ana", "lastName": "Reyes", "fullName": "Ana Reyes",
                 "schoolId": "2023-00001", "email": "ana@gbox.adnu.edu.ph", "role": "student", "roleVerified": true,
                 "contactNumber": "+639171234567", "program": "BSIT", "yearLevel": "3rd Year",
                 "department": null, "position": null, "licenseNumber": "N01-23-456789" },
  "reviewedBy": { "id": "…", "fullName": "System Admin" }
}
```
- `applicant` and `reviewedBy` are only included in admin views.
- `allowedDays` is `null` when the sticker is valid every day (or not approved yet).
- `requirements`: one entry per document type, `null` if not uploaded yet (the admin page's "Requirements" links).
- `stickerNumber` and `expiresAt` are `null` unless approved; `rejectionReason` is `null` unless rejected;
  `reviewedAt` is `null` while pending. Dates are in UTC: show them with
  `new Date(expiresAt).toLocaleDateString('en-PH')`.
- Show `rejectionReason` as **text** (`textContent`), never as HTML.

---

## Admin dashboard

Both routes are admin only (`401` signed out, `403` for students and faculty).
The record lists themselves are `GET /users`, `GET /vehicles` and `GET /sticker-applications` above.

### `GET /admin/dashboard` 🔒 admin
Every count the dashboard cards need, in one call. Every key is always present (zero if there are no rows).
→ `200`
```json
{
  "stats": {
    "users": {
      "total": 152, "newRecently": 9,
      "byRole": { "student": 120, "faculty": 31, "admin": 1, "guard": 3 },
      "byStatus": { "active": 150, "disabled": 2 },
      "awaitingRoleVerification": 2
    },
    "vehicles": {
      "total": 140, "active": 136, "deactivated": 4, "newRecently": 6,
      "byType": { "car": 90, "motorcycle": 45, "tricycle": 0, "van": 4, "other": 1 }
    },
    "stickerApplications": {
      "total": 130, "byStatus": { "pending": 12, "approved": 104, "rejected": 8, "expired": 6 },
      "validStickers": 104, "expiringSoon": 7, "expiredStickers": 6
    },
    "parking": { "activeAreas": 3, "totalCapacity": 250, "currentlyParked": 87, "availableSlots": 163 },
    "settings": { "newWithinDays": 7, "expiringWithinDays": 30 },
    "generatedAt": "2026-11-24T03:15:00.000Z"
  }
}
```
- `newRecently`: created in the last `settings.newWithinDays` days.
- `awaitingRoleVerification`: faculty accounts an admin still has to confirm (`GET /users?roleVerified=false`).
- `validStickers`: approved and not yet expired. `expiringSoon`: valid, but runs out within
  `settings.expiringWithinDays` days. `expiredStickers`: status `expired`, plus any approved sticker whose expiry date has passed but
  that the hourly check hasn't marked yet.

### `GET /admin/activities` 🔒 admin
Recent activity feed, newest first. Filters: `type`, `from`, `to`. Paging: `page`, `limit` (as in other lists).

| `type` | What happened | `actor` is | `recordId` is |
|---|---|---|---|
| `user_registered` | A student or faculty member signed up | that user | the user |
| `vehicle_registered` | A vehicle was added | the owner | the vehicle |
| `sticker_submitted` | A sticker application was sent | the applicant | the application |
| `sticker_approved` | An admin approved an application | the admin | the application |
| `sticker_rejected` | An admin rejected an application | the admin | the application |

```
GET /admin/activities?type=sticker_approved&from=2026-11-01&page=1&limit=10
```
→ `200`
```json
{
  "activities": [
    {
      "id": "sticker_approved:7c1e…", "type": "sticker_approved", "occurredAt": "2026-11-24T02:10:00.000Z",
      "recordId": "7c1e…",
      "actor": { "id": "…", "fullName": "Admin User", "role": "admin" },
      "applicant": { "id": "…", "fullName": "Ana Reyes" },
      "plateNumber": "ANA 001", "stickerNumber": "2026-0001"
    }
  ],
  "pagination": { "page": 1, "limit": 10, "total": 1, "totalPages": 1 }
}
```
- `applicant` is only filled for `sticker_approved` / `sticker_rejected`; otherwise `null`.
  `plateNumber` is `null` for `user_registered`; `stickerNumber` is only set when approved.
- Use `id` as the list key. Show names and plates as **text** (`textContent`), never as HTML.
- The feed is built from each record's own dates, so profile edits and vehicle edits are not listed.

### `GET /admin/guards` 🔒 admin
Every gate guard with what they recorded **today** (campus time, from midnight Asia/Manila), the gate of
their last scan, and whether they are **on duty** (recorded an entry or exit in the last
`GUARD_ACTIVE_WITHIN_MINUTES` = 60 minutes). Each entry/exit saves who recorded it
(`parking_records.entry_recorded_by` / `exit_recorded_by`).
Filters: `status` (`active`, `disabled`), `q` (name, email or employee ID), `page`, `limit`.
Active guards first, then the most recently active.
```json
{
  "summary": { "total": 4, "active": 4, "disabled": 0, "onDuty": 2, "entriesToday": 31, "exitsToday": 18,
               "dayStart": "2026-12-12T16:00:00.000Z", "activeWithinMinutes": 60 },
  "guards": [{
    "id": "…", "status": "active", "firstName": "Ramon", "lastName": "Bautista", "fullName": "Ramon Bautista",
    "email": "guard1@example.com", "employeeId": "GP-GUARD-01", "contactNumber": "+639170000006",
    "createdAt": "…", "entriesToday": 12, "exitsToday": 7, "lastActiveAt": "2026-12-13T08:10:00.000Z",
    "lastGate": { "code": "1", "name": "Gate 1 (Main Gate)" }, "onDuty": true
  }],
  "pagination": { "page": 1, "limit": 20, "total": 4, "totalPages": 1 }
}
```
→ `400` for a bad filter. → `403` for everyone but admins.

---

## Parking

Every parking route needs a signed-in user (`401` otherwise). Admin-only routes answer `403` to
students and faculty. Someone else's record, vehicle or history answers `404`, so IDs can't be guessed.

### Campus parking map

The live map of Ateneo de Naga University's parking sections. The frontend draws it with
**MapLibre GL JS** and **OpenFreeMap** tiles: free and open source, with **no API key, no account and no
billing** (Google Maps needs a billing account, so it isn't used).

| Section | Where | Who may park |
|---|---|---|
| **A** | Road strip south of the Alingal Building | Faculty only |
| **B** | West road beside the soccer field, and the road between the field and Alingal | Students |
| **C** | Parking lot and curved road beside Coko Cafe | Students |
| **D** | Parking lot by the Dolan, Phelan and Engineering buildings | Students |
| **E** | East road strip by the main gate | Faculty only |

Gates: **Gate 1 (Main Gate)** on Pedro Santos Street / Ateneo Avenue, **Gate 2** on Santa Cruz Street,
**Gate 3** on Queborac Street.

**How a parking area joins a section:** by its location. An area whose `latitude`/`longitude` is inside a
section's shape belongs to that section (no extra field to fill in). A section's capacity and counts are the
totals of its **active** areas. Sample areas to create (`POST /parking/areas`), one per section:

| Name | latitude | longitude | capacity |
|---|---|---|---|
| Section A Lot | 13.6315 | 123.18411 | 15 |
| Section B Lot | 13.63174 | 123.18452 | 25 |
| Section C Lot | 13.6313 | 123.18525 | 10 |
| Section D Lot | 13.6299 | 123.18412 | 25 |
| Section E Lot | 13.630408 | 123.185121 | 8 |

#### `GET /parking/map` 🔒 any signed-in user
Everything the map page needs in one call. Counts only: no plates or names, so every role may see it.
```json
{
  "map": {
    "styleUrl": "https://tiles.openfreemap.org/styles/liberty",
    "attribution": "© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors",
    "name": "Ateneo de Naga University",
    "center": [123.18456, 13.63095],
    "fitBounds": [[123.18308, 13.62913], [123.18604, 13.63277]],
    "lockBounds": [[123.1822, 13.6283], [123.1869, 13.6336]],
    "minZoom": 16.5, "maxZoom": 20, "allowRotation": false,
    "boundary": [[123.18604, 13.631261], "…"]
  },
  "sections": [
    {
      "code": "A", "name": "Section A", "description": "Road strip south of the Alingal Building",
      "allowedRoles": ["faculty"], "labelAt": [123.18411, 13.6315],
      "boundary": [[123.184006, 13.631645], "…"],
      "capacity": 15, "occupied": 12, "available": 3, "status": "almost_full",
      "areas": [{ "id": "…uuid", "name": "Section A Lot", "capacity": 15, "occupied": 12, "available": 3 }]
    }
  ],
  "gates": [{ "code": "1", "name": "Gate 1 (Main Gate)", "street": "Pedro Santos Street / Ateneo Avenue", "location": [123.185542, 13.630218] }],
  "updatedAt": "2026-12-02T08:15:00.000Z"
}
```
- **All coordinates are `[longitude, latitude]`** (GeoJSON and MapLibre order). `boundary` shapes are closed
  (first point = last point), ready for a GeoJSON `Polygon`.
- `status`: `available`, `almost_full` (80% or more taken), `full`, or `closed` (no active area).
  Suggested colours: green, amber, red, grey. **Always show the number too** ("3 of 15 free"), not colour alone.
- **Lock the map to the campus** with these settings:
  ```js
  const map = new maplibregl.Map({
    container: 'map', style: m.styleUrl, bounds: m.fitBounds,
    maxBounds: m.lockBounds, minZoom: m.minZoom, maxZoom: m.maxZoom,
    dragRotate: false, pitchWithRotate: false, touchPitch: false,
  });
  map.touchZoomRotate.disableRotation();
  ```
- Keep `attribution` visible on the map (required by OpenFreeMap / OpenStreetMap).
- Section names and descriptions are fixed text, but still show them with `textContent`.

#### `GET /parking/live` 🔒 any signed-in user
**Real-time updates** (Server-Sent Events). The map opens one connection and receives a `sections` event
straight away, then again whenever a vehicle enters or exits or an area changes (usually within a second).
```js
const live = new EventSource('/api/parking/live', { withCredentials: true });
live.addEventListener('sections', (e) => {
  const { sections, updatedAt } = JSON.parse(e.data); // same shape as the counts in GET /parking/map
  // update each section's colour and "x of y free" text, and show "Updated 10:42 AM"
});
```
- Each `sections` item has `code`, `capacity`, `occupied`, `available`, `status` and `areas` (no shapes:
  take those from `GET /parking/map` once).
- The browser reconnects by itself if the connection drops. Each connection is also closed after 15 minutes and
  reopened, so a signed-out or disabled account stops receiving updates.
- Use this instead of refreshing on a timer. Reconnecting is fine: the stream isn't counted in the general rate
  limit (it has its own: 120 opens per account per 15 minutes), so hosting proxies that cut long connections
  every ~30 seconds don't cause problems.
- → `401` not signed in. → `429` the same account already has 3 live maps open (close a tab). → `503` the server
  has too many live maps open (try again shortly).

### Parking areas

#### `GET /parking/areas` 🔒 any signed-in user
Parking areas with live availability, for the map and the area picker. Students and faculty only see
**active** areas; admins see all of them, or filter with `isActive=true|false`.
Other filters: `q` (area name). Sort: `name` (default, A to Z), `capacity`, `createdAt`. Paging as in other lists.
→ `200 { "areas": [ ...area ], "pagination": { … } }`

#### `GET /parking/areas/:id` 🔒 any signed-in user
→ `200 { "area": { ...area } }`. → `404` if it doesn't exist (or, for students and faculty, is deactivated).

#### `POST /parking/areas` 🔒 admin
```json
{ "name": "Main Gate Lot", "latitude": 13.6295, "longitude": 123.1945, "capacity": 120,
  "description": "Next to the library, 2 levels" }
```
- `name`: up to 80 characters, unique ignoring case (`main gate lot` = `Main Gate Lot`).
- `latitude` −90 to 90 and `longitude` −180 to 180, as **numbers**, rounded to 6 decimals.
- `capacity`: whole number, 1 to 5000.
- `description` (optional): up to 500 characters, e.g. `"Next to the library, 2 levels"`. Line breaks are
  allowed. Empty text or `null` means no description.

→ `201 { "area": { ...area } }` → `409` if the name is taken.

#### `PATCH /parking/areas/:id` 🔒 admin
Send only the fields that change (`name`, `latitude`, `longitude`, `capacity`, `description`).
Send `"description": null` (or `""`) to remove the description.
→ `200 { "area": { ...area } }`
→ `409` if the name is taken, or the new capacity is lower than the vehicles parked there now.

#### `PATCH /parking/areas/:id/deactivate` · `PATCH /parking/areas/:id/activate` 🔒 admin
No body. A deactivated area is hidden from students and faculty and refuses new entries.
→ `200 { "area": { ...area } }` → `409` when deactivating an area that still has parked vehicles.

#### The `area` object
```json
{
  "id": "…uuid", "name": "Main Gate Lot", "description": "Next to the library, 2 levels", "latitude": 13.6295, "longitude": 123.1945,
  "section": { "code": "A", "name": "Section A", "allowedRoles": ["faculty"] },
  "capacity": 120, "occupied": 87, "available": 33, "isActive": true,
  "createdAt": "2026-11-27T…", "updatedAt": "2026-11-27T…"
}
```
- `description` is `null` when the area has none. Show it as **text** (`textContent`), never as HTML.
- `section` is the map section the area is in (from its location), or `null` if it's outside every section.

### At the gate: scan, then entry or exit

**Guards and admins only** (`403` for students and faculty). The guard decides where each car parks;
drivers only see the live map. The flow:

1. The guard scans the sticker's QR code → `POST /parking/scan`. Nothing is saved yet.
2. The screen shows the car's plate, type, make, model and color. **The guard checks them against the
   real car**, then confirms the suggested section (one tap) or picks another from the list.
3. `POST /parking/entry` with the chosen area (or `POST /parking/exit` when the car is leaving).

Identify the vehicle by **exactly one** of:
- `qrCode`: the text read from the **sticker's QR code** (`ASTIK-STICKER:2026-0001.IpJFsaTTNOtZmXc41AvipA`).
  Its signature is checked: an unsigned or altered code gets `400`. A typed sticker number is **not**
  accepted (sticker numbers are easy to guess).
- `plateNumber`: typed by the guard after reading the real plate (e.g. when the QR code is damaged).
  Matched the way it is stored (`abc  1234` = `ABC 1234`).
- `vehicleId`: from a list (admins).

`gateCode` (`"1"`, `"2"` or `"3"`) is optional on all three routes: the gate the guard is at. It is saved
on the record (`entryGate`, `exitGate`) and makes the suggestion prefer the nearest section.
Gate 1 = Main Gate (Pedro Santos St / Ateneo Ave), Gate 2 = Santa Cruz St, Gate 3 = Queborac St.

#### `POST /parking/scan` 🔒 guard, admin
```json
{ "qrCode": "ASTIK-STICKER:2026-0001.IpJFsaTTNOtZmXc41AvipA", "gateCode": "1" }
```
→ `200`, with `action` telling the guard what to do:
```json
{
  "action": "enter",
  "vehicle": { "id": "…", "plateNumber": "ABC 1234", "type": "car", "make": "Toyota", "model": "Vios", "color": "White" },
  "owner": { "fullName": "Miguel Dela Cruz", "role": "faculty", "schoolId": "F-0101" },
  "sticker": { "stickerNumber": "2026-0001", "expiresAt": "2027-06-30T15:59:59.999Z" },
  "suggestedArea": { "id": "…", "name": "Section E Lot", "section": { "code": "E", … }, "capacity": 8,
                     "occupied": 2, "available": 6, "distanceFromGateMeters": 50 },
  "areas": [ …the suggested area first, then every other area this owner may use… ]
}
```
| `action` | Meaning | Also sent |
|---|---|---|
| `enter` | May come in. `suggestedArea`: has space, allowed for the owner's role, nearest to the gate | `areas` (best first) |
| `exit` | It is parked inside right now: record its exit | `record` (the open visit) |
| `refuse` | May not come in. `reason` says why (no valid sticker, old/replaced sticker, not an allowed day for this sticker, account disabled, faculty role not confirmed, every allowed area full) | `areas` when they are only full |

`areas` only lists **active** areas in sections the owner's role may use (A and E: faculty; B, C, D: students),
sorted: areas with space first, then nearest to the gate, then most free spaces. `distanceFromGateMeters` is
`null` without `gateCode`. The owner's email and phone number are never sent.
→ `400` invalid or forged QR code, or a gate not in use. → `404` vehicle not found.

#### `POST /parking/entry` 🔒 guard, admin
```json
{ "qrCode": "ASTIK-STICKER:2026-0001.IpJFsaTTNOtZmXc41AvipA", "parkingAreaId": "…uuid", "gateCode": "1" }
```
→ `201 { "record": { ...record } }` with `status: "parked"`, the sticker that was checked and `entryGate`.
Every rule is checked again here (the scan is only advice).

| Code | When |
|---|---|
| `400` | The QR code is not a valid, signed Astik Gate Pass code; the gate is not in use |
| `403` | The vehicle has **no valid campus sticker** (none approved, or expired). With `qrCode`: **that** sticker must be the valid one (an old, replaced sticker is refused) |
| `403` | The area is in a section the owner may not use: `"Section A is for faculty parking only."` |
| `403` | The owner signed up as faculty and an admin hasn't confirmed the role |
| `404` | Vehicle or parking area not found |
| `409` | Already parked; area full; area deactivated; vehicle deactivated; owner's account disabled |

Capacity is enforced even when several cars are recorded at the same moment.

#### `POST /parking/exit` 🔒 guard, admin
```json
{ "qrCode": "ASTIK-STICKER:2026-0001.IpJFsaTTNOtZmXc41AvipA", "gateCode": "3" }
```
→ `200 { "record": { ...record } }` with `status: "exited"` and `exitGate`. Works even if the sticker expired
while the car was parked. → `409` if the vehicle isn't parked. → `404` if not found.

### Records, current vehicles and history

All lists accept `status` (`parked` or `exited`), `parkingAreaId`, `from`, `to`, `sort`
(`enteredAt` default, `exitedAt`, `plateNumber`, `areaName`), `order`, `page` and `limit`.
`from`/`to` (campus dates) return visits where the vehicle was **on campus at any time in that range**.

#### `GET /parking/records` 🔒 admin
Every parking record. Extra filters: `vehicleId`, `userId`, `q` (plate, owner name, ID number or area name).
```
GET /parking/records?status=parked&parkingAreaId=…&from=2026-11-01&to=2026-11-30&page=1
```
→ `200 { "records": [ ...record ], "pagination": { … } }`

#### `GET /parking/records/:id` 🔒 admin, or the record's owner
→ `200 { "record": { ...record } }` → `404` if it doesn't exist or belongs to someone else.

#### `GET /parking/current` 🔒 admin
Vehicles on campus right now. Filters: `parkingAreaId`, `q`. → `200 { "records": [ … ], "pagination": { … } }`

#### `GET /parking/history/me` 🔒 any signed-in user
Your own parking history. → `200 { "records": [ … ], "pagination": { … } }`

#### `GET /parking/history/vehicle/:id` 🔒 admin, or the vehicle's owner
#### `GET /parking/history/user/:id` 🔒 admin, or that same user
→ `200 { "records": [ … ], "pagination": { … } }` → `404` if not found or not yours.

#### The `record` object
```json
{
  "id": "…uuid", "status": "parked", "enteredAt": "2026-11-27T00:15:00.000Z", "exitedAt": null,
  "durationMinutes": 42,
  "vehicle": { "id": "…", "plateNumber": "ABC 1234", "type": "car", "make": "Toyota", "model": "Vios", "color": "White" },
  "owner": { "id": "…", "firstName": "Ana", "lastName": "Reyes", "fullName": "Ana Reyes", "schoolId": "2023-00001", "role": "student" },
  "parkingArea": { "id": "…", "name": "Main Gate Lot" },
  "entryGate": { "code": "1", "name": "Gate 1 (Main Gate)" },
  "exitGate": null,
  "sticker": { "id": "…", "stickerNumber": "2026-0001", "expiresAt": "2027-06-30T15:59:59.999Z" }
}
```
`entryGate` / `exitGate` are `null` when no `gateCode` was sent (or the car hasn't left).
`durationMinutes` counts up to now while still parked. `sticker` is `null` only on old records saved
without one. The owner's email is never included. Show names and plates as **text**, never as HTML.

---

## Notifications & Admin Announcements

All notification routes require a signed-in **admin** (`401` if signed out, `403` for students and faculty).
Automated notifications are also triggered on sticker submission, approval, rejection, and 3-month / 1-month expiration reminders.

### `POST /notifications/announcements` 🔒 admin
Sends an announcement over email and/or SMS to all active members, a specific role category (`student` or `faculty`), or selected users.
```json
{
  "title": "Campus Gate 2 Maintenance",
  "message": "Gate 2 will be closed on Saturday from 8:00 AM to 12:00 PM. Please use the Main Gate.",
  "target": "student",
  "channels": ["email", "sms"]
}
```
To send to **selected users** only:
```json
{
  "title": "Sticker Pickup Reminder",
  "message": "Your campus sticker is ready at the Security Office.",
  "target": "selected",
  "userIds": ["11111111-1111-4111-8111-111111111111"],
  "channels": ["email"]
}
```
- `title`: 3–150 characters (no control characters).
- `message`: 5–2000 characters (line breaks allowed).
- `target`: `"all"` (default, active students & faculty), `"student"`, `"faculty"`, or `"selected"`.
- `userIds`: required (1–100 valid UUIDs) when `target` is `"selected"`; must be omitted otherwise.
- `channels`: array containing `"email"` and/or `"sms"` (defaults to both).

→ `202 Accepted`: the recipients were found and sending **continues in the background** (5 at a time).
Sending to hundreds of people takes longer than a browser waits, so the reply doesn't wait for it.
On Vercel, `src/utils/background.js` hands the job to `waitUntil` (from `@vercel/functions`), so the
server copy keeps running until the sending ends (up to `maxDuration`, 300 s) instead of stopping
when the reply is sent. Sticker submitted/approved/rejected emails and SMS use the same helper.
Each message's result shows up in `GET /notifications` (and `GET /notifications/stats`).
```json
{
  "announcement": {
    "announcementId": "…uuid",
    "status": "sending",
    "target": "student",
    "categoryLabel": "Student Announcement",
    "channels": ["email", "sms"],
    "totalRecipients": 120,
    "byCategory": { "student": 120, "faculty": 0 },
    "skippedUserIds": []
  }
}
```
Sending the same announcement again within 5 minutes skips people who already got it.
→ `400` on invalid fields, missing `userIds` for `"selected"`, or passing `userIds` for role-wide targets.
→ `404` if `target` is `"selected"` and none of the selected `userIds` match an active user.

### `GET /notifications` 🔒 admin
Lists tracked notification delivery history, newest first. It is kept in the database, so it survives a
server restart. Filters: `status` (`pending`, `sent`, `failed`), `channel` (`email`, `sms`), `recipient`
(part of the email or number, up to 254 characters). Paging: `page`, `limit`.
```
GET /notifications?status=failed&channel=sms&page=1&limit=20
```
→ `200 { "notifications": [ ...notification ], "pagination": { "page": 1, "limit": 20, "total": 3, "totalPages": 1 } }`

### `GET /notifications/stats` 🔒 admin
Returns delivery breakdown counts across statuses and channels.
→ `200`
```json
{
  "stats": {
    "total": 48,
    "byStatus": { "pending": 0, "sent": 45, "failed": 3 },
    "byChannel": { "email": 30, "sms": 18 }
  }
}
```

### `GET /notifications/:id` 🔒 admin
Returns a single notification history record by UUID.
→ `200 { "notification": { ...notification } }` → `404` if not found.

### `POST /notifications/:id/retry` 🔒 admin
Retries delivery for a previously `failed` notification.
→ `200 { "notification": { ...notification } }`
→ `400` if the notification is not in `failed` status. → `404` if not found.

#### The `notification` object
```json
{
  "id": "…uuid",
  "recipient": "juan@gbox.adnu.edu.ph",
  "channel": "email",
  "status": "sent",
  "subject": "Astik Gate Pass: Sticker Application Approved",
  "message": "…",
  "deduplicationKey": "sticker-approved:5d2e…:email",
  "attempts": 1,
  "error": null,
  "createdAt": "2026-11-27T01:00:00.000Z",
  "sentAt": "2026-11-27T01:00:01.000Z",
  "failedAt": null
}
```
`error` (when failed) is the provider's message with email addresses and phone numbers masked
(`j***@adnu.edu.ph`, `+63917****567`).

---

## Internal

### `GET /internal/cron/daily` 🔑 Vercel Cron only
Run once a day by Vercel Cron (`vercel.json`). It marks lapsed stickers `expired` and deletes old signed-out tokens
and rate-limit counters. It needs `Authorization: Bearer <CRON_SECRET>` (Vercel sends it automatically when the
`CRON_SECRET` environment variable is set) → `401` otherwise, `404` when `CRON_SECRET` isn't set.
→ `200 { "result": { "expiredStickers": 0, "prunedTokens": 3, "prunedRateLimits": 41 } }`

---

## Roles (for future endpoints)

| Role | How it's created | Login page |
|---|---|---|
| `student` | Sign-up | `/auth/login` |
| `faculty` | Sign-up | `/auth/login` |
| `admin` | `SEED_ADMIN_*` in `.env` | `/auth/admin/login` |
| `guard` | An admin: `POST /users/guards` | `/auth/login` |

Protected routes use `requireAuth`, plus `requireRole(...)` with roles from `config/constants.js`
(`ROLE.ADMIN`, `MEMBER_ROLES`, `PARKING_RECORDER_ROLES` = admin + guard) where needed.
