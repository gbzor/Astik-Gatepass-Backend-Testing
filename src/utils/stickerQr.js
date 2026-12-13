// Signed sticker QR codes.
//
// The QR code printed on a sticker holds "ASTIK-STICKER:<sticker number>.<signature>", for example
// "ASTIK-STICKER:2026-0001.Xb3k...". The signature is an HMAC-SHA256 of the sticker number made with
// STICKER_QR_SECRET, which only the server knows. Sticker numbers are easy to guess (2026-0001,
// 2026-0002...), so without the signature anyone could print a working QR code for someone else's
// sticker. With it, a QR code made outside the system is refused at the gate.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import {
  STICKER_NUMBER_MAX_LENGTH,
  STICKER_NUMBER_PATTERN,
  STICKER_QR_PREFIX,
  STICKER_QR_SIGNATURE_BYTES,
  STICKER_QR_SIGNATURE_LENGTH,
  STICKER_QR_SIGNATURE_SEPARATOR,
} from '../config/constants.js';

function signature(stickerNumber) {
  return createHmac('sha256', env.stickerQrSecret)
    .update(`sticker:${stickerNumber}`)
    .digest()
    .subarray(0, STICKER_QR_SIGNATURE_BYTES);
}

// The text to put in a sticker's QR code.
export function stickerQrText(stickerNumber) {
  return `${STICKER_QR_PREFIX}${stickerNumber}${STICKER_QR_SIGNATURE_SEPARATOR}${signature(stickerNumber).toString('base64url')}`;
}

// The sticker number inside a scanned QR text, or null if the text isn't a QR code this server made
// (wrong shape, or a signature that doesn't match). Never throws.
export function readStickerQr(text) {
  if (typeof text !== 'string') return null;
  const value = text.trim();
  if (!value.toUpperCase().startsWith(STICKER_QR_PREFIX)) return null;

  const body = value.slice(STICKER_QR_PREFIX.length);
  const cut = body.lastIndexOf(STICKER_QR_SIGNATURE_SEPARATOR);
  if (cut <= 0) return null;
  const stickerNumber = body.slice(0, cut).toUpperCase();
  const given = body.slice(cut + 1);

  if (stickerNumber.length > STICKER_NUMBER_MAX_LENGTH || !STICKER_NUMBER_PATTERN.test(stickerNumber)) return null;
  if (given.length !== STICKER_QR_SIGNATURE_LENGTH || !/^[A-Za-z0-9_-]+$/.test(given)) return null;

  const expected = signature(stickerNumber);
  const actual = Buffer.from(given, 'base64url');
  // Compared in constant time, so the response time doesn't reveal how much of a guess was right.
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  return stickerNumber;
}
