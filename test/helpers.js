// Shared bits for the API tests (no tests in here).
import assert from 'node:assert/strict';

// The sign-up details each role must send (lists in src/config/constants.js).
const SIGNUP_DETAILS = {
  student: { program: 'BSIT', yearLevel: '2nd Year' },
  faculty: { department: 'College of Computer Studies', position: 'Instructor' },
};
export const signupDetails = (role) => SIGNUP_DETAILS[role] ?? {};

// Smallest files the upload check accepts: the right first bytes, padded to the minimum size.
const pad = (head) => Buffer.concat([Buffer.from(head), Buffer.alloc(200, 0x20)]);
export const SAMPLE_FILES = {
  png: pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: pad([0xff, 0xd8, 0xff, 0xe0]),
  pdf: pad(Buffer.from('%PDF-1.7\n')),
  html: pad(Buffer.from('<!doctype html><script>alert(1)</script>')),
};

export const DOCUMENTS = ['driversLicense', 'officialReceipt', 'schoolId', 'certificateOfRegistration'];

// PUT one document as the raw request body.
export function uploadDocument(base, applicationId, type, cookie, body = SAMPLE_FILES.png, contentType = 'image/png') {
  return fetch(`${base}/sticker-applications/${applicationId}/documents/${type}`, {
    method: 'PUT',
    headers: { 'Content-Type': contentType, ...(cookie && { Cookie: cookie }) },
    body,
  });
}

// Uploads all four required documents (needed before an admin can approve).
export async function uploadAllDocuments(base, applicationId, cookie) {
  for (const type of DOCUMENTS) {
    const res = await uploadDocument(base, applicationId, type, cookie);
    assert.equal(res.status, 201, `${type}: ${await res.text()}`);
  }
}
