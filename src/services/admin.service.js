// ADMIN DASHBOARD SERVICE: summary counts and the recent activities feed.
//
// Layers: routes -> controllers -> services -> db.
// Read-only: uses the shared connection pool from src/db/index.js (owned by the database
// developer) and only runs SELECT queries. Every value is a $1, $2... parameter.
//
// The activity feed is built from the time stamps the main tables already keep
// (users.created_at, vehicles.created_at, campus_stickers.created_at / reviewed_at), so it
// works on any version of the schema and needs no extra table.
import {
  ACTIVITY_TYPE,
  CAMPUS_UTC_OFFSET,
  GUARD_ACTIVE_WITHIN_MINUTES,
  DASHBOARD_EXPIRING_WITHIN_DAYS,
  DASHBOARD_NEW_WITHIN_DAYS,
  MEMBER_ROLES,
  ROLES_NEEDING_VERIFICATION,
  ROLE,
  STICKER_STATUS,
  STICKER_STATUSES,
  USER_STATUS,
  VEHICLE_TYPES,
} from '../config/constants.js';
import { pool } from '../db/index.js';
import { likePattern } from '../utils/sql.js';

// { car: 0, motorcycle: 0, ... } so the frontend always gets every key, even with no rows.
const zeroCounts = (keys) => Object.fromEntries(keys.map((key) => [key, 0]));

async function userCounts() {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE role = $1)::int AS students,
            count(*) FILTER (WHERE role = $2)::int AS faculty,
            count(*) FILTER (WHERE role = $3)::int AS admins,
            count(*) FILTER (WHERE role = $7)::int AS guards,
            count(*) FILTER (WHERE status = $4)::int AS active,
            count(*) FILTER (WHERE status = $5)::int AS disabled,
            count(*) FILTER (WHERE created_at >= now() - $6::int * interval '1 day')::int AS new_recently,
            count(*) FILTER (WHERE role = ANY($8::text[]) AND role_verified_at IS NULL)::int AS awaiting_role_check
       FROM users`,
    [ROLE.STUDENT, ROLE.FACULTY, ROLE.ADMIN, USER_STATUS.ACTIVE, USER_STATUS.DISABLED, DASHBOARD_NEW_WITHIN_DAYS,
      ROLE.GUARD, ROLES_NEEDING_VERIFICATION],
  );
  const r = rows[0];
  return {
    total: r.total,
    byRole: {
      [ROLE.STUDENT]: r.students, [ROLE.FACULTY]: r.faculty, [ROLE.ADMIN]: r.admins, [ROLE.GUARD]: r.guards,
    },
    byStatus: { [USER_STATUS.ACTIVE]: r.active, [USER_STATUS.DISABLED]: r.disabled },
    // Accounts (e.g. new faculty) whose role an admin still has to confirm: GET /api/users?roleVerified=false
    awaitingRoleVerification: r.awaiting_role_check,
    newRecently: r.new_recently,
  };
}

async function vehicleCounts() {
  const { rows } = await pool.query(
    `SELECT type, is_active, count(*)::int AS n,
            count(*) FILTER (WHERE created_at >= now() - $1::int * interval '1 day')::int AS new_recently
       FROM vehicles GROUP BY type, is_active`,
    [DASHBOARD_NEW_WITHIN_DAYS],
  );
  const result = { total: 0, active: 0, deactivated: 0, byType: zeroCounts(VEHICLE_TYPES), newRecently: 0 };
  for (const row of rows) {
    result.total += row.n;
    if (row.is_active) result.active += row.n;
    else result.deactivated += row.n;
    result.byType[row.type] = (result.byType[row.type] ?? 0) + row.n;
    result.newRecently += row.new_recently;
  }
  return result;
}

async function stickerCounts() {
  const [byStatus, validity] = await Promise.all([
    pool.query('SELECT status, count(*)::int AS n FROM campus_stickers GROUP BY status'),
    // An approved sticker is "valid" until expires_at. Expired = marked 'expired' by the
    // database, or approved but past expires_at (the scheduled job hasn't run yet).
    pool.query(
      `SELECT count(*) FILTER (WHERE status = $1 AND expires_at > now())::int AS valid,
              count(*) FILTER (WHERE status = $1 AND expires_at > now()
                               AND expires_at <= now() + $3::int * interval '1 day')::int AS expiring_soon,
              count(*) FILTER (WHERE status = $2
                               OR (status = $1 AND expires_at <= now()))::int AS expired
         FROM campus_stickers WHERE status IN ($1, $2)`,
      [STICKER_STATUS.APPROVED, STICKER_STATUS.EXPIRED, DASHBOARD_EXPIRING_WITHIN_DAYS],
    ),
  ]);
  const counts = zeroCounts(STICKER_STATUSES);
  let total = 0;
  for (const row of byStatus.rows) {
    counts[row.status] = row.n;
    total += row.n;
  }
  const v = validity.rows[0];
  return {
    total,
    byStatus: counts,
    validStickers: v.valid,
    expiringSoon: v.expiring_soon,
    expiredStickers: v.expired,
  };
}

async function parkingCounts() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM parking_areas WHERE is_active) AS active_areas,
            (SELECT coalesce(sum(capacity), 0)::int FROM parking_areas WHERE is_active) AS capacity,
            (SELECT count(*)::int FROM parking_records WHERE exited_at IS NULL) AS parked_now`,
  );
  const r = rows[0];
  return {
    activeAreas: r.active_areas,
    totalCapacity: r.capacity,
    currentlyParked: r.parked_now,
    availableSlots: Math.max(0, r.capacity - r.parked_now),
  };
}

// GET /api/admin/dashboard: every count the admin dashboard cards need, in one response.
export async function getDashboardStats() {
  const [users, vehicles, stickerApplications, parking] = await Promise.all([
    userCounts(), vehicleCounts(), stickerCounts(), parkingCounts(),
  ]);
  return {
    users,
    vehicles,
    stickerApplications,
    parking,
    settings: { newWithinDays: DASHBOARD_NEW_WITHIN_DAYS, expiringWithinDays: DASHBOARD_EXPIRING_WITHIN_DAYS },
    generatedAt: new Date().toISOString(),
  };
}

// One row per event, from four sources. Column names and SQL are fixed here; the activity
// type names and roles are parameters $1..$6. Admin sign-ups (the seeded admin) are left out.
const ACTIVITY_SQL = `
  SELECT $1::text AS type, u.created_at AS occurred_at, u.id AS record_id,
         u.id AS actor_id, u.first_name AS actor_first, u.last_name AS actor_last, u.role AS actor_role,
         NULL::uuid AS applicant_id, NULL::text AS applicant_first, NULL::text AS applicant_last,
         NULL::text AS plate_number, NULL::text AS sticker_number
    FROM users u WHERE u.role = ANY($6::text[])
  UNION ALL
  SELECT $2::text, v.created_at, v.id,
         o.id, o.first_name, o.last_name, o.role,
         NULL, NULL, NULL,
         v.plate_number, NULL
    FROM vehicles v JOIN users o ON o.id = v.owner_id
  UNION ALL
  SELECT $3::text, s.created_at, s.id,
         a.id, a.first_name, a.last_name, a.role,
         NULL, NULL, NULL,
         v.plate_number, NULL
    FROM campus_stickers s JOIN vehicles v ON v.id = s.vehicle_id JOIN users a ON a.id = s.applicant_id
  UNION ALL
  SELECT CASE WHEN s.status = $7 THEN $5::text ELSE $4::text END, s.reviewed_at, s.id,
         r.id, r.first_name, r.last_name, r.role,
         a.id, a.first_name, a.last_name,
         v.plate_number, s.sticker_number
    FROM campus_stickers s
    JOIN vehicles v ON v.id = s.vehicle_id
    JOIN users a ON a.id = s.applicant_id
    LEFT JOIN users r ON r.id = s.reviewed_by
   WHERE s.reviewed_at IS NOT NULL`;

const fullName = (first, last) => (first ? `${first} ${last}` : null);

function toActivity(row) {
  return {
    id: `${row.type}:${row.record_id}`, // stable key for lists in the frontend
    type: row.type,
    occurredAt: row.occurred_at.toISOString(),
    recordId: row.record_id, // the user, vehicle or sticker application the event is about
    actor: row.actor_id
      ? { id: row.actor_id, fullName: fullName(row.actor_first, row.actor_last), role: row.actor_role }
      : null,
    applicant: row.applicant_id ? { id: row.applicant_id, fullName: fullName(row.applicant_first, row.applicant_last) } : null,
    plateNumber: row.plate_number,
    stickerNumber: row.sticker_number,
  };
}

// GET /api/admin/activities: newest events first, with optional type and date filters.
export async function listActivities({ type, from, to, page, limit }) {
  const params = [
    ACTIVITY_TYPE.USER_REGISTERED,
    ACTIVITY_TYPE.VEHICLE_REGISTERED,
    ACTIVITY_TYPE.STICKER_SUBMITTED,
    ACTIVITY_TYPE.STICKER_APPROVED,
    ACTIVITY_TYPE.STICKER_REJECTED,
    MEMBER_ROLES,
    STICKER_STATUS.REJECTED,
  ];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  const where = [];
  if (type) where.push(`type = ${add(type)}`);
  if (from) where.push(`occurred_at >= ${add(from)}`);
  if (to) where.push(`occurred_at <= ${add(to)}`);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const countResult = await pool.query(`SELECT count(*)::int AS total FROM (${ACTIVITY_SQL}) a ${whereSql}`, params);
  const { rows } = await pool.query(
    `SELECT * FROM (${ACTIVITY_SQL}) a ${whereSql}
      ORDER BY occurred_at DESC, type, record_id
      LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`,
    params,
  );
  return { activities: rows.map(toActivity), total: countResult.rows[0].total };
}

// ─── Gate guards ────────────────────────────────────────────────────────────────

// Midnight today in campus time (Asia/Manila, UTC+8), as a Date. "Today" on the Guards page.
export function campusDayStart(now = new Date()) {
  const offsetMs = Number(CAMPUS_UTC_OFFSET.slice(0, 3)) * 60 * 60 * 1000;
  const day = new Date(now.getTime() + offsetMs).toISOString().slice(0, 10);
  return new Date(`${day}T00:00:00.000${CAMPUS_UTC_OFFSET}`);
}

// GET /api/admin/guards (admin): every gate guard with what they recorded today, their last scan
// and the gate it was at, plus summary counts for the page's cards.
// "On duty" = recorded an entry or exit in the last GUARD_ACTIVE_WITHIN_MINUTES minutes.
// Read-only. Every value is a $n parameter; no passwords or tokens are selected.
export async function listGuards({ status, q, page, limit }) {
  const dayStart = campusDayStart();
  const params = [ROLE.GUARD, dayStart, GUARD_ACTIVE_WITHIN_MINUTES, USER_STATUS.ACTIVE];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  // One row per guard: today's entries and exits, their latest entry/exit, and the gate of their
  // latest scan that named one.
  const activity = `
    WITH events AS (
      SELECT entry_recorded_by AS guard_id, entered_at AS at, entry_gate_id AS gate_id, 'entry' AS kind
        FROM parking_records WHERE entry_recorded_by IS NOT NULL
      UNION ALL
      SELECT exit_recorded_by, exited_at, exit_gate_id, 'exit'
        FROM parking_records WHERE exit_recorded_by IS NOT NULL
    ),
    stats AS (
      SELECT guard_id,
             count(*) FILTER (WHERE kind = 'entry' AND at >= $2)::int AS entries_today,
             count(*) FILTER (WHERE kind = 'exit'  AND at >= $2)::int AS exits_today,
             max(at) AS last_active_at
        FROM events GROUP BY guard_id
    ),
    latest AS (
      SELECT DISTINCT ON (guard_id) guard_id, gate_id FROM events
       WHERE gate_id IS NOT NULL ORDER BY guard_id, at DESC
    )`;

  const where = ['u.role = $1'];
  if (status) where.push(`u.status = ${add(status)}`);
  if (q) {
    const p = add(likePattern(q));
    where.push(`((u.first_name || ' ' || u.last_name) ILIKE ${p} OR u.email ILIKE ${p} OR u.school_id ILIKE ${p})`);
  }
  const whereSql = where.join(' AND ');

  const [list, summary] = await Promise.all([
    pool.query(
      `${activity}
       SELECT u.id, u.status, u.first_name, u.last_name, u.email, u.school_id, u.contact_number, u.created_at,
              COALESCE(s.entries_today, 0) AS entries_today, COALESCE(s.exits_today, 0) AS exits_today,
              s.last_active_at, g.code AS gate_code, g.name AS gate_name,
              (s.last_active_at >= now() - $3::int * interval '1 minute') AS on_duty,
              count(*) OVER ()::int AS total
         FROM users u
         LEFT JOIN stats s ON s.guard_id = u.id
         LEFT JOIN latest l ON l.guard_id = u.id
         LEFT JOIN gates g ON g.id = l.gate_id
        WHERE ${whereSql}
        ORDER BY (u.status = $4) DESC, s.last_active_at DESC NULLS LAST, u.last_name, u.first_name, u.id
        LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`,
      params,
    ),
    pool.query(
      `${activity}
       SELECT count(*)::int AS total,
              count(*) FILTER (WHERE u.status = $4)::int AS active,
              count(*) FILTER (WHERE u.status = $5)::int AS disabled,
              count(*) FILTER (WHERE s.last_active_at >= now() - $3::int * interval '1 minute')::int AS on_duty,
              COALESCE(sum(s.entries_today), 0)::int AS entries_today,
              COALESCE(sum(s.exits_today), 0)::int AS exits_today
         FROM users u LEFT JOIN stats s ON s.guard_id = u.id
        WHERE u.role = $1`,
      [ROLE.GUARD, dayStart, GUARD_ACTIVE_WITHIN_MINUTES, USER_STATUS.ACTIVE, USER_STATUS.DISABLED],
    ),
  ]);

  const sum = summary.rows[0];
  return {
    summary: {
      total: sum.total,
      active: sum.active,
      disabled: sum.disabled,
      onDuty: sum.on_duty,
      entriesToday: sum.entries_today,
      exitsToday: sum.exits_today,
      dayStart: dayStart.toISOString(),
      activeWithinMinutes: GUARD_ACTIVE_WITHIN_MINUTES,
    },
    guards: list.rows.map((row) => ({
      id: row.id,
      status: row.status,
      firstName: row.first_name,
      lastName: row.last_name,
      fullName: `${row.first_name} ${row.last_name}`,
      email: row.email,
      employeeId: row.school_id,
      contactNumber: row.contact_number,
      createdAt: row.created_at.toISOString(),
      entriesToday: row.entries_today,
      exitsToday: row.exits_today,
      lastActiveAt: row.last_active_at ? row.last_active_at.toISOString() : null,
      lastGate: row.gate_code ? { code: row.gate_code, name: row.gate_name } : null,
      onDuty: Boolean(row.on_duty),
    })),
    total: list.rows[0]?.total ?? 0,
  };
}
