// STICKER APPLICATION SERVICE: submit, view, approve and reject campus sticker applications.
//
// Layers: routes -> controllers -> services -> db.
// Uses the shared connection pool from src/db/index.js (read-only import; that file is
// owned by the database developer) and the campus_stickers table from src/db/schema.sql.
// Every value is a $1, $2... parameter. Column names only come from the fixed lists below.
//
// Status rules (STICKER_STATUSES):
//   pending  -> approved   (admin gives a sticker number and, optionally, an expiry date)
//   pending  -> rejected   (admin gives a reason, shown to the applicant)
//   approved -> expired    (set by the database once expires_at passes; see expireStickers)
//   Admins can't change a reviewed application. A rejected or expired vehicle can apply again.
//
// Ownership rule: students and faculty only see their OWN applications. Someone else's
// application answers "not found" (404), so nobody can probe which IDs exist.
import {
  DAY_MS,
  DOCUMENT_TYPES,
  PAGE_SIZE_MAX,
  PG_ERROR,
  ROLE,
  ROLES_NEEDING_VERIFICATION,
  STICKER_SORT_FIELDS,
  STICKER_QR,
  STICKER_STATUS,
  STICKER_STATUSES,
  STICKER_VALIDITY_YEARS,
  WEEK_DAYS,
} from '../config/constants.js';
import QRCode from 'qrcode';
import { pool } from '../db/index.js';
import { HttpError } from '../utils/httpError.js';
import { likePattern, sortColumns } from '../utils/sql.js';
import { runInBackground } from '../utils/background.js';
import { isRoleVerified } from '../utils/roles.js';
import { stickerQrText } from '../utils/stickerQr.js';
import { requirementsFor } from './documents.service.js';
import {
  notifyStickerApproved,
  notifyStickerExpiring,
  notifyStickerRejected,
  notifyStickerSubmitted,
} from './notify.service.js';

const NOT_FOUND = 'Sticker application not found.';
const VEHICLE_NOT_FOUND = 'Vehicle not found.';
const VEHICLE_INACTIVE = 'This vehicle is deactivated, so it can\'t get a sticker.';
const ALREADY_OPEN = 'This vehicle already has a pending or approved sticker application.';
const STICKER_TAKEN = 'That sticker number is already assigned to another vehicle.';

// One application, with its vehicle, the applicant's public details and the reviewer's name.
// Named columns only, so the password hash is never read.
const SELECT_APPLICATION = `
  SELECT s.id, s.vehicle_id, s.applicant_id, s.status, s.sticker_number, s.expires_at,
         s.reviewed_by, s.reviewed_at, s.rejection_reason, s.created_at, s.updated_at, s.allowed_days,
         v.plate_number, v.type AS vehicle_type, v.make AS vehicle_make, v.model AS vehicle_model,
         v.color AS vehicle_color, v.is_active AS vehicle_is_active,
         a.first_name AS applicant_first_name, a.last_name AS applicant_last_name,
         a.school_id AS applicant_school_id, a.email AS applicant_email, a.role AS applicant_role,
         a.role_verified_at AS applicant_role_verified_at,
         a.contact_number AS applicant_contact_number, a.program AS applicant_program,
         a.year_level AS applicant_year_level, a.department AS applicant_department,
         a.faculty_position AS applicant_position, a.license_number AS applicant_license_number,
         r.first_name AS reviewer_first_name, r.last_name AS reviewer_last_name
    FROM campus_stickers s
    JOIN vehicles v ON v.id = s.vehicle_id
    JOIN users a ON a.id = s.applicant_id
    LEFT JOIN users r ON r.id = s.reviewed_by`;

// Joins needed by the admin list's filters and search (no reviewer join: it isn't searched).
const LIST_FROM = `
    FROM campus_stickers s
    JOIN vehicles v ON v.id = s.vehicle_id
    JOIN users a ON a.id = s.applicant_id`;

// API sort name (STICKER_SORT_FIELDS in constants.js) -> database column. Only these can be sorted on.
const SORTABLE = sortColumns(STICKER_SORT_FIELDS, {
  createdAt: 's.created_at',
  reviewedAt: 's.reviewed_at',
  status: 's.status',
  plateNumber: 'v.plate_number',
  stickerNumber: 's.sticker_number',
  expiresAt: 's.expires_at',
});

const isAdmin = (user) => user.role === ROLE.ADMIN;
const UNVERIFIED_APPLICANT = 'An admin must confirm your faculty role before you can apply for a sticker. '
  + 'Please bring your faculty ID to the HR Office.';

// ISO day numbers from the database (1 = Monday) <-> API names ('mon').
const toDayNames = (days) => (days ? [...days].sort((a, b) => a - b).map((d) => WEEK_DAYS[d - 1]) : null);
const toDayNumbers = (names) => [...new Set(names)].map((name) => WEEK_DAYS.indexOf(name) + 1).sort((a, b) => a - b);
const iso = (date) => (date ? date.toISOString() : null);

// Calculates sticker expiry exactly 2 years from approval date.
export function calculateTwoYearExpiry(fromDate = new Date()) {
  const expiry = new Date(fromDate);
  expiry.setFullYear(expiry.getFullYear() + STICKER_VALIDITY_YEARS);
  return expiry;
}

// Determines the renewal reminder tier (3 months or 1 month) based on the remaining days until expiry.
// Returns 3 for ~3 months (85-95 days), 1 for ~1 month (25-35 days), or null if outside reminder windows.
export function getRenewalReminderTier(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const expiry = new Date(expiresAt);
  if (Number.isNaN(expiry.getTime())) return null;
  const nowDate = new Date(now);
  const diffMs = expiry.getTime() - nowDate.getTime();
  if (diffMs <= 0) return null; // already expired
  const days = Math.round(diffMs / DAY_MS);

  if (days >= 25 && days <= 35) {
    return 1;
  }
  if (days >= 85 && days <= 95) {
    return 3;
  }
  return null;
}

// Database row (snake_case) -> app object (camelCase). Applicant and reviewer details are
// only added for admins: applicants already know who they are, and reviewers stay private.
function toApplication(row, { forAdmin = false } = {}) {
  return {
    id: row.id,
    status: row.status,
    vehicleId: row.vehicle_id,
    applicantId: row.applicant_id,
    stickerNumber: row.sticker_number,
    expiresAt: iso(row.expires_at),
    rejectionReason: row.rejection_reason,
    reviewedAt: iso(row.reviewed_at),
    // Sticker restriction: the days it may enter campus, e.g. ['mon', ..., 'fri']. null = every day.
    allowedDays: toDayNames(row.allowed_days),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    vehicle: {
      id: row.vehicle_id,
      plateNumber: row.plate_number,
      type: row.vehicle_type,
      make: row.vehicle_make,
      model: row.vehicle_model,
      color: row.vehicle_color,
      isActive: row.vehicle_is_active,
    },
    ...(forAdmin && {
      applicant: {
        id: row.applicant_id,
        firstName: row.applicant_first_name,
        lastName: row.applicant_last_name,
        fullName: `${row.applicant_first_name} ${row.applicant_last_name}`,
        schoolId: row.applicant_school_id,
        email: row.applicant_email,
        role: row.applicant_role,
        // false = an admin still has to confirm this faculty role before approving (PATCH /users/:id/verify-role).
        roleVerified: isRoleVerified(row.applicant_role, row.applicant_role_verified_at),
        // Personal details for the reviewing admin only (never sent to other users).
        contactNumber: row.applicant_contact_number ?? null,
        program: row.applicant_program ?? null,
        yearLevel: row.applicant_year_level ?? null,
        department: row.applicant_department ?? null,
        position: row.applicant_position ?? null,
        licenseNumber: row.applicant_license_number ?? null,
      },
      reviewedBy: row.reviewed_by
        ? {
          id: row.reviewed_by,
          fullName: row.reviewer_first_name ? `${row.reviewer_first_name} ${row.reviewer_last_name}` : null,
        }
        : null,
    }),
  };
}

// Adds `requirements` (the uploaded documents, with download links) to each application,
// using one query for the whole list.
async function withRequirements(applications) {
  const docs = await requirementsFor(applications.map((a) => a.id));
  return applications.map((a) => ({ ...a, requirements: docs.get(a.id) }));
}

// Loads one application if this user may see it; otherwise "not found".
async function findAccessible(actor, id) {
  const { rows } = await pool.query(`${SELECT_APPLICATION} WHERE s.id = $1`, [id]);
  const row = rows[0];
  if (!row || (!isAdmin(actor) && row.applicant_id !== actor.id)) {
    throw new HttpError(404, NOT_FOUND);
  }
  return row;
}

// POST /api/sticker-applications: apply for a sticker for one of your own, active vehicles.
// One INSERT ... SELECT checks ownership and "active" and saves in a single step, so a vehicle
// can't change owner or be deactivated between the check and the save.
// The database allows only ONE pending or approved application per vehicle (a unique index),
// which also stops two requests sent at the same moment from both getting through.
export async function submitApplication(applicant, { vehicleId }) {
  // Anyone can choose "faculty" at sign-up, so the role must be confirmed first (faculty-only sections).
  if (!isRoleVerified(applicant.role, applicant.roleVerifiedAt)) throw new HttpError(403, UNVERIFIED_APPLICANT);
  let id;
  try {
    const { rows } = await pool.query(
      `INSERT INTO campus_stickers (vehicle_id, applicant_id)
       SELECT v.id, v.owner_id FROM vehicles v
        WHERE v.id = $1 AND v.owner_id = $2 AND v.is_active
       RETURNING id`,
      [vehicleId, applicant.id],
    );
    id = rows[0]?.id;
  } catch (err) {
    if (err.code === PG_ERROR.UNIQUE_VIOLATION) throw new HttpError(409, ALREADY_OPEN);
    if (err.code === PG_ERROR.FOREIGN_KEY_VIOLATION) throw new HttpError(404, VEHICLE_NOT_FOUND); // deleted meanwhile
    throw err;
  }

  if (!id) {
    // Nothing saved: say why, without revealing other people's vehicles.
    const { rows } = await pool.query('SELECT owner_id, is_active FROM vehicles WHERE id = $1', [vehicleId]);
    if (!rows[0] || rows[0].owner_id !== applicant.id) throw new HttpError(404, VEHICLE_NOT_FOUND);
    throw new HttpError(409, VEHICLE_INACTIVE);
  }
  const [application] = await withRequirements([toApplication(await findAccessible(applicant, id))]);
  runInBackground(notifyStickerSubmitted(application), `sticker-submitted email/SMS ${application.id}`);
  return application;
}

// GET /api/sticker-applications/mine: your own applications, newest first.
// At most PAGE_SIZE_MAX rows (a user has at most MAX_VEHICLES_PER_USER vehicles, so this is plenty).
export async function listOwnApplications(applicantId, { status }) {
  const params = [applicantId];
  const statusSql = status ? `AND s.status = $${params.push(status)}` : '';
  const { rows } = await pool.query(
    `${SELECT_APPLICATION} WHERE s.applicant_id = $1 ${statusSql}
      ORDER BY s.created_at DESC, s.id LIMIT ${PAGE_SIZE_MAX}`,
    params,
  );
  return withRequirements(rows.map((row) => toApplication(row)));
}

// GET /api/sticker-applications (admin): search, filter, sort and page through every application.
export async function listApplications({
  status, applicantRole, applicantId, vehicleId, q, from, to, sort, order, page, limit,
}) {
  const params = [];
  const where = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (status) where.push(`s.status = ${add(status)}`);
  if (applicantRole) where.push(`a.role = ${add(applicantRole)}`);
  if (applicantId) where.push(`s.applicant_id = ${add(applicantId)}`);
  if (vehicleId) where.push(`s.vehicle_id = ${add(vehicleId)}`);
  if (from) where.push(`s.created_at >= ${add(from)}`);
  if (to) where.push(`s.created_at <= ${add(to)}`);
  if (q) {
    const p = add(likePattern(q));
    where.push(`(v.plate_number ILIKE ${p} OR s.sticker_number ILIKE ${p}
      OR a.first_name ILIKE ${p} OR a.last_name ILIKE ${p}
      OR (a.first_name || ' ' || a.last_name) ILIKE ${p} OR a.school_id ILIKE ${p})`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // Sort column and direction come from fixed lists (validated), never raw user text.
  const orderSql = `ORDER BY ${SORTABLE[sort]} ${order === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, s.id`;

  const countResult = await pool.query(`SELECT count(*)::int AS total ${LIST_FROM} ${whereSql}`, params);
  const { rows } = await pool.query(
    `${SELECT_APPLICATION} ${whereSql} ${orderSql} LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`,
    params,
  );
  return {
    applications: await withRequirements(rows.map((row) => toApplication(row, { forAdmin: true }))),
    total: countResult.rows[0].total,
  };
}

// GET /api/sticker-applications/counts (admin): how many applications have each status, in one
// query (the admin's Applicants page used to send one request per status).
export async function statusCounts() {
  const { rows } = await pool.query('SELECT status, count(*)::int AS n FROM campus_stickers GROUP BY status');
  const counts = Object.fromEntries(STICKER_STATUSES.map((st) => [st, 0]));
  for (const row of rows) counts[row.status] = row.n;
  return { ...counts, total: rows.reduce((sum, row) => sum + row.n, 0) };
}

// GET /api/sticker-applications/:id: the applicant, or an admin.
export async function getApplication(actor, id) {
  const [application] = await withRequirements([toApplication(await findAccessible(actor, id), { forAdmin: isAdmin(actor) })]);
  return application;
}

// GET /api/sticker-applications/:id/qr: the sticker's QR code as a PNG image, for printing on
// the sticker and scanning at the gate. Admins, or the applicant for their own sticker.
// The code holds only STICKER_QR_PREFIX + the sticker number (no personal data).
export async function stickerQrPng(actor, id) {
  const row = await findAccessible(actor, id);
  if (row.status !== STICKER_STATUS.APPROVED || row.expires_at <= new Date()) {
    throw new HttpError(409, 'Only an approved, unexpired sticker has a QR code.');
  }
  // Signed, so a QR code printed with a guessed sticker number is refused at the gate.
  const png = await QRCode.toBuffer(stickerQrText(row.sticker_number), {
    type: 'png',
    width: STICKER_QR.widthPx,
    margin: STICKER_QR.margin,
    errorCorrectionLevel: STICKER_QR.errorCorrectionLevel,
  });
  return { png, stickerNumber: row.sticker_number };
}

// Shared by approve and reject. The UPDATE only matches a PENDING application, so if two
// admins review at the same moment, exactly one wins and the other gets 409.
// Parameters: $1 id, $2 admin id, $3 'pending', then the caller's own from $4.
async function review(admin, id, {
  setSql, params, requireActiveVehicle, requireVerifiedApplicant = false, requireDocuments = false,
}) {
  const vehicleSql = requireActiveVehicle
    ? 'AND EXISTS (SELECT 1 FROM vehicles v WHERE v.id = s.vehicle_id AND v.is_active)'
    : '';
  // The role check is part of the same UPDATE, so a role change can't slip in between check and approval.
  const roleSql = requireVerifiedApplicant
    ? `AND EXISTS (SELECT 1 FROM users a WHERE a.id = s.applicant_id
                    AND (a.role <> ALL($${params.length + 4}::text[]) OR a.role_verified_at IS NOT NULL))`
    : '';
  const roleParams = requireVerifiedApplicant ? [ROLES_NEEDING_VERIFICATION] : [];
  // All required documents uploaded (one row per type, so the count tells). Same UPDATE, so a
  // document can't disappear between the check and the approval.
  const docsSql = requireDocuments
    ? `AND (SELECT count(*) FROM application_documents d WHERE d.application_id = s.id) >= ${DOCUMENT_TYPES.length}`
    : '';
  let updated;
  try {
    const { rowCount } = await pool.query(
      `UPDATE campus_stickers s
          SET ${setSql}, reviewed_by = $2, reviewed_at = now()
        WHERE s.id = $1 AND s.status = $3 ${vehicleSql} ${roleSql} ${docsSql}`,
      [id, admin.id, STICKER_STATUS.PENDING, ...params, ...roleParams],
    );
    updated = rowCount > 0;
  } catch (err) {
    if (err.code === PG_ERROR.UNIQUE_VIOLATION) throw new HttpError(409, STICKER_TAKEN);
    if (err.code === PG_ERROR.FOREIGN_KEY_VIOLATION) {
      // reviewed_by must point at admin_accounts; an admin without that row can't review.
      console.error(`[stickers] admin ${admin.id} has no admin_accounts row; review refused.`);
      throw new HttpError(403, 'Your admin account isn\'t set up to review applications yet.');
    }
    throw err;
  }

  if (!updated) {
    // Nothing changed: explain why.
    const { rows } = await pool.query(
      `SELECT s.status, v.is_active, a.role, a.role_verified_at,
              (SELECT count(*)::int FROM application_documents d WHERE d.application_id = s.id) AS documents
         FROM campus_stickers s
         JOIN vehicles v ON v.id = s.vehicle_id
         JOIN users a ON a.id = s.applicant_id
        WHERE s.id = $1`,
      [id],
    );
    if (!rows[0]) throw new HttpError(404, NOT_FOUND);
    if (rows[0].status !== STICKER_STATUS.PENDING) throw new HttpError(409, `This application was already ${rows[0].status}.`);
    if (requireVerifiedApplicant && !isRoleVerified(rows[0].role, rows[0].role_verified_at)) {
      throw new HttpError(409, 'Confirm the applicant\'s faculty role first (PATCH /api/users/:id/verify-role), '
        + 'or change it to student if the claim is false.');
    }
    if (requireDocuments && rows[0].documents < DOCUMENT_TYPES.length) {
      throw new HttpError(409, 'The applicant hasn\'t uploaded all required documents yet.');
    }
    throw new HttpError(409, VEHICLE_INACTIVE);
  }
  return getApplication(admin, id);
}

// PATCH /api/sticker-applications/:id/approve (admin): issues the sticker.
// The database requires a sticker number and an expiry date on every approved sticker.
// If expiresAt is not provided, defaults to exactly 2 years upon approval.
// allowedDays (optional): the sticker restriction, e.g. ['mon','tue','wed','thu','fri']. Left out =
// every day. The gate refuses entry on other days (parking.service.js entryCheck).
// All four documents must be uploaded first.
export async function approveApplication(admin, id, { stickerNumber, expiresAt, allowedDays } = {}) {
  const finalExpiry = expiresAt ? new Date(expiresAt) : calculateTwoYearExpiry();
  const days = allowedDays?.length ? toDayNumbers(allowedDays) : null;
  const application = await review(admin, id, {
    setSql: 'status = $4, sticker_number = $5, expires_at = $6, allowed_days = $7::smallint[], rejection_reason = NULL',
    params: [STICKER_STATUS.APPROVED, stickerNumber, finalExpiry, days],
    requireActiveVehicle: true,
    requireVerifiedApplicant: true,
    requireDocuments: true,
  });
  runInBackground(notifyStickerApproved(application), `sticker-approved email/SMS ${application.id}`);
  return application;
}

// PATCH /api/sticker-applications/:id/reject (admin): the reason is shown to the applicant.
export async function rejectApplication(admin, id, { reason }) {
  const application = await review(admin, id, {
    setSql: 'status = $4, rejection_reason = $5, sticker_number = NULL, expires_at = NULL',
    params: [STICKER_STATUS.REJECTED, reason],
    requireActiveVehicle: false,
  });
  runInBackground(notifyStickerRejected(application), `sticker-rejected email/SMS ${application.id}`);
  return application;
}

// Finds approved stickers expiring in the reminder windows (default 3 months and 1 month),
// and dispatches renewal reminder notifications to the vehicle owners.
export async function sendExpirationReminders({ now = new Date(), targetMonths } = {}) {
  const targetDate = new Date(now);
  const { rows } = await pool.query(
    `${SELECT_APPLICATION} WHERE s.status = $1 AND s.expires_at > $2 ORDER BY s.expires_at ASC`,
    [STICKER_STATUS.APPROVED, targetDate],
  );

  const sent = [];
  for (const row of rows) {
    const tier = getRenewalReminderTier(row.expires_at, targetDate);
    if (!tier) continue;
    if (targetMonths && tier !== targetMonths) continue;

    const application = toApplication(row);
    try {
      await notifyStickerExpiring(application, tier);
      sent.push({
        id: application.id,
        stickerNumber: application.stickerNumber,
        applicantId: application.applicantId,
        monthsRemaining: tier,
      });
    } catch (err) {
      console.error(`[stickers] Failed to send renewal reminder for application ${application.id}:`, err.message);
    }
  }

  return {
    processed: rows.length,
    sentCount: sent.length,
    sent,
  };
}

// Marks every approved sticker whose expires_at has passed as 'expired', using the database's
// expire_stickers() function (schema.sql). Safe to run any time; returns how many changed.
export async function expireStickers() {
  const { rows } = await pool.query('SELECT expire_stickers() AS changed');
  return rows[0].changed;
}

// Runs expireStickers now and then every intervalMs. A failure (for example the database is
// briefly unreachable) is logged and retried next time; it never stops the server.
// Returns a function that stops the job (used on shutdown).
export function startStickerExpiryJob(intervalMs) {
  const run = () => expireStickers()
    .then((changed) => { if (changed > 0) console.log(`[stickers] Marked ${changed} sticker(s) as expired.`); })
    .catch((err) => console.error('[stickers] Sticker expiry job failed:', err.message));
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref(); // don't keep the process alive just for this job
  return () => clearInterval(timer);
}
