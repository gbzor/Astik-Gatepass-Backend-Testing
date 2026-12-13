// Run with: npm test
// Loads the sample data (src/db/sample-data.js) into the empty test database and checks it:
// every row passed the database rules, the sample covers each sticker status, and loading it
// twice adds nothing. Erases every table first, so it only runs against TEST_DATABASE_URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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

const { pool } = await import('../db/index.js');
const { loadSampleData } = await import('../db/sample-data.js');

const one = async (sql, params = []) => (await pool.query(sql, params)).rows[0];

before(async () => {
  await pool.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  await pool.query('TRUNCATE sticker_application_history, sticker_number_counters, parking_records, campus_stickers, parking_areas, vehicles, admin_accounts, users CASCADE');
});

after(async () => {
  await pool.end();
});

test('sample data loads and creates the expected records', async () => {
  const counts = await loadSampleData();
  assert.deepEqual(counts, { users: 7, vehicles: 6, stickers: 5, parking_areas: 5, parking_records: 7 });
});

test('the sample has students, faculty, a guard and an admin with an admin account', async () => {
  const roles = await pool.query('SELECT role, count(*)::int AS n FROM users GROUP BY role ORDER BY role');
  assert.deepEqual(roles.rows, [{ role: 'admin', n: 1 }, { role: 'faculty', n: 2 }, { role: 'guard', n: 1 }, { role: 'student', n: 3 }]);
  // Faculty and the guard are confirmed by the admin; students don't need it.
  const unverified = await pool.query("SELECT count(*)::int AS n FROM users WHERE role IN ('faculty', 'guard') AND role_verified_at IS NULL");
  assert.equal(unverified.rows[0].n, 0);
  assert.equal((await one('SELECT count(*)::int AS n FROM admin_accounts')).n, 1);
  assert.equal((await one("SELECT count(*)::int AS n FROM users WHERE contact_number ~ '^\\+639[0-9]{9}$'")).n, 7);
});

test('the sample covers every sticker status, and approved stickers got automatic numbers', async () => {
  const rows = (await pool.query('SELECT status, sticker_number FROM campus_stickers ORDER BY status')).rows;
  assert.deepEqual(rows.map((r) => r.status), ['approved', 'approved', 'expired', 'pending', 'rejected']);
  const numbered = rows.filter((r) => r.status !== 'pending' && r.status !== 'rejected');
  assert.ok(numbered.every((r) => /^\d{4}-\d{4}$/.test(r.sticker_number)));
});

test('the sample includes an inactive vehicle', async () => {
  assert.equal((await one('SELECT count(*)::int AS n FROM vehicles WHERE NOT is_active')).n, 1);
});

test('sample parking activity has finished visits and exactly one vehicle still parked', async () => {
  assert.equal((await one('SELECT count(*)::int AS n FROM parking_records WHERE exited_at IS NULL')).n, 1);
  assert.equal((await one('SELECT count(*)::int AS n FROM parking_records WHERE exited_at IS NOT NULL')).n, 6);
});

// The 5 map sections, identified by the sample area's coordinates and capacity (see docs/API.md).
const SECTIONS = [
  { code: 'A', lat: '13.631500', lng: '123.184110', capacity: 15, roles: ['faculty'] },
  { code: 'B', lat: '13.631740', lng: '123.184520', capacity: 25, roles: ['student'] },
  { code: 'C', lat: '13.631300', lng: '123.185250', capacity: 10, roles: ['student'] },
  { code: 'D', lat: '13.629900', lng: '123.184120', capacity: 25, roles: ['student'] },
  { code: 'E', lat: '13.630408', lng: '123.185121', capacity: 8, roles: ['faculty'] },
];
const sectionOf = (area) => SECTIONS.find((s) => s.lat === area.latitude && s.lng === area.longitude);

test('the 5 section lots exist, at the right place and with the right capacity', async () => {
  const areas = (await pool.query("SELECT name, latitude::text AS latitude, longitude::text AS longitude, capacity FROM parking_areas WHERE name LIKE 'Section _ Lot' ORDER BY name")).rows;
  assert.equal(areas.length, 5);
  for (const area of areas) {
    const section = sectionOf(area);
    assert.ok(section, `${area.name} is not at one of the 5 section coordinates`);
    assert.equal(area.capacity, section.capacity, `${area.name} capacity`);
    assert.equal(area.name, `Section ${section.code} Lot`);
  }
  assert.equal((await one("SELECT count(*)::int AS n FROM parking_areas WHERE name LIKE 'Section _ Lot' AND description NOT LIKE '%Sample data.'")).n, 0);
});

test('no student car is parked in A or E and no faculty car in B, C or D (open or finished visits)', async () => {
  const records = (await pool.query(
    `SELECT u.role, a.latitude::text AS latitude, a.longitude::text AS longitude
       FROM parking_records r
       JOIN users u ON u.id = r.user_id
       JOIN parking_areas a ON a.id = r.parking_area_id`)).rows;
  assert.ok(records.length > 0);
  for (const record of records) {
    const section = sectionOf(record);
    assert.ok(section, 'a sample parking record is outside the 5 section lots');
    assert.ok(section.roles.includes(record.role), `${record.role} car parked in section ${section.code}`);
  }
});

test('sample parked cars respect capacity, one open record per vehicle, and an approved unexpired sticker', async () => {
  const over = await one(
    `SELECT count(*)::int AS n FROM (
       SELECT a.id FROM parking_areas a JOIN parking_records r ON r.parking_area_id = a.id AND r.exited_at IS NULL
        GROUP BY a.id, a.capacity HAVING count(*) > a.capacity) x`);
  assert.equal(over.n, 0);
  const doubled = await one('SELECT count(*)::int AS n FROM (SELECT vehicle_id FROM parking_records WHERE exited_at IS NULL GROUP BY vehicle_id HAVING count(*) > 1) x');
  assert.equal(doubled.n, 0);
  const unsticked = await one(
    `SELECT count(*)::int AS n FROM parking_records r
       LEFT JOIN campus_stickers s ON s.id = r.sticker_id AND s.status = 'approved' AND s.expires_at > now()
      WHERE s.id IS NULL`);
  assert.equal(unsticked.n, 0);
});

test('sample parking records use the real gates', async () => {
  assert.equal((await one('SELECT count(*)::int AS n FROM parking_records WHERE entry_gate_id IS NULL')).n, 0);
  assert.equal((await one('SELECT count(*)::int AS n FROM parking_records WHERE exited_at IS NOT NULL AND exit_gate_id IS NULL')).n, 0);
});

test('databases that already have the old sample areas keep them (nothing is deleted)', async () => {
  await pool.query("INSERT INTO parking_areas (name, latitude, longitude, capacity) VALUES ('Main Gate Lot', 13.6218, 123.1816, 120)");
  const counts = await loadSampleData();
  assert.equal(counts.parking_areas, 6); // 5 section lots + the old one
  assert.equal((await one("SELECT count(*)::int AS n FROM parking_areas WHERE name = 'Main Gate Lot'")).n, 1);
  await pool.query("DELETE FROM parking_areas WHERE name = 'Main Gate Lot'");
});

test('every sample parking area has a description', async () => {
  assert.equal((await one('SELECT count(*)::int AS n FROM parking_areas WHERE description IS NULL')).n, 0);
});

test('every sticker application has history rows', async () => {
  const missing = await one(`SELECT count(*)::int AS n FROM campus_stickers s
                              WHERE NOT EXISTS (SELECT 1 FROM sticker_application_history h WHERE h.application_id = s.id)`);
  assert.equal(missing.n, 0);
});

test('loading the sample data again adds nothing', async () => {
  const again = await loadSampleData();
  assert.deepEqual(again, { users: 7, vehicles: 6, stickers: 5, parking_areas: 5, parking_records: 7 });
});
