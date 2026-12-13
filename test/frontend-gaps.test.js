// Run with: npm test
// Added 2026-12-08 for the frontend team's gap list and for running on Vercel:
//   - sign-up details per role (program/year level, department/position) and the licence number
//   - application documents: upload, replace, download, type and size checks, who may see them
//   - approval needs all 4 documents; sticker restriction (allowed days) checked at the gate
//   - application counts in one request
//   - logout saved in the database; rate-limit counters in Postgres; the daily cron job
//
// Like the other API tests, this ERASES every table first, so it only runs against the
// separate, throwaway database in TEST_DATABASE_URL, never DATABASE_URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DOCUMENTS, SAMPLE_FILES, signupDetails, uploadAllDocuments, uploadDocument,
} from './helpers.js';

const testDb = process.env.TEST_DATABASE_URL;
if (!testDb) {
  throw new Error('TEST_DATABASE_URL is not set. Add a separate, empty test database to .env (see .env.example). '
    + 'The tests erase all data, so never point it at the real database.');
}
if (testDb === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL is the same as DATABASE_URL. Use a separate test database: the tests erase all data.');
}

const CRON_SECRET = 'cron-secret-for-tests-0123456789abcdef';
process.env.DATABASE_URL = testDb;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.ALLOWED_EMAIL_DOMAINS = 'adnu.edu.ph';
process.env.SEED_ADMIN_EMAIL = 'admin@adnu.edu.ph';
process.env.SEED_ADMIN_PASSWORD = 'Admin-Password-123!';
process.env.CRON_SECRET = CRON_SECRET;

const { createApp } = await import('../src/app.js');
const { seed } = await import('../src/db/seed.js');
const { pool } = await import('../src/db/index.js');
const { env } = await import('../src/config/env.js');
const { sniffMimeType } = await import('../src/utils/fileType.js');
const { PostgresStore } = await import('../src/services/rateLimitStore.service.js');
const { campusIsoWeekday } = await import('../src/services/parking.service.js');

let server;
let base;
const session = {};
const ids = {};
const app = {};
const PASSWORD = 'Strong-Pass-1!';

async function call(method, path, { body, cookie } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(cookie && { Cookie: cookie }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null };
}

const login = async (email) => (await call('POST', '/auth/login', { body: { email, password: PASSWORD } })).cookie;

async function signUp(key, role, email, schoolId, extra = signupDetails(role)) {
  const res = await call('POST', '/auth/register', {
    body: { role, firstName: key, lastName: 'Test', email, schoolId, password: PASSWORD, confirmPassword: PASSWORD, ...extra },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  ids[key] = res.body.user.id;
  session[key] = await login(email);
  return res.body.user;
}

async function vehicleAndApplication(owner, plateNumber) {
  const v = await call('POST', '/vehicles', { cookie: session[owner], body: { plateNumber, type: 'car' } });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  const a = await call('POST', '/sticker-applications', { cookie: session[owner], body: { vehicleId: v.body.vehicle.id } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  return a.body.application.id;
}

before(async () => {
  await pool.query(await readFile(new URL('../src/db/schema.sql', import.meta.url), 'utf8'));
  await pool.query('TRUNCATE parking_records, campus_stickers, parking_areas, vehicles, admin_accounts, users, revoked_tokens, rate_limit_hits CASCADE');
  await seed();
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;

  await signUp('ana', 'student', 'ana@gbox.adnu.edu.ph', '2023-10001');
  await signUp('ben', 'student', 'ben@gbox.adnu.edu.ph', '2023-10002');
  await signUp('prof', 'faculty', 'prof@adnu.edu.ph', 'EMP-1001');
  const admin = await call('POST', '/auth/admin/login', { body: { email: 'admin@adnu.edu.ph', password: 'Admin-Password-123!' } });
  session.admin = admin.cookie;
  await call('PATCH', `/users/${ids.prof}/verify-role`, { cookie: session.admin });
  const guard = await call('POST', '/users/guards', {
    cookie: session.admin,
    body: { firstName: 'Gary', lastName: 'Guard', email: 'gary@agency.example', employeeId: 'GRD-1001', password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(guard.status, 201, JSON.stringify(guard.body));
  // Guards sign in on the admin login page (the member page refuses staff).
  session.guard = (await call('POST', '/auth/admin/login', { body: { email: 'gary@agency.example', password: PASSWORD } })).cookie;

  app.ana = await vehicleAndApplication('ana', 'ANA 777');
  app.prof = await vehicleAndApplication('prof', 'FAC 777');
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// --- Sign-up details -------------------------------------------------------------

test('sign-up: students need program + year level, faculty need department + position', async () => {
  const body = (role, extra) => ({
    role, firstName: 'Zed', lastName: 'Test', email: `zed-${role}@adnu.edu.ph`, schoolId: `Z-${role}`, password: PASSWORD, confirmPassword: PASSWORD, ...extra,
  });
  const noDetails = await call('POST', '/auth/register', { body: body('student', {}) });
  assert.equal(noDetails.status, 400);
  assert.deepEqual(noDetails.body.error.fields.map((f) => f.field).sort(), ['program', 'yearLevel']);

  const wrongRole = await call('POST', '/auth/register', { body: body('student', { ...signupDetails('student'), position: 'Professor' }) });
  assert.equal(wrongRole.status, 400);
  assert.ok(wrongRole.body.error.fields.some((f) => f.field === 'position'));

  const notInList = await call('POST', '/auth/register', { body: body('faculty', { department: 'Hacking Dept', position: 'Instructor' }) });
  assert.equal(notInList.status, 400);

  const me = await call('GET', '/auth/me', { cookie: session.ana });
  assert.equal(me.body.user.program, 'BSIT');
  assert.equal(me.body.user.yearLevel, '2nd Year');
  assert.equal(me.body.user.department, null);
  const prof = await call('GET', '/auth/me', { cookie: session.prof });
  assert.equal(prof.body.user.department, 'College of Computer Studies');
  assert.equal(prof.body.user.position, 'Instructor');
});

test('profile: own role details and licence number can change; another role\'s cannot', async () => {
  const ok = await call('PATCH', '/users/me', { cookie: session.ana, body: { yearLevel: '3rd Year', licenseNumber: ' n01-23-456789 ' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.user.yearLevel, '3rd Year');
  assert.equal(ok.body.user.licenseNumber, 'N01-23-456789');

  const foreign = await call('PATCH', '/users/me', { cookie: session.ana, body: { position: 'Professor' } });
  assert.equal(foreign.status, 400);
  assert.equal(foreign.body.error.fields[0].field, 'position');

  const bad = await call('PATCH', '/users/me', { cookie: session.ana, body: { licenseNumber: 'N01 <script>' } });
  assert.equal(bad.status, 400);

  // The admin reviewing the application sees the details the frontend's "Course" field needs.
  const view = await call('GET', `/sticker-applications/${app.ana}`, { cookie: session.admin });
  assert.equal(view.body.application.applicant.program, 'BSIT');
  assert.equal(view.body.application.applicant.licenseNumber, 'N01-23-456789');
  // ...but the applicant's own view has no applicant block at all.
  const own = await call('GET', `/sticker-applications/${app.ana}`, { cookie: session.ana });
  assert.equal(own.body.application.applicant, undefined);

  const removed = await call('PATCH', '/users/me', { cookie: session.ana, body: { licenseNumber: '' } });
  assert.equal(removed.body.user.licenseNumber, null);
});

test('an admin role change clears the old role\'s details', async () => {
  await signUp('flip', 'faculty', 'flip@adnu.edu.ph', 'EMP-1999');
  const res = await call('PATCH', `/users/${ids.flip}/role`, { cookie: session.admin, body: { role: 'student' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.department, null);
  assert.equal(res.body.user.position, null);
});

// --- Documents ----------------------------------------------------------------

test('uploads: only the applicant, only real PDF/JPEG/PNG files, at most 4 MB', async () => {
  const put = (cookie, body = SAMPLE_FILES.png, type = 'driversLicense', id = app.ana) => uploadDocument(base, id, type, cookie, body);

  assert.equal((await put(null)).status, 401);
  assert.equal((await put(session.ben)).status, 404, 'someone else\'s application is "not found"');
  assert.equal((await put(session.guard)).status, 403);
  assert.equal((await put(session.ana, SAMPLE_FILES.png, 'passport')).status, 400, 'unknown document type');
  assert.equal((await put(session.ana, Buffer.from('tiny'))).status, 400, 'empty or tiny file');

  // An HTML page sent as "image/png" is refused: the type comes from the file's bytes.
  const disguised = await uploadDocument(base, app.ana, 'driversLicense', session.ana, SAMPLE_FILES.html, 'image/png');
  assert.equal(disguised.status, 415);

  const huge = Buffer.concat([SAMPLE_FILES.pdf, Buffer.alloc(4 * 1024 * 1024)]);
  assert.equal((await put(session.ana, huge)).status, 413);

  const ok = await put(session.ana, SAMPLE_FILES.pdf);
  assert.equal(ok.status, 201);
  const { document } = await ok.json();
  assert.equal(document.mimeType, 'application/pdf');
  assert.equal(document.url, `/api/sticker-applications/${app.ana}/documents/driversLicense`);
});

test('re-uploading replaces the file and deletes the old one', async () => {
  const folder = join(env.storage.localDir, app.ana);
  const before = await readdir(folder);
  assert.equal(before.length, 1);
  assert.equal((await uploadDocument(base, app.ana, 'driversLicense', session.ana, SAMPLE_FILES.jpeg, 'image/jpeg')).status, 201);
  await new Promise((resolve) => setTimeout(resolve, 100)); // the old file is deleted just after the answer
  const after = await readdir(folder);
  assert.equal(after.length, 1);
  assert.notEqual(after[0], before[0]);
  // Stored names are random, never the uploader's file name.
  assert.match(after[0], /^[0-9a-f-]{36}$/);
});

test('downloads: owner and admins only, always as an attachment', async () => {
  const path = `/sticker-applications/${app.ana}/documents/driversLicense`;
  const owner = await call('GET', path, { cookie: session.ana });
  assert.equal(owner.status, 200);
  assert.equal(owner.headers.get('content-type'), 'image/jpeg');
  assert.equal(owner.headers.get('content-disposition'), 'attachment; filename="driversLicense.jpg"');
  assert.equal(owner.headers.get('x-content-type-options'), 'nosniff');
  assert.match(owner.headers.get('cache-control'), /no-store/);
  assert.match(owner.headers.get('content-security-policy'), /sandbox/);

  assert.equal((await call('GET', path, { cookie: session.admin })).status, 200);
  assert.equal((await call('GET', path, { cookie: session.ben })).status, 404);
  assert.equal((await call('GET', path, { cookie: session.guard })).status, 403);
  assert.equal((await call('GET', path)).status, 401);
  assert.equal((await call('GET', `/sticker-applications/${app.ana}/documents/schoolId`, { cookie: session.ana })).status, 404, 'not uploaded yet');

  // The application lists its requirements, with links, for the admin page.
  const view = await call('GET', `/sticker-applications/${app.ana}`, { cookie: session.admin });
  const req = view.body.application.requirements;
  assert.deepEqual(Object.keys(req).sort(), [...DOCUMENTS].sort());
  assert.equal(req.driversLicense.url, `/api${path}`);
  assert.equal(req.schoolId, null);
});

test('approval needs all 4 documents; afterwards documents are locked', async () => {
  const approve = () => call('PATCH', `/sticker-applications/${app.ana}/approve`, {
    cookie: session.admin, body: { stickerNumber: 'DOC-0001' },
  });
  const early = await approve();
  assert.equal(early.status, 409);
  assert.match(early.body.error.message, /documents/);

  await uploadAllDocuments(base, app.ana, session.ana);
  const ok = await approve();
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.application.allowedDays, null, 'no restriction given = every day');

  const late = await uploadDocument(base, app.ana, 'schoolId', session.ana);
  assert.equal(late.status, 409);
});

// --- Sticker restriction (allowed days) -----------------------------------------------

test('allowed days: saved on approval and enforced at the gate in campus time', async () => {
  await uploadAllDocuments(base, app.prof, session.prof);
  const bad = await call('PATCH', `/sticker-applications/${app.prof}/approve`, {
    cookie: session.admin, body: { stickerNumber: 'DAY-0001', allowedDays: ['funday'] },
  });
  assert.equal(bad.status, 400);

  const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const today = days[campusIsoWeekday() - 1];
  const notToday = days.filter((d) => d !== today);
  const res = await call('PATCH', `/sticker-applications/${app.prof}/approve`, {
    cookie: session.admin, body: { stickerNumber: 'DAY-0001', allowedDays: [...notToday].reverse() },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.application.allowedDays, notToday, 'sorted Monday first');

  const scan = () => call('POST', '/parking/scan', { cookie: session.guard, body: { plateNumber: 'FAC 777' } });
  const refused = await scan();
  assert.equal(refused.status, 200);
  assert.equal(refused.body.action, 'refuse');
  assert.match(refused.body.reason, /only valid on/);

  await pool.query('UPDATE campus_stickers SET allowed_days = $1 WHERE id = $2', [[campusIsoWeekday()], app.prof]);
  const allowed = await scan();
  assert.doesNotMatch(allowed.body.reason ?? '', /only valid on/);
});

test('campus weekday uses Philippine time', () => {
  // Sunday 2026-12-06 20:00 UTC is already Monday 04:00 in Manila.
  assert.equal(campusIsoWeekday(new Date('2026-12-06T20:00:00Z')), 1);
  assert.equal(campusIsoWeekday(new Date('2026-12-06T10:00:00Z')), 7);
});

// --- Counts, caching, logout, rate limits, cron ------------------------------------

test('application counts come in one request (admin only)', async () => {
  const res = await call('GET', '/sticker-applications/counts', { cookie: session.admin });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.counts, { pending: 0, approved: 2, rejected: 0, expired: 0, total: 2 });
  assert.equal((await call('GET', '/sticker-applications/counts', { cookie: session.ana })).status, 403);
});

test('API answers are never cached', async () => {
  const res = await call('GET', '/health');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('logout is saved in the database, so every server copy refuses the token', async () => {
  const cookie = await login('ben@gbox.adnu.edu.ph');
  assert.equal((await call('POST', '/auth/logout', { cookie })).status, 204);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM revoked_tokens');
  assert.ok(rows[0].n >= 1);
  assert.equal((await call('GET', '/auth/me', { cookie })).status, 401);
});

test('Postgres rate-limit store counts, forgets after the window, and hashes keys', async () => {
  const store = new PostgresStore('test');
  store.init({ windowMs: 60_000 });
  assert.equal((await store.increment('ip:1.2.3.4')).totalHits, 1);
  assert.equal((await store.increment('ip:1.2.3.4')).totalHits, 2);
  await store.decrement('ip:1.2.3.4');
  assert.equal((await store.get('ip:1.2.3.4')).totalHits, 1);
  const { rows } = await pool.query('SELECT key FROM rate_limit_hits');
  assert.ok(rows.every((r) => /^[0-9a-f]{64}$/.test(r.key)), 'no raw IPs or emails stored');
  await pool.query('UPDATE rate_limit_hits SET reset_at = now() - interval \'1 second\'');
  assert.equal((await store.increment('ip:1.2.3.4')).totalHits, 1, 'a new window starts');
  await store.resetKey('ip:1.2.3.4');
  assert.equal(await store.get('ip:1.2.3.4'), undefined);
});

test('daily cron job: needs the secret, then expires stickers and cleans up', async () => {
  assert.equal((await call('GET', '/internal/cron/daily')).status, 401);
  const wrong = await fetch(`${base}/internal/cron/daily`, { headers: { Authorization: 'Bearer nope' } });
  assert.equal(wrong.status, 401);
  const ok = await fetch(`${base}/internal/cron/daily`, { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
  assert.equal(ok.status, 200);
  const { result } = await ok.json();
  assert.deepEqual(Object.keys(result).sort(), ['expiredStickers', 'prunedRateLimits', 'prunedTokens']);
});

test('file type is read from the first bytes', () => {
  assert.equal(sniffMimeType(SAMPLE_FILES.pdf), 'application/pdf');
  assert.equal(sniffMimeType(SAMPLE_FILES.png), 'image/png');
  assert.equal(sniffMimeType(SAMPLE_FILES.jpeg), 'image/jpeg');
  assert.equal(sniffMimeType(SAMPLE_FILES.html), null);
  assert.equal(sniffMimeType(Buffer.from('GIF89a')), null);
  assert.equal(sniffMimeType('not a buffer'), null);
});
