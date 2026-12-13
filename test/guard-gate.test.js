// Run with: npm test
// Gate guards and faculty role checks, called over HTTP:
//   - admins create guard accounts (any email); guards sign in on the normal login page
//   - the guard scans a signed sticker QR, the API suggests a section, the guard confirms entry/exit
//   - the gate is saved on each record
//   - faculty sign-ups must be confirmed by an admin before they can get a sticker
//
// Like the other API tests, this ERASES every table first, so it only runs against the
// separate, throwaway database in TEST_DATABASE_URL, never DATABASE_URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { signupDetails, uploadAllDocuments } from './helpers.js';

const testDb = process.env.TEST_DATABASE_URL;
if (!testDb) {
  throw new Error('TEST_DATABASE_URL is not set. Add a separate, empty test database to .env (see .env.example). '
    + 'The tests erase all data, so never point it at the real database.');
}
if (testDb === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL is the same as DATABASE_URL. Use a separate test database: the tests erase all data.');
}

process.env.DATABASE_URL = testDb;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.ALLOWED_EMAIL_DOMAINS = 'adnu.edu.ph';
process.env.SEED_ADMIN_EMAIL = 'admin@adnu.edu.ph';
process.env.SEED_ADMIN_PASSWORD = 'Admin-Password-123!';

const { createApp } = await import('../src/app.js');
const { seed } = await import('../src/db/seed.js');
const { pool } = await import('../src/db/index.js');
const { closeAllStreams } = await import('../src/services/parkingLive.service.js');
const { stickerQrText } = await import('../src/utils/stickerQr.js');

let server;
let base;
const session = {};
const ids = {};
const car = {}; // plate -> vehicle id
const area = {}; // section code -> area id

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
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null };
}

const PASSWORD = 'Strong-Pass-1!';
const login = async (email, password = PASSWORD) => (await call('POST', '/auth/login', { body: { email, password } })).cookie;

async function signUp(key, { role, firstName, email, schoolId }) {
  const reg = await call('POST', '/auth/register', {
    body: { role, ...signupDetails(role), firstName, lastName: 'Test', email, schoolId, password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  ids[key] = reg.body.user.id;
  session[key] = await login(email);
  return reg;
}

async function addCar(owner, plateNumber) {
  const res = await call('POST', '/vehicles', { cookie: session[owner], body: { plateNumber, type: 'car', color: 'White' } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  car[plateNumber] = res.body.vehicle.id;
}

// An approved sticker straight in the database (the approval API is tested below and elsewhere).
async function giveSticker(plate, number, { expired = false } = {}) {
  const { rows: [v] } = await pool.query('SELECT owner_id FROM vehicles WHERE id = $1', [car[plate]]);
  const created = expired ? "now() - interval '400 days'" : 'now()';
  const expires = expired ? "now() - interval '1 day'" : "now() + interval '1 year'";
  await pool.query(
    `INSERT INTO campus_stickers (vehicle_id, applicant_id, status, sticker_number, expires_at,
                                  reviewed_by, reviewed_at, created_at)
     VALUES ($1, $2, 'approved', $3, ${expires}, $4, now(), ${created})`,
    [car[plate], v.owner_id, number, ids.admin],
  );
}

// One area per section, at the sample-data points (A and E are faculty only).
const AREAS = {
  A: [13.6315, 123.18411, 15], B: [13.63174, 123.18452, 25], C: [13.6313, 123.18525, 10],
  D: [13.6299, 123.18412, 25], E: [13.630408, 123.185121, 8],
};

before(async () => {
  await pool.query('TRUNCATE parking_records, campus_stickers, parking_areas, vehicles, admin_accounts, users CASCADE');
  await seed();
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;

  const admin = await call('POST', '/auth/admin/login', { body: { email: 'admin@adnu.edu.ph', password: 'Admin-Password-123!' } });
  session.admin = admin.cookie;
  ids.admin = admin.body.user.id;

  await signUp('ana', { role: 'student', firstName: 'Ana', email: 'ana@gbox.adnu.edu.ph', schoolId: '2023-20001' });
  await signUp('ben', { role: 'faculty', firstName: 'Ben', email: 'ben@adnu.edu.ph', schoolId: 'EMP-2001' });
  await call('PATCH', `/users/${ids.ben}/verify-role`, { cookie: session.admin });
  for (const plate of ['ANA 101', 'ANA 102']) await addCar('ana', plate);
  await addCar('ben', 'BEN 101');
  await giveSticker('ANA 101', 'GATE-1');
  await giveSticker('ANA 102', 'GATE-OLD', { expired: true });
  await giveSticker('BEN 101', 'GATE-F1');

  for (const [code, [latitude, longitude, capacity]] of Object.entries(AREAS)) {
    const res = await call('POST', '/parking/areas', {
      cookie: session.admin, body: { name: `Lot ${code}`, latitude, longitude, capacity },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    area[code] = res.body.area.id;
  }
});

after(async () => {
  closeAllStreams();
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// ─── Guard accounts ─────────────────────────────────────────────────────────────

test('an admin creates a guard account (any email); nobody else can', async () => {
  const body = {
    firstName: 'Ramon', lastName: 'Bautista', email: 'ramon.guard@agency.example.com', employeeId: 'grd-01',
    contactNumber: '0917 555 0101', password: PASSWORD, confirmPassword: PASSWORD,
  };
  assert.equal((await call('POST', '/users/guards', { cookie: session.ana, body })).status, 403);
  assert.equal((await call('POST', '/users/guards', { body })).status, 401);

  const res = await call('POST', '/users/guards', { cookie: session.admin, body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.user.role, 'guard');
  assert.equal(res.body.user.schoolId, 'GRD-01');
  assert.equal(res.body.user.roleVerified, true);
  assert.equal(res.body.user.passwordHash, undefined);
  ids.guard = res.body.user.id;

  assert.equal((await call('POST', '/users/guards', { cookie: session.admin, body })).status, 409);
  const weak = await call('POST', '/users/guards', { cookie: session.admin, body: { ...body, email: 'x@y.com', employeeId: 'G2', password: 'short' } });
  assert.equal(weak.status, 400);
  // Extra fields such as "role" are dropped: the account is always a guard.
  const sneaky = await call('POST', '/users/guards', {
    cookie: session.admin, body: { ...body, email: 'other.guard@agency.example.com', employeeId: 'GRD-02', role: 'admin' },
  });
  assert.equal(sneaky.body.user.role, 'guard');

  const adminPage = await call('POST', '/auth/admin/login', { body: { email: 'ramon.guard@agency.example.com', password: PASSWORD } });
  assert.equal(adminPage.status, 200, 'guards sign in on the admin login page');
  assert.equal(adminPage.body.user.role, 'guard');
  session.guard = adminPage.cookie;
  const memberPage = await call('POST', '/auth/login', { body: { email: 'ramon.guard@agency.example.com', password: PASSWORD } });
  assert.equal(memberPage.status, 401, 'but not on the member login page');
  assert.equal(memberPage.body.error.message, 'Incorrect email or password.', 'same answer as a wrong password');
  // Admins can't use the member page either; students and faculty can't use the admin page.
  assert.equal((await call('POST', '/auth/login', { body: { email: 'admin@adnu.edu.ph', password: 'Admin-Password-123!' } })).status, 401);
  assert.equal((await call('POST', '/auth/admin/login', { body: { email: 'ana@gbox.adnu.edu.ph', password: PASSWORD } })).status, 401);
});

test('a guard can scan and see the map, but nothing else of the admin\'s', async () => {
  assert.equal((await call('GET', '/parking/map', { cookie: session.guard })).status, 200);
  for (const path of ['/users', '/admin/dashboard', '/parking/records', '/sticker-applications', '/notifications', '/vehicles']) {
    assert.equal((await call('GET', path, { cookie: session.guard })).status, 403, path);
  }
  // Guards don't own vehicles or apply for stickers.
  assert.equal((await call('POST', '/vehicles', { cookie: session.guard, body: { plateNumber: 'GRD 001', type: 'car' } })).status, 403);
  // Someone else's records stay hidden.
  assert.equal((await call('GET', `/vehicles/${car['ANA 101']}`, { cookie: session.guard })).status, 404);
});

// ─── Scan, suggestion, entry and exit ───────────────────────────────────────────

test('scan: a student car gets a student section near the gate; the guard confirms it', async () => {
  const scan = await call('POST', '/parking/scan', { cookie: session.guard, body: { qrCode: stickerQrText('GATE-1'), gateCode: '2' } });
  assert.equal(scan.status, 200, JSON.stringify(scan.body));
  assert.equal(scan.body.action, 'enter');
  assert.equal(scan.body.vehicle.plateNumber, 'ANA 101');
  assert.equal(scan.body.vehicle.color, 'White', 'details to compare with the real car');
  assert.equal(scan.body.owner.role, 'student');
  assert.equal(scan.body.owner.email, undefined, 'no contact details for the guard');
  assert.equal(scan.body.sticker.stickerNumber, 'GATE-1');

  const codes = scan.body.areas.map((a) => a.section.code);
  assert.deepEqual([...codes].sort(), ['B', 'C', 'D'], 'only sections a student may use');
  // Gate 2 is in the south-west, so the nearest student lot (D) comes first.
  assert.equal(scan.body.suggestedArea.section.code, 'D');
  const distances = scan.body.areas.map((a) => a.distanceFromGateMeters);
  assert.deepEqual(distances, [...distances].sort((a, b) => a - b));

  const entry = await call('POST', '/parking/entry', {
    cookie: session.guard, body: { qrCode: stickerQrText('GATE-1'), parkingAreaId: scan.body.suggestedArea.id, gateCode: '2' },
  });
  assert.equal(entry.status, 201, JSON.stringify(entry.body));
  assert.deepEqual(entry.body.record.entryGate, { code: '2', name: 'Gate 2' });
  assert.equal(entry.body.record.exitGate, null);
});

test('scan: a faculty car gets a faculty section; a parked car gets "exit"', async () => {
  const scan = await call('POST', '/parking/scan', { cookie: session.guard, body: { plateNumber: 'BEN 101', gateCode: '1' } });
  assert.equal(scan.body.action, 'enter');
  assert.deepEqual(scan.body.areas.map((a) => a.section.code).sort(), ['A', 'E']);
  assert.equal(scan.body.suggestedArea.section.code, 'E', 'E is by the main gate');

  const parked = await call('POST', '/parking/scan', { cookie: session.guard, body: { qrCode: stickerQrText('GATE-1'), gateCode: '3' } });
  assert.equal(parked.body.action, 'exit');
  assert.equal(parked.body.record.vehicle.plateNumber, 'ANA 101');

  const out = await call('POST', '/parking/exit', { cookie: session.guard, body: { qrCode: stickerQrText('GATE-1'), gateCode: '3' } });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(out.body.record.exitGate, { code: '3', name: 'Gate 3' });
  assert.deepEqual(out.body.record.entryGate, { code: '2', name: 'Gate 2' });
});

test('scan refuses: expired sticker, forged QR, old sticker of a renewed car, every lot full', async () => {
  const expired = await call('POST', '/parking/scan', { cookie: session.guard, body: { qrCode: stickerQrText('GATE-OLD') } });
  assert.equal(expired.body.action, 'refuse');
  assert.match(expired.body.reason, /not valid/);

  const forged = await call('POST', '/parking/scan', { cookie: session.guard, body: { qrCode: 'ASTIK-STICKER:GATE-1' } });
  assert.equal(forged.status, 400);
  const typed = await call('POST', '/parking/scan', { cookie: session.guard, body: { stickerNumber: 'GATE-1' } });
  assert.equal(typed.status, 400, 'a typed sticker number is not accepted');

  // ANA 102 gets a new sticker: its old (expired) QR still can't be used to come in.
  await giveSticker('ANA 102', 'GATE-NEW');
  const old = await call('POST', '/parking/entry', {
    cookie: session.guard, body: { qrCode: stickerQrText('GATE-OLD'), parkingAreaId: area.B },
  });
  assert.equal(old.status, 403);
  const fresh = await call('POST', '/parking/scan', { cookie: session.guard, body: { qrCode: stickerQrText('GATE-NEW') } });
  assert.equal(fresh.body.action, 'enter');

  // Every student lot full (capacity 1, one car in each): refused, but the lots are still listed.
  for (const code of ['B', 'C', 'D']) {
    await call('PATCH', `/parking/areas/${area[code]}`, { cookie: session.admin, body: { capacity: 1 } });
  }
  for (const code of ['B', 'C']) {
    await pool.query("INSERT INTO vehicles (owner_id, plate_number, type) VALUES ($1, $2, 'car')", [ids.ana, `FILL ${code}`]);
  }
  const fillers = await pool.query("SELECT id, plate_number FROM vehicles WHERE plate_number LIKE 'FILL %' ORDER BY plate_number");
  for (const [i, row] of fillers.rows.entries()) {
    await pool.query(
      'INSERT INTO parking_records (user_id, vehicle_id, parking_area_id) VALUES ($1, $2, $3)',
      [ids.ana, row.id, area[['B', 'C'][i]]],
    );
  }
  assert.equal((await call('POST', '/parking/entry', { cookie: session.guard, body: { plateNumber: 'ANA 102', parkingAreaId: area.D } })).status, 201);
  const full = await call('POST', '/parking/scan', { cookie: session.guard, body: { plateNumber: 'ANA 101' } });
  assert.equal(full.body.action, 'refuse');
  assert.match(full.body.reason, /full/);
  assert.equal(full.body.areas.length, 3);
  assert.equal(full.body.suggestedArea, undefined);
});

test('admin Guards page: each guard\'s activity today, last gate and on-duty state', async () => {
  // So far the guard recorded: ANA 101 in (gate 2), ANA 101 out (gate 3), ANA 102 in (no gate).
  const res = await call('GET', '/admin/guards', { cookie: session.admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { summary, guards, pagination } = res.body;
  assert.equal(summary.total, 2);
  assert.equal(summary.active, 2);
  assert.equal(summary.onDuty, 1);
  assert.equal(summary.entriesToday, 2);
  assert.equal(summary.exitsToday, 1);
  assert.equal(pagination.total, 2);

  const [first, second] = guards;
  assert.equal(first.id, ids.guard, 'the most recently active guard comes first');
  assert.equal(first.entriesToday, 2);
  assert.equal(first.exitsToday, 1);
  assert.equal(first.onDuty, true);
  assert.deepEqual(first.lastGate, { code: '3', name: 'Gate 3' }, 'the last scan that named a gate');
  assert.ok(first.lastActiveAt);
  assert.equal(first.employeeId, 'GRD-01');
  assert.equal(first.passwordHash, undefined);
  assert.equal(second.onDuty, false);
  assert.equal(second.lastActiveAt, null);
  assert.equal(second.lastGate, null);

  // Records the admin made are not counted as a guard's.
  const byAdmin = await pool.query('SELECT count(*)::int AS n FROM parking_records WHERE entry_recorded_by = $1', [ids.admin]);
  assert.equal(byAdmin.rows[0].n, 0);

  // Search and filter.
  const found = await call('GET', '/admin/guards?q=ramon.guard@', { cookie: session.admin });
  assert.deepEqual(found.body.guards.map((g) => g.id), [ids.guard]);
  const off = await call('GET', '/admin/guards?status=disabled', { cookie: session.admin });
  assert.equal(off.body.guards.length, 0);

  // Admins only; queries are validated.
  assert.equal((await call('GET', '/admin/guards', { cookie: session.guard })).status, 403);
  assert.equal((await call('GET', '/admin/guards', { cookie: session.ana })).status, 403);
  assert.equal((await call('GET', '/admin/guards')).status, 401);
  assert.equal((await call('GET', '/admin/guards?status=sleeping', { cookie: session.admin })).status, 400);
  assert.equal((await call('GET', '/admin/guards?q=%25%27--', { cookie: session.admin })).status, 400);
});

test('campus "today" starts at midnight Manila time', async () => {
  const { campusDayStart } = await import('../src/services/admin.service.js');
  // 2026-12-13 17:30 UTC is 01:30 on Dec 14 in Manila.
  assert.equal(campusDayStart(new Date('2026-12-13T17:30:00Z')).toISOString(), '2026-12-13T16:00:00.000Z');
  // 2026-12-13 15:30 UTC is 23:30 on Dec 13 in Manila.
  assert.equal(campusDayStart(new Date('2026-12-13T15:30:00Z')).toISOString(), '2026-12-12T16:00:00.000Z');
});

test('an unknown gate code is refused; a disabled guard is signed out', async () => {
  assert.equal((await call('POST', '/parking/scan', { cookie: session.guard, body: { plateNumber: 'BEN 101', gateCode: '9' } })).status, 400);
  const off = await call('PATCH', `/users/${ids.guard}/status`, { cookie: session.admin, body: { status: 'disabled' } });
  assert.equal(off.status, 200);
  assert.equal((await call('POST', '/parking/scan', { cookie: session.guard, body: { plateNumber: 'BEN 101' } })).status, 401);
});

// ─── Faculty role confirmation ──────────────────────────────────────────────────

test('a new faculty account must be confirmed by an admin before it can get a sticker', async () => {
  const reg = await signUp('cara', { role: 'faculty', firstName: 'Cara', email: 'cara@adnu.edu.ph', schoolId: 'EMP-2002' });
  assert.equal(reg.body.user.roleVerified, false);
  assert.match(reg.body.message, /confirm your faculty role/);
  await addCar('cara', 'CAR 201');

  const apply = await call('POST', '/sticker-applications', { cookie: session.cara, body: { vehicleId: car['CAR 201'] } });
  assert.equal(apply.status, 403);

  // An application saved earlier (e.g. before this rule) can't be approved either.
  const { rows: [pending] } = await pool.query(
    'INSERT INTO campus_stickers (vehicle_id, applicant_id) VALUES ($1, $2) RETURNING id',
    [car['CAR 201'], ids.cara],
  );
  const list = await call('GET', `/sticker-applications/${pending.id}`, { cookie: session.admin });
  assert.equal(list.body.application.applicant.roleVerified, false, 'the admin sees it needs checking');
  const approve = await call('PATCH', `/sticker-applications/${pending.id}/approve`, { cookie: session.admin, body: { stickerNumber: 'F-2002' } });
  assert.equal(approve.status, 409);
  assert.match(approve.body.error.message, /faculty role/);

  // The admin's list of accounts to check, and the dashboard count.
  const waiting = await call('GET', '/users?roleVerified=false', { cookie: session.admin });
  assert.deepEqual(waiting.body.users.map((u) => u.email), ['cara@adnu.edu.ph']);
  const dash = await call('GET', '/admin/dashboard', { cookie: session.admin });
  assert.equal(dash.body.stats.users.awaitingRoleVerification, 1);

  // Only admins confirm roles.
  assert.equal((await call('PATCH', `/users/${ids.cara}/verify-role`, { cookie: session.cara })).status, 403);
  const ok = await call('PATCH', `/users/${ids.cara}/verify-role`, { cookie: session.admin });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.roleVerified, true);
  await uploadAllDocuments(base, pending.id, session.cara);
  // No QR code exists until an admin approves the application (owner and admin both get 409).
  assert.equal((await call('GET', `/sticker-applications/${pending.id}/qr`, { cookie: session.cara })).status, 409);
  assert.equal((await call('GET', `/sticker-applications/${pending.id}/qr`, { cookie: session.admin })).status, 409);
  const approved = await call('PATCH', `/sticker-applications/${pending.id}/approve`, { cookie: session.admin, body: { stickerNumber: 'F-2002' } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const qr = await fetch(`${base}/sticker-applications/${pending.id}/qr`, { headers: { Cookie: session.cara } });
  assert.equal(qr.status, 200, 'the QR code appears once approved');
  assert.equal(qr.headers.get('content-type'), 'image/png');
});

test('an admin corrects a false faculty claim; the car then can\'t use faculty sections', async () => {
  await signUp('dan', { role: 'faculty', firstName: 'Dan', email: 'dan@adnu.edu.ph', schoolId: '2024-30001' });
  const fix = await call('PATCH', `/users/${ids.dan}/role`, { cookie: session.admin, body: { role: 'student' } });
  assert.equal(fix.status, 200);
  assert.equal(fix.body.user.role, 'student');
  assert.equal(fix.body.user.roleVerified, true);

  // Admin and guard accounts are not changed through this route; only student/faculty are allowed.
  assert.equal((await call('PATCH', `/users/${ids.guard}/role`, { cookie: session.admin, body: { role: 'faculty' } })).status, 403);
  assert.equal((await call('PATCH', `/users/${ids.dan}/role`, { cookie: session.admin, body: { role: 'admin' } })).status, 400);
  assert.equal((await call('PATCH', `/users/${ids.admin}/verify-role`, { cookie: session.admin })).status, 403);

  // Ben (faculty) is changed to student after getting a sticker: faculty section E now refuses him.
  await call('PATCH', `/users/${ids.ben}/role`, { cookie: session.admin, body: { role: 'student' } });
  const entry = await call('POST', '/parking/entry', { cookie: session.admin, body: { plateNumber: 'BEN 101', parkingAreaId: area.E } });
  assert.equal(entry.status, 403);
});

test('owners can\'t change a stickered car\'s details; the plate shown at the gate stays true', async () => {
  const res = await call('PATCH', `/vehicles/${car['ANA 101']}`, { cookie: session.ana, body: { color: 'Red' } });
  assert.equal(res.status, 409);
  // Sending the same value is not a change.
  assert.equal((await call('PATCH', `/vehicles/${car['ANA 101']}`, { cookie: session.ana, body: { color: 'White' } })).status, 200);
});
