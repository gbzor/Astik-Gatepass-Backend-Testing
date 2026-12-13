// Run with: npm test (no database needed for this file).
// Input rules for the parking area routes: the optional description.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARKING_AREA_DESCRIPTION_MAX_LENGTH } from '../src/config/constants.js';
import { createAreaSchema, updateAreaSchema } from '../src/validators/parking.schemas.js';

const area = { name: 'Main Gate Lot', latitude: 13.6295, longitude: 123.1945, capacity: 40 };

test('create: description is optional, trimmed, and empty text means none', () => {
  assert.equal(createAreaSchema.parse(area).description, undefined);
  assert.equal(createAreaSchema.parse({ ...area, description: '  Next to the library  ' }).description, 'Next to the library');
  assert.equal(createAreaSchema.parse({ ...area, description: 'Line 1\nLine 2' }).description, 'Line 1\nLine 2');
  assert.equal(createAreaSchema.parse({ ...area, description: '   ' }).description, null);
  assert.equal(createAreaSchema.parse({ ...area, description: null }).description, null);
});

test('description: at most the database limit, text only, no control characters', () => {
  const max = 'x'.repeat(PARKING_AREA_DESCRIPTION_MAX_LENGTH);
  assert.equal(createAreaSchema.safeParse({ ...area, description: max }).success, true);
  assert.equal(createAreaSchema.safeParse({ ...area, description: `${max}x` }).success, false);
  assert.equal(createAreaSchema.safeParse({ ...area, description: 'bad\u0000text' }).success, false);
  assert.equal(createAreaSchema.safeParse({ ...area, description: 'bad\u001btext' }).success, false);
  assert.equal(createAreaSchema.safeParse({ ...area, description: 123 }).success, false);
});

test('update: description alone is a valid change, and null or "" removes it', () => {
  assert.deepEqual(updateAreaSchema.parse({ description: 'Near gate 2' }), { description: 'Near gate 2' });
  assert.deepEqual(updateAreaSchema.parse({ description: null }), { description: null });
  assert.deepEqual(updateAreaSchema.parse({ description: '' }), { description: null });
  assert.equal(updateAreaSchema.safeParse({}).success, false);
});
