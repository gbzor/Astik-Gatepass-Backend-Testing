// Run with: npm test
// Signed sticker QR codes, masking of contact details, and the startup checks for STICKER_QR_SECRET
// and SMS_PROVIDER. No database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.DATABASE_URL ||= 'postgres://unused@localhost:1/unused';

const { stickerQrText, readStickerQr } = await import('../src/utils/stickerQr.js');
const { maskContacts, maskEmail, maskPhone } = await import('../src/utils/mask.js');
const { STICKER_QR_PREFIX } = await import('../src/config/constants.js');

test('a sticker QR code made by the server is read back; anything else is refused', () => {
  const text = stickerQrText('2026-0001');
  assert.match(text, /^ASTIK-STICKER:2026-0001\.[A-Za-z0-9_-]{22}$/);
  assert.equal(readStickerQr(text), '2026-0001');
  assert.equal(readStickerQr(`  ${text}  `), '2026-0001', 'spaces from the scanner are ignored');
  assert.equal(readStickerQr(text.replace(STICKER_QR_PREFIX, STICKER_QR_PREFIX.toLowerCase())), '2026-0001');

  const sig = text.split('.')[1];
  const refused = [
    `${STICKER_QR_PREFIX}2026-0001`, // unsigned (the old format)
    `${STICKER_QR_PREFIX}2026-0002.${sig}`, // signature of another sticker
    `${text.slice(0, -1)}${text.endsWith('A') ? 'B' : 'A'}`, // one character changed
    `${STICKER_QR_PREFIX}2026-0001.${sig}x`, // wrong length
    `OTHER:2026-0001.${sig}`,
    `${STICKER_QR_PREFIX}<script>.${sig}`,
    '',
    null,
  ];
  for (const bad of refused) assert.equal(readStickerQr(bad), null, String(bad));
});

test('contact details are masked inside provider errors', () => {
  assert.equal(maskPhone('+639171234567'), '+63917****567');
  assert.equal(maskEmail('juan@adnu.edu.ph'), 'j***@adnu.edu.ph');
  const text = maskContacts('550 <juan.cruz@adnu.edu.ph> unknown; To +639171234567 or 09171234567');
  assert.doesNotMatch(text, /juan\.cruz|1234567/);
  assert.equal(maskContacts('x'.repeat(50), 10).length, 10);
  assert.equal(maskContacts(null), null);
});

// Starts a fresh Node process that only loads env.js, with the given settings.
function startWith(settings) {
  const envFile = fileURLToPath(new URL('../src/config/env.js', import.meta.url));
  return spawnSync(process.execPath, ['-e', `import(${JSON.stringify(`file:///${envFile.replace(/\\/g, '/')}`)})`], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
      DATABASE_URL: 'postgres://unused@localhost:1/unused',
      CORS_ORIGINS: 'https://example.com',
      ...settings,
    },
    encoding: 'utf8',
  });
}

test('the server refuses to start with a mistyped SMS_PROVIDER or a missing production QR secret', () => {
  assert.equal(startWith({ SMS_PROVIDER: 'twilio' }).status, 0);
  const typo = startWith({ SMS_PROVIDER: 'twillio' });
  assert.notEqual(typo.status, 0);
  assert.match(typo.stderr, /SMS_PROVIDER must be one of/);

  const prod = startWith({ NODE_ENV: 'production' });
  assert.notEqual(prod.status, 0);
  assert.match(prod.stderr, /STICKER_QR_SECRET is missing/);
  assert.equal(startWith({ NODE_ENV: 'production', STICKER_QR_SECRET: 'q'.repeat(40) }).status, 0);
  assert.match(startWith({ STICKER_QR_SECRET: 'short' }).stderr, /STICKER_QR_SECRET is shorter/);
});
