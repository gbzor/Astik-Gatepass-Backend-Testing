// Run with: npm test
// Hostile input, sent over HTTP like an attacker would. Everything a user types is treated as a
// threat: SQL injection, NoSQL-style operator objects, prototype-pollution keys, XSS text, path
// tricks, fake files and oversized bodies. The API must refuse it (400/401/404/413/415) or store
// it as plain text. It must never crash (500), run it, or change anything it shouldn't.
//
// Like the other API tests, this ERASES every table first, so it only runs against the
// separate, throwaway database in TEST_DATABASE_URL, never DATABASE_URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { signupDetails, uploadDocument } from './helpers.js';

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

// Classic attack strings. Each one must be harmless wherever it is sent.
const SQLI = [
  "' OR '1'='1",
  "' OR 1=1 --",
  "admin@adnu.edu.ph' --",
  "'; DROP TABLE users; --",
  "1; SELECT pg_sleep(5) --",
  "' UNION SELECT id, password_hash, email, role FROM users --",
  "\\'; TRUNCATE vehicles; --",
  '%',
  '_',
  "$1",
  '\u0000',
];
const XSS = '<script>alert(1)</script><img src=x onerror=alert(1)>';
const NOT_A_SERVER_ERROR = (status) => status < 500;

let server;
let base;
const session = {};
const ids = {};

async function call(method, path, { body, cookie, raw, headers } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(cookie && { Cookie: cookie }),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null };
}

const PASSWORD = 'Strong-Pass-1!';
const tableCount = async () => (await pool.query(
  "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
)).rows[0].n;
let tablesBefore;

before(async () => {
  await pool.query('TRUNCATE parking_records, campus_stickers, parking_areas, vehicles, admin_accounts, users CASCADE');
  await seed();
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;

  const admin = await call('POST', '/auth/admin/login', { body: { email: 'admin@adnu.edu.ph', password: 'Admin-Password-123!' } });
  session.admin = admin.cookie;

  const reg = await call('POST', '/auth/register', {
    body: { role: 'student', ...signupDetails('student'), firstName: 'Ana', lastName: 'Test',
      email: 'ana@gbox.adnu.edu.ph', schoolId: '2023-30001', password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  ids.ana = reg.body.user.id;
  session.ana = (await call('POST', '/auth/login', { body: { email: 'ana@gbox.adnu.edu.ph', password: PASSWORD } })).cookie;

  const car = await call('POST', '/vehicles', { cookie: session.ana, body: { plateNumber: 'ANA 301', type: 'car', color: 'White' } });
  assert.equal(car.status, 201, JSON.stringify(car.body));
  ids.car = car.body.vehicle.id;
  tablesBefore = await tableCount();
});

after(async () => {
  closeAllStreams();
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('SQL injection in the sign-in forms never signs anyone in or crashes', async () => {
  for (const path of ['/auth/login', '/auth/admin/login']) {
    for (const bad of SQLI) {
      for (const body of [{ email: bad, password: bad }, { email: 'admin@adnu.edu.ph', password: bad }]) {
        const res = await call('POST', path, { body });
        assert.ok([400, 401].includes(res.status), `${path} ${JSON.stringify(body)} -> ${res.status}`);
        assert.equal(res.cookie, null, 'no session cookie');
      }
    }
  }
});

test('operator objects and wrong types (NoSQL-style tricks) are refused, not used', async () => {
  const bodies = [
    { email: { $ne: '' }, password: { $ne: '' } },
    { email: ['admin@adnu.edu.ph'], password: ['x'] },
    { email: 'admin@adnu.edu.ph', password: { $gt: '' } },
    { email: 'admin@adnu.edu.ph', password: true },
    { email: null, password: null },
  ];
  for (const body of bodies) {
    const res = await call('POST', '/auth/admin/login', { body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  const nul = await call('POST', '/auth/login', { body: { email: 'ana@gbox.adnu.edu.ph\u0000', password: 'x' } });
  assert.equal(nul.status, 400, 'control characters are refused before sign-in runs');
  const nulKey = await call('PATCH', '/users/me', { cookie: session.ana, body: { 'first\u0000Name': 'x' } });
  assert.equal(nulKey.status, 400, 'control characters in field names too');
  const notJson = await call('POST', '/auth/login', { raw: "{'email': 'x'", headers: { 'Content-Type': 'application/json' } });
  assert.equal(notJson.status, 400);
});

test('SQL injection in every search box is treated as plain text', async () => {
  const searches = [
    '/users?q=', '/vehicles?q=', '/sticker-applications?q=', '/parking/records?q=',
    '/parking/areas?q=', '/admin/guards?q=', '/notifications?recipient=',
  ];
  for (const path of searches) {
    for (const bad of SQLI) {
      const res = await call('GET', path + encodeURIComponent(bad), { cookie: session.admin });
      assert.ok(NOT_A_SERVER_ERROR(res.status), `${path}${bad} -> ${res.status} ${JSON.stringify(res.body)}`);
      if (bad === '\u0000') assert.equal(res.status, 400, `${path} NUL byte must be refused`);
    }
  }
  // "' OR '1'='1" must never match every account: the search box refuses "=" outright.
  const users = await call('GET', `/users?q=${encodeURIComponent("' OR '1'='1")}`, { cookie: session.admin });
  assert.equal(users.status, 400);
  // An apostrophe alone (O'Brien) is allowed and searched for literally.
  const apostrophe = await call('GET', `/users?q=${encodeURIComponent("' OR ")}`, { cookie: session.admin });
  assert.equal(apostrophe.status, 200);
  assert.equal(apostrophe.body.users.length, 0);
  // The LIKE wildcard "%" is refused, and "_" is escaped, so it matches only a real "_".
  assert.equal((await call('GET', '/users?q=%25', { cookie: session.admin })).status, 400);
  const underscore = await call('GET', '/users?q=_', { cookie: session.admin });
  assert.equal(underscore.status, 200);
  assert.equal(underscore.body.users.length, 0);
});

test('sort, filter and date fields only accept their listed values', async () => {
  const bad = [
    '/users?sort=created_at;DROP%20TABLE%20users',
    '/users?sort=constructor',
    '/users?sort=__proto__',
    '/users?order=asc;--',
    '/users?status=active%27%20OR%201=1--',
    '/users?role=admin%27--',
    '/vehicles?from=2026-01-01%27%20OR%201=1--',
    '/sticker-applications?status=approved%27--',
    '/parking/records?limit=1;DROP%20TABLE%20users',
    '/parking/records?page=-1',
    '/admin/guards?status=%27%20OR%201=1--',
  ];
  for (const path of bad) {
    const res = await call('GET', path, { cookie: session.admin });
    assert.equal(res.status, 400, `${path} -> ${res.status}`);
  }
});

test('SQL injection and path tricks in IDs are refused', async () => {
  const badIds = ["1' OR '1'='1", '1;DROP TABLE users', '..%2F..%2Fetc%2Fpasswd', '00000000-0000-0000-0000-000000000000%27'];
  for (const id of badIds) {
    for (const path of [`/users/${id}`, `/vehicles/${id}`, `/sticker-applications/${id}`, `/parking/records/${id}`]) {
      const res = await call('GET', path, { cookie: session.admin });
      assert.ok([400, 404].includes(res.status), `${path} -> ${res.status}`);
    }
  }
  const docType = await call('GET', `/sticker-applications/${ids.car}/documents/..%2F..%2F.env`, { cookie: session.ana });
  assert.ok([400, 404].includes(docType.status), `document type path trick -> ${docType.status}`);
});

test('extra fields can\'t change roles, owners or protected columns (mass assignment)', async () => {
  const reg = await call('POST', '/auth/register', {
    body: { role: 'admin', ...signupDetails('student'), firstName: 'Eve', lastName: 'Test',
      email: 'eve@gbox.adnu.edu.ph', schoolId: '2023-30002', password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(reg.status, 400, 'admin can\'t be chosen at sign-up');

  const reg2 = await call('POST', '/auth/register', {
    body: { role: 'student', ...signupDetails('student'), firstName: 'Eve', lastName: 'Test', status: 'active',
      email: 'eve@gbox.adnu.edu.ph', schoolId: '2023-30002', password: PASSWORD, confirmPassword: PASSWORD,
      roleVerifiedAt: '2026-01-01', passwordHash: 'x', id: '00000000-0000-0000-0000-000000000001', isAdmin: true },
  });
  assert.equal(reg2.status, 201, JSON.stringify(reg2.body));
  assert.equal(reg2.body.user.role, 'student');
  assert.notEqual(reg2.body.user.id, '00000000-0000-0000-0000-000000000001');
  const eve = (await call('POST', '/auth/login', { body: { email: 'eve@gbox.adnu.edu.ph', password: PASSWORD } })).cookie;
  const me = await call('PATCH', '/users/me', { cookie: eve, body: { role: 'admin', status: 'active', email: 'x@adnu.edu.ph' } });
  assert.ok(NOT_A_SERVER_ERROR(me.status));
  const { rows: [row] } = await pool.query('SELECT role, email FROM users WHERE id = $1', [reg2.body.user.id]);
  assert.equal(row.role, 'student');
  assert.equal(row.email, 'eve@gbox.adnu.edu.ph');

  // Eve can't read, change or delete Ana's car (it answers "not found").
  assert.equal((await call('GET', `/vehicles/${ids.car}`, { cookie: eve })).status, 404);
  assert.equal((await call('PATCH', `/vehicles/${ids.car}`, { cookie: eve, body: { color: 'Black' } })).status, 404);
  assert.equal((await call('DELETE', `/vehicles/${ids.car}`, { cookie: eve })).status, 404);
  // Students can't reach admin or guard endpoints.
  for (const [method, path] of [['GET', '/users'], ['GET', '/admin/guards'], ['POST', '/parking/scan'], ['GET', '/admin/dashboard']]) {
    assert.equal((await call(method, path, { cookie: eve, body: method === 'POST' ? {} : undefined })).status, 403, path);
  }
});

test('prototype-pollution keys are ignored and pollute nothing', async () => {
  const raw = '{"color":"Blue","__proto__":{"polluted":"yes","isAdmin":true},"constructor":{"prototype":{"polluted":"yes"}}}';
  const res = await call('PATCH', `/vehicles/${ids.car}`, { cookie: session.ana, raw, headers: { 'Content-Type': 'application/json' } });
  assert.ok(NOT_A_SERVER_ERROR(res.status), `${res.status} ${JSON.stringify(res.body)}`);
  assert.equal({}.polluted, undefined);
  assert.equal({}.isAdmin, undefined);
  const me = await call('PATCH', '/users/me', {
    cookie: session.ana, raw: '{"constructor":"x","toString":"x","hasOwnProperty":"x"}', headers: { 'Content-Type': 'application/json' },
  });
  assert.ok(NOT_A_SERVER_ERROR(me.status), `${me.status} ${JSON.stringify(me.body)}`);
});

test('typed text with HTML or SQL is stored as plain text or refused, never run', async () => {
  const color = await call('PATCH', `/vehicles/${ids.car}`, { cookie: session.ana, body: { color: "Red'); DROP TABLE vehicles;--" } });
  assert.ok([200, 400].includes(color.status), `${color.status}`);
  if (color.status === 200) assert.equal(color.body.vehicle.color, "Red'); DROP TABLE vehicles;--");

  const plate = await call('POST', '/vehicles', { cookie: session.ana, body: { plateNumber: "X'; DROP TABLE users;--", type: 'car' } });
  assert.equal(plate.status, 400, 'plate numbers only allow letters, numbers, spaces and dashes');

  const name = await call('PATCH', '/users/me', { cookie: session.ana, body: { firstName: XSS } });
  assert.ok([200, 400].includes(name.status), `${name.status}`);
  if (name.status === 200) assert.equal(name.body.user.firstName, XSS.trim(), 'kept as text; React shows it escaped');

  const area = await call('POST', '/parking/areas', { cookie: session.admin, body: { name: XSS, capacity: 5 } });
  assert.ok(NOT_A_SERVER_ERROR(area.status), `${area.status}`);
});

test('fake files are refused: the real file type is checked, not the name or header', async () => {
  const app = await call('POST', '/sticker-applications', { cookie: session.ana, body: { vehicleId: ids.car } });
  if (app.status !== 201) return; // the application rules are tested elsewhere
  const appId = app.body.application.id;
  const fakes = [
    [Buffer.from('<html><script>alert(1)</script></html>'), 'image/png'],
    [Buffer.from('<?xml version="1.0"?><svg onload="alert(1)"/>'), 'image/png'],
    [Buffer.from('MZ\x90\x00 fake exe'), 'application/pdf'],
  ];
  for (const [body, type] of fakes) {
    const res = await uploadDocument(base, appId, 'driversLicense', session.ana, body, type);
    assert.ok([400, 415].includes(res.status), `fake ${type} -> ${res.status}`);
  }
});

test('oversized input is refused before it is processed', async () => {
  const big = await call('POST', '/auth/login', { body: { email: `${'a'.repeat(2_000_000)}@adnu.edu.ph`, password: 'x' } });
  assert.ok([400, 413].includes(big.status), `${big.status}`);
  const longSearch = await call('GET', `/users?q=${'a'.repeat(5000)}`, { cookie: session.admin });
  assert.equal(longSearch.status, 400);
});

test('forged, tampered and "none" sessions are refused', async () => {
  const forged = [
    'gp_session=eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxIiwicm9sZSI6ImFkbWluIn0.',
    `${session.ana.slice(0, -2)}xx`,
    "gp_session=' OR 1=1 --",
  ];
  for (const cookie of forged) {
    assert.equal((await call('GET', '/auth/me', { cookie })).status, 401, cookie.slice(0, 40));
    assert.equal((await call('GET', '/users', { cookie })).status, 401);
  }
});

test('after all of the above, every table still exists', async () => {
  assert.equal(await tableCount(), tablesBefore);
  const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM users');
  assert.ok(n >= 3);
});
