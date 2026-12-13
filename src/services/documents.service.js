// DOCUMENTS SERVICE: the files an applicant uploads for a sticker application.
//
// Every applicant uploads all four (DOCUMENT_TYPES): driver's licence, official receipt, school ID
// and certificate of registration. An admin can't approve the application until all four are there
// (checked in stickers.service.js approveApplication).
//
// Security rules:
//   - Only the applicant uploads, and only while the application is pending.
//   - Max DOCUMENT_MAX_BYTES (4 MB) per file; the route's body parser stops anything larger.
//   - The real type is read from the file's first bytes: PDF, JPEG or PNG only.
//   - Files get random names in storage; the uploader's file name is never stored or used.
//   - Only the applicant and admins can download a file, always as an attachment (see controller).
//   - Someone else's application answers "not found" (404), like everywhere else in the API.
import { randomUUID } from 'node:crypto';
import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MIME_TYPES,
  DOCUMENT_MIN_BYTES,
  DOCUMENT_TYPE,
  DOCUMENT_TYPES,
  ROLE,
  STICKER_STATUS,
} from '../config/constants.js';
import { pool } from '../db/index.js';
import { sniffMimeType } from '../utils/fileType.js';
import { HttpError } from '../utils/httpError.js';
import { getFile, putFile, removeFile } from './storage.service.js';

const NOT_FOUND = 'Sticker application not found.';
const DOC_NOT_FOUND = 'This document hasn\'t been uploaded yet.';
// Database value -> API name ('drivers_license' -> 'driversLicense').
const API_NAME = Object.fromEntries(Object.entries(DOCUMENT_TYPE).map(([api, db]) => [db, api]));

export const documentUrl = (applicationId, type) => `/api/sticker-applications/${applicationId}/documents/${type}`;

// { driversLicense: {...} | null, officialReceipt: ..., schoolId: ..., certificateOfRegistration: ... }
// for each application ID, read in ONE query (a list page never runs one query per row).
export async function requirementsFor(applicationIds) {
  const result = new Map(applicationIds.map((id) => [id, Object.fromEntries(DOCUMENT_TYPES.map((t) => [t, null]))]));
  if (applicationIds.length === 0) return result;
  const { rows } = await pool.query(
    `SELECT application_id, type, mime_type, size_bytes, created_at
       FROM application_documents WHERE application_id = ANY($1::uuid[])`,
    [applicationIds],
  );
  for (const row of rows) {
    const type = API_NAME[row.type];
    result.get(row.application_id)[type] = {
      url: documentUrl(row.application_id, type),
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      uploadedAt: row.created_at.toISOString(),
    };
  }
  return result;
}

// PUT /api/sticker-applications/:id/documents/:type (the applicant): saves or replaces one file.
export async function uploadDocument(actor, applicationId, type, body) {
  const { rows } = await pool.query('SELECT applicant_id, status FROM campus_stickers WHERE id = $1', [applicationId]);
  const app = rows[0];
  if (!app || (actor.role !== ROLE.ADMIN && app.applicant_id !== actor.id)) throw new HttpError(404, NOT_FOUND);
  if (app.applicant_id !== actor.id) throw new HttpError(403, 'Only the applicant can upload documents.');
  if (app.status !== STICKER_STATUS.PENDING) {
    throw new HttpError(409, `This application was already ${app.status}, so its documents can't change.`);
  }

  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new HttpError(400, 'Choose a file to upload (send the file itself as the request body).');
  }
  if (body.length < DOCUMENT_MIN_BYTES) {
    throw new HttpError(400, 'This file is too small to be a scan or photo. Upload the real PDF, JPG or PNG.');
  }
  if (body.length > DOCUMENT_MAX_BYTES) throw new HttpError(413, 'The file is larger than 4 MB.');
  const mimeType = sniffMimeType(body);
  if (!mimeType || !DOCUMENT_MIME_TYPES[mimeType]) {
    throw new HttpError(415, 'Upload a PDF, JPG or PNG file.');
  }

  // Store first, then record it. If recording fails, the new file is removed again.
  const key = `${applicationId}/${randomUUID()}`;
  await putFile(key, body, mimeType);

  let saved;
  try {
    // One statement: only saves while the application is still pending and still this user's, and
    // hands back the replaced file's key (if any) so it can be deleted afterwards.
    const result = await pool.query(
      `WITH old AS (
         SELECT storage_key FROM application_documents WHERE application_id = $1 AND type = $2
       )
       INSERT INTO application_documents (application_id, type, storage_key, mime_type, size_bytes, uploaded_by)
       SELECT s.id, $2, $3, $4, $5, $6 FROM campus_stickers s
        WHERE s.id = $1 AND s.status = $7 AND s.applicant_id = $6
       ON CONFLICT (application_id, type) DO UPDATE
         SET storage_key = EXCLUDED.storage_key, mime_type = EXCLUDED.mime_type,
             size_bytes = EXCLUDED.size_bytes, uploaded_by = EXCLUDED.uploaded_by, created_at = now()
       RETURNING created_at, (SELECT storage_key FROM old) AS old_key`,
      [applicationId, DOCUMENT_TYPE[type], key, mimeType, body.length, actor.id, STICKER_STATUS.PENDING],
    );
    saved = result.rows[0];
  } catch (err) {
    await removeFile(key).catch(() => {});
    throw err;
  }
  if (!saved) {
    // Reviewed between the check above and the save.
    await removeFile(key).catch(() => {});
    throw new HttpError(409, 'This application was reviewed meanwhile, so its documents can\'t change.');
  }
  if (saved.old_key) {
    // The replaced file isn't referenced any more. A failed delete only wastes space; log it.
    removeFile(saved.old_key).catch((err) => console.error('[documents] Could not delete a replaced file:', err.message));
  }
  return {
    type,
    url: documentUrl(applicationId, type),
    mimeType,
    sizeBytes: body.length,
    uploadedAt: saved.created_at.toISOString(),
  };
}

// GET /api/sticker-applications/:id/documents/:type (the applicant or an admin).
export async function downloadDocument(actor, applicationId, type) {
  const { rows } = await pool.query(
    `SELECT s.applicant_id, d.storage_key, d.mime_type
       FROM campus_stickers s
       LEFT JOIN application_documents d ON d.application_id = s.id AND d.type = $2
      WHERE s.id = $1`,
    [applicationId, DOCUMENT_TYPE[type]],
  );
  const row = rows[0];
  if (!row || (actor.role !== ROLE.ADMIN && row.applicant_id !== actor.id)) throw new HttpError(404, NOT_FOUND);
  if (!row.storage_key) throw new HttpError(404, DOC_NOT_FOUND);
  const buffer = await getFile(row.storage_key);
  return { buffer, mimeType: row.mime_type, fileName: `${type}.${DOCUMENT_MIME_TYPES[row.mime_type]}` };
}
