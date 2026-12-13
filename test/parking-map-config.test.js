// Run with: npm test (no database needed for this file).
// Checks the campus parking map settings (config/constants.js) and the sticker-scan input rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMPUS_GATES, CAMPUS_MAP, MEMBER_ROLES, PARKING_SECTIONS, ROLE, STICKER_QR_PREFIX,
} from '../src/config/constants.js';
import { pointInRing, sectionAt } from '../src/utils/geo.js';
import { entrySchema, exitSchema, scanSchema } from '../src/validators/parking.schemas.js';

const [[west, south], [east, north]] = CAMPUS_MAP.lockBounds;
const insideLock = ([lng, lat]) => lng > west && lng < east && lat > south && lat < north;

test('sections A–E exist with the agreed rules: A and E faculty only, B, C, D students', () => {
  assert.deepEqual(PARKING_SECTIONS.map((s) => s.code), ['A', 'B', 'C', 'D', 'E']);
  const rule = Object.fromEntries(PARKING_SECTIONS.map((s) => [s.code, s.allowedRoles]));
  assert.deepEqual(rule, {
    A: [ROLE.FACULTY], B: [ROLE.STUDENT], C: [ROLE.STUDENT], D: [ROLE.STUDENT], E: [ROLE.FACULTY],
  });
  for (const s of PARKING_SECTIONS) assert.ok(s.allowedRoles.every((r) => MEMBER_ROLES.includes(r)), s.code);
});

test('every shape is closed and every section, label and gate is inside the map lock', () => {
  for (const shape of [CAMPUS_MAP.boundary, ...PARKING_SECTIONS.map((s) => s.boundary)]) {
    assert.ok(shape.length >= 4);
    assert.deepEqual(shape.at(-1), shape[0], 'the first and last point must be the same');
    assert.ok(shape.every(insideLock));
  }
  for (const g of CAMPUS_GATES) assert.ok(insideLock(g.location), g.name);
  assert.ok(insideLock(CAMPUS_MAP.center));
});

test('each label point is inside its own section and in no other', () => {
  for (const s of PARKING_SECTIONS) {
    assert.equal(sectionAt(...s.labelAt)?.code, s.code, `label of ${s.code}`);
  }
});

test('sections do not overlap', () => {
  for (const a of PARKING_SECTIONS) {
    for (const b of PARKING_SECTIONS) {
      if (a === b) continue;
      const corners = a.boundary.slice(0, -1);
      assert.ok(!corners.some((p) => pointInRing(p, b.boundary)), `${a.code} has a corner inside ${b.code}`);
    }
  }
});

test('a point outside every section has no section', () => {
  assert.equal(sectionAt(123.1945, 13.6295), null); // the test lots used in parking.test.js
  assert.equal(sectionAt(...CAMPUS_GATES[0].location), null); // the main gate itself
});

test('gate scan: a signed QR code, a plate or an ID (exactly one), plus an optional gate', () => {
  const area = '9b06a7f3-1b2c-4d5e-8f90-123456789abc';
  const qr = `${STICKER_QR_PREFIX}2026-0001.abcdefghijklmnopqrstuv`;
  // The QR text is passed on as it is (trimmed); its signature is checked by the service.
  assert.equal(entrySchema.parse({ qrCode: ` ${qr} `, parkingAreaId: area, gateCode: '2' }).qrCode, qr);
  assert.equal(scanSchema.parse({ plateNumber: 'ABC 1234', gateCode: '1' }).gateCode, '1');
  assert.equal(exitSchema.safeParse({ vehicleId: area }).success, true);

  // A typed sticker number is no longer accepted (easy to guess): only the signed QR code.
  assert.equal(exitSchema.safeParse({ stickerNumber: '2026-0001' }).success, false);
  assert.equal(exitSchema.safeParse({ qrCode: qr, plateNumber: 'ABC 1234' }).success, false);
  assert.equal(exitSchema.safeParse({ qrCode: 'x'.repeat(101) }).success, false);
  assert.equal(exitSchema.safeParse({ qrCode: '' }).success, false);
  assert.equal(exitSchema.safeParse({}).success, false);
  for (const gateCode of ['0', '4', 'A', 1]) {
    assert.equal(scanSchema.safeParse({ qrCode: qr, gateCode }).success, false, String(gateCode));
  }
});
