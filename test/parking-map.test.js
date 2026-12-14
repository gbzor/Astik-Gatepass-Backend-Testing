// Run with: npm test
// Campus parking map APIs: GET /parking/map, live updates (GET /parking/live), section rules at
// entry (A and E faculty only), entry/exit by scanned sticker, and the sticker QR code.
//
// Like the other API tests, this ERASES every table first, so it only runs against the
// separate, throwaway database in TEST_DATABASE_URL, never DATABASE_URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { signupDetails } from './helpers.js';
import { readFile } from 'node:fs/promises';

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
const { sectionStatus } = await import('../src/services/parkingMap.service.js');
const { PARKING_SECTIONS, PARKING_LIVE, STICKER_QR_PREFIX } = await import('../src/config/constants.js');
const { stickerQrText } = await import('../src/utils/stickerQr.js');

let server;
let base;
const session = {};
const ids = {};
const car = {}; // plate -> vehicle id
const sticker = {}; // plate -> sticker application id
const area = {}; // section code -> sample area id
const SAMPLE_CAPACITY = { A: 15, B: 25, C: 10, D: 25, E: 8 };

async function call(method, path, { body, cookie } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(cookie && { Cookie: cookie }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  const raw = Buffer.from(await res.arrayBuffer());
  const json = type.includes('json') && raw.length ? JSON.parse(raw.toString('utf8')) : null;
  return { status: res.status, body: json, raw, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null };
}

const PASSWORD = 'Strong-Pass-1!';
async function signUp(key, { role, firstName, email, schoolId }) {
  const reg = await call('POST', '/auth/register', {
    body: { role, ...signupDetails(role), firstName, lastName: 'Test', email, schoolId, password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  ids[key] = reg.body.user.id;
  // Faculty roles must be confirmed by an admin before stickers; these tests start from confirmed faculty.
  if (role === 'faculty') await pool.query('UPDATE users SET role_verified_at = now() WHERE id = $1', [ids[key]]);
  session[key] = (await call('POST', '/auth/login', { body: { email, password: PASSWORD } })).cookie;
}

async function addCar(owner, plateNumber) {
  const res = await call('POST', '/vehicles', { cookie: session[owner], body: { plateNumber, type: 'car' } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  car[plateNumber] = res.body.vehicle.id;
}

// Gives a vehicle an approved sticker directly in the database (the sticker APIs are tested elsewhere).
async function giveSticker(plate, number, { expired = false } = {}) {
  const { rows: [v] } = await pool.query('SELECT owner_id FROM vehicles WHERE id = $1', [car[plate]]);
  const created = expired ? "now() - interval '400 days'" : 'now()';
  const expires = expired ? "now() - interval '1 day'" : "now() + interval '1 year'";
  const { rows } = await pool.query(
    `INSERT INTO campus_stickers (vehicle_id, applicant_id, status, sticker_number, expires_at,
                                  reviewed_by, reviewed_at, created_at)
     VALUES ($1, $2, 'approved', $3, ${expires}, $4, now(), ${created}) RETURNING id`,
    [car[plate], v.owner_id, number, ids.admin],
  );
  sticker[plate] = rows[0].id;
}

const enter = (body) => call('POST', '/parking/entry', { cookie: session.admin, body });
const sectionOf = (map, code) => map.sections.find((s) => s.code === code);

// Opens the live stream and returns a reader that waits for the next "sections" event.
async function openLive(cookie) {
  const controller = new AbortController();
  const res = await fetch(`${base}/parking/live`, { headers: { Cookie: cookie }, signal: controller.signal });
  if (res.status !== 200) {
    await res.body?.cancel();
    return { status: res.status, close: () => {} };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function next(timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = block.match(/^event: (.+)$/m)?.[1];
        const data = block.match(/^data: (.+)$/m)?.[1];
        if (event === 'sections') return JSON.parse(data);
        continue; // "retry:" line or a heartbeat
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('No live update arrived in time.');
      const chunk = await Promise.race([reader.read(), new Promise((r) => { setTimeout(() => r(null), left); })]);
      if (!chunk) throw new Error('No live update arrived in time.');
      if (chunk.done) throw new Error('The live stream closed.');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  }
  return { status: res.status, headers: res.headers, next, close: () => controller.abort() };
}

before(async () => {
  await pool.query(await readFile(new URL('../src/db/schema.sql', import.meta.url), 'utf8'));
  await pool.query('TRUNCATE parking_records, campus_stickers, parking_areas, vehicles, admin_accounts, users CASCADE');
  await seed();
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;

  await signUp('ana', { role: 'student', firstName: 'Ana', email: 'ana@gbox.adnu.edu.ph', schoolId: '2023-10001' });
  await signUp('cy', { role: 'student', firstName: 'Cy', email: 'cy@gbox.adnu.edu.ph', schoolId: '2023-10002' });
  await signUp('ben', { role: 'faculty', firstName: 'Ben', email: 'ben@adnu.edu.ph', schoolId: 'EMP-1001' });
  const admin = await call('POST', '/auth/admin/login', { body: { email: 'admin@adnu.edu.ph', password: 'Admin-Password-123!' } });
  session.admin = admin.cookie;
  ids.admin = admin.body.user.id;

  for (const plate of ['ANA 001', 'ANA 002', 'ANA 003']) await addCar('ana', plate);
  for (const plate of ['BEN 001', 'BEN 002']) await addCar('ben', plate);
  await giveSticker('ANA 001', 'MAP-1');
  await giveSticker('ANA 002', 'MAP-2');
  await giveSticker('ANA 003', 'MAP-3', { expired: true });
  await giveSticker('BEN 001', 'FAC-1');
  await giveSticker('BEN 002', 'FAC-2');

  // One sample area per section, at the section's label point, with the agreed sample capacity.
  for (const s of PARKING_SECTIONS) {
    const [longitude, latitude] = s.labelAt;
    const res = await call('POST', '/parking/areas', {
      cookie: session.admin,
      body: { name: `${s.name} Lot`, latitude, longitude, capacity: SAMPLE_CAPACITY[s.code] },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    area[s.code] = res.body.area.id;
  }
});

after(async () => {
  closeAllStreams();
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// ─── Map ────────────────────────────────────────────────────────────────────────

test('the map and live stream need a signed-in user', async () => {
  assert.equal((await call('GET', '/parking/map')).status, 401);
  assert.equal((await openLive('')).status, 401);
});

test('map: lock settings, 5 sections with live counts, 3 gates; no personal data', async () => {
  const res = await call('GET', '/parking/map', { cookie: session.ana });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const { map, sections, gates } = res.body;
  assert.equal(map.styleUrl, undefined); // no map tiles: the frontend draws the map itself
  assert.equal(map.attribution, '© OpenStreetMap contributors');
  assert.equal(map.allowRotation, false);
  assert.ok(map.minZoom >= 16 && map.lockBounds.length === 2);
  assert.deepEqual(sections.map((s) => s.code), ['A', 'B', 'C', 'D', 'E']);
  for (const s of sections) {
    assert.equal(s.capacity, SAMPLE_CAPACITY[s.code], s.code);
    assert.equal(s.occupied, 0);
    assert.equal(s.available, SAMPLE_CAPACITY[s.code]);
    assert.equal(s.status, 'available');
    assert.equal(s.areas.length, 1);
    assert.ok(s.boundary.length >= 4);
  }
  assert.deepEqual(sectionOf(res.body, 'A').allowedRoles, ['faculty']);
  assert.equal(gates.length, 3);
  assert.ok(!/plate|schoolId|email|ANA 00/i.test(res.raw.toString()), 'no personal data on the map');
});

test('each area says which section it is in (worked out from its location)', async () => {
  const a = await call('GET', `/parking/areas/${area.A}`, { cookie: session.ben });
  assert.deepEqual(a.body.area.section, { code: 'A', name: 'Section A', allowedRoles: ['faculty'] });
  const outside = await call('POST', '/parking/areas', {
    cookie: session.admin, body: { name: 'Far Lot', latitude: 13.6295, longitude: 123.1945, capacity: 3 },
  });
  assert.equal(outside.body.area.section, null);
  await call('PATCH', `/parking/areas/${outside.body.area.id}/deactivate`, { cookie: session.admin });
});

// ─── Section rules at the gate ──────────────────────────────────────────────────

test('faculty-only sections refuse a student\'s vehicle; student sections refuse faculty', async () => {
  const studentInA = await enter({ plateNumber: 'ANA 001', parkingAreaId: area.A });
  assert.equal(studentInA.status, 403);
  assert.equal(studentInA.body.error.message, 'Section A is for faculty parking only.');
  assert.equal((await enter({ plateNumber: 'ANA 001', parkingAreaId: area.E })).status, 403);
  const facultyInB = await enter({ plateNumber: 'BEN 001', parkingAreaId: area.B });
  assert.equal(facultyInB.status, 403);
  assert.equal(facultyInB.body.error.message, 'Section B is for student parking only.');

  // Nothing was saved by the refused entries.
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM parking_records');
  assert.equal(rows[0].n, 0);

  assert.equal((await enter({ plateNumber: 'BEN 001', parkingAreaId: area.A })).status, 201);
  assert.equal((await enter({ plateNumber: 'ANA 001', parkingAreaId: area.B })).status, 201);
});

test('the guard scans the signed sticker QR: entry and exit, plate shown for checking', async () => {
  const inC = await enter({ qrCode: stickerQrText('MAP-2'), parkingAreaId: area.C });
  assert.equal(inC.status, 201, JSON.stringify(inC.body));
  assert.equal(inC.body.record.vehicle.plateNumber, 'ANA 002');
  assert.equal(inC.body.record.parkingArea.id, area.C);

  const out = await call('POST', '/parking/exit', { cookie: session.admin, body: { qrCode: stickerQrText('MAP-2') } });
  assert.equal(out.status, 200);
  assert.equal(out.body.record.status, 'exited');

  // A QR code made outside the system (unsigned, or signed for another number) is refused.
  assert.equal((await enter({ qrCode: `${STICKER_QR_PREFIX}MAP-2`, parkingAreaId: area.C })).status, 400);
  const forged = stickerQrText('MAP-1').replace('MAP-1', 'MAP-2');
  assert.equal((await enter({ qrCode: forged, parkingAreaId: area.C })).status, 400);
  // Signed but unknown sticker: not found. Expired sticker: the strict sticker rule refuses entry.
  assert.equal((await enter({ qrCode: stickerQrText('NOPE-404'), parkingAreaId: area.C })).status, 404);
  assert.equal((await enter({ qrCode: stickerQrText('MAP-3'), parkingAreaId: area.C })).status, 403);
  // Students and faculty can't record entries.
  assert.equal((await call('POST', '/parking/entry', {
    cookie: session.ana, body: { qrCode: stickerQrText('MAP-2'), parkingAreaId: area.C },
  })).status, 403);
});

test('map counts and status follow entries and area changes: full and closed', async () => {
  // E: capacity 8 -> 1, then one faculty car fills it.
  await call('PATCH', `/parking/areas/${area.E}`, { cookie: session.admin, body: { capacity: 1 } });
  assert.equal((await enter({ plateNumber: 'BEN 002', parkingAreaId: area.E })).status, 201);
  // C: deactivated while empty, so the section has no open area.
  await call('PATCH', `/parking/areas/${area.C}/deactivate`, { cookie: session.admin });

  const map = (await call('GET', '/parking/map', { cookie: session.ben })).body;
  assert.equal(sectionOf(map, 'E').status, 'full');
  assert.equal(sectionOf(map, 'E').available, 0);
  assert.equal(sectionOf(map, 'C').status, 'closed');
  assert.equal(sectionOf(map, 'C').capacity, 0);
  assert.equal(sectionOf(map, 'A').occupied, 1); // Ben's car from the section-rule test
  assert.equal(sectionOf(map, 'B').occupied, 1); // Ana's car
  assert.equal(sectionOf(map, 'B').status, 'available');
});

test('section status rule: closed, available, almost full from 80%, full', () => {
  assert.equal(sectionStatus(0, 0, 0), 'closed');
  assert.equal(sectionStatus(10, 7, 1), 'available');
  assert.equal(sectionStatus(10, 8, 1), 'almost_full');
  assert.equal(sectionStatus(10, 10, 1), 'full');
  assert.equal(sectionStatus(5, 6, 1), 'full'); // capacity lowered below the cars inside: still full
});

// ─── Live updates ───────────────────────────────────────────────────────────────

test('live: the first event is the current counts, and an entry is pushed to open maps', async () => {
  const live = await openLive(session.cy);
  assert.equal(live.status, 200);
  assert.match(live.headers.get('content-type'), /^text\/event-stream/);
  const first = await live.next();
  const before = first.sections.find((s) => s.code === 'D');
  assert.equal(before.occupied, 0);
  assert.ok(!JSON.stringify(first).includes('ANA'), 'counts only, no plates');

  assert.equal((await enter({ plateNumber: 'ANA 002', parkingAreaId: area.D })).status, 201);
  const update = await live.next();
  assert.equal(update.sections.find((s) => s.code === 'D').occupied, 1);

  assert.equal((await call('POST', '/parking/exit', { cookie: session.admin, body: { plateNumber: 'ANA 002' } })).status, 200);
  assert.equal((await live.next()).sections.find((s) => s.code === 'D').occupied, 0);
  live.close();
});

test('live: one account can only keep a few maps open at once', async () => {
  const open = [];
  for (let i = 0; i < PARKING_LIVE.maxConnectionsPerUser; i += 1) {
    const live = await openLive(session.ben);
    assert.equal(live.status, 200);
    await live.next();
    open.push(live);
  }
  const extra = await openLive(session.ben);
  assert.equal(extra.status, 429);
  for (const l of open) l.close();
});

// ─── Sticker QR code ────────────────────────────────────────────────────────────

test('sticker QR: a PNG for the owner and admins; nobody else; only valid stickers', async () => {
  const mine = await call('GET', `/sticker-applications/${sticker['ANA 001']}/qr`, { cookie: session.ana });
  assert.equal(mine.status, 200);
  assert.equal(mine.headers.get('content-type'), 'image/png');
  assert.equal(mine.headers.get('cache-control'), 'private, no-store');
  assert.match(mine.headers.get('content-disposition'), /^inline; filename="sticker-MAP-1\.png"$/);
  assert.deepEqual([...mine.raw.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // PNG signature

  assert.equal((await call('GET', `/sticker-applications/${sticker['ANA 001']}/qr`, { cookie: session.admin })).status, 200);
  assert.equal((await call('GET', `/sticker-applications/${sticker['ANA 001']}/qr`, { cookie: session.cy })).status, 404);
  assert.equal((await call('GET', `/sticker-applications/${sticker['ANA 001']}/qr`)).status, 401);
  assert.equal((await call('GET', `/sticker-applications/${sticker['ANA 003']}/qr`, { cookie: session.ana })).status, 409);
  assert.equal((await call('GET', '/sticker-applications/not-a-uuid/qr', { cookie: session.ana })).status, 400);
});
