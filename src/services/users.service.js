// USER SERVICE: profile updates and the admin's user records (list, view, enable/disable).
//
// Layers: routes -> controllers -> services -> db.
// Single-user reads and writes go through the existing users.* functions in src/db/index.js.
// The admin list needs search and paging, so it runs its own parameterized query here
// (src/db/ is owned by the database developer and is not changed).
import bcrypt from 'bcryptjs';
import { ZodError } from 'zod';
import {
  BCRYPT_COST,
  MEMBER_ROLES,
  ROLE,
  ROLES_NEEDING_VERIFICATION,
  ROLE_PROFILE_FIELDS,
  USER_SORT_FIELDS,
  USER_STATUS,
} from '../config/constants.js';
import { pool, users } from '../db/index.js';
import { HttpError } from '../utils/httpError.js';
import { isRoleVerified } from '../utils/roles.js';
import { likePattern, sortColumns } from '../utils/sql.js';
import { listOwnVehicles } from './vehicles.service.js';

const NOT_FOUND = 'User not found.';

// API sort name (USER_SORT_FIELDS in constants.js) -> database column. Only these can be sorted on.
const SORTABLE = sortColumns(USER_SORT_FIELDS, {
  createdAt: 'u.created_at',
  lastName: 'u.last_name',
  firstName: 'u.first_name',
  email: 'u.email',
  schoolId: 'u.school_id',
});

// Each role's own sign-up details (program, yearLevel / department, position), as patch keys.
const ALL_ROLE_FIELDS = Object.values(ROLE_PROFILE_FIELDS).flat();

// PATCH /api/users/me: names, contact number, driver's licence number, and the sign-up details
// of the user's OWN role (a student can update their year level, never a faculty position).
// The validator drops every other field (email, ID number, role and status can't be changed here).
export async function updateProfile(actor, body) {
  const own = ROLE_PROFILE_FIELDS[actor.role] ?? [];
  const foreign = ALL_ROLE_FIELDS.filter((f) => body[f] !== undefined && !own.includes(f));
  if (foreign.length) {
    // Same 400 "check the highlighted fields" answer as every other validation error.
    throw new ZodError(foreign.map((field) => ({
      code: 'custom',
      path: [field],
      message: `Your ${actor.role} account doesn't have this field.`,
    })));
  }
  const patch = {};
  for (const key of ['firstName', 'lastName', 'contactNumber', 'licenseNumber', ...own]) {
    if (body[key] !== undefined) patch[key] = body[key]; // null removes contactNumber / licenseNumber
  }
  const user = await users.update(actor.id, patch);
  if (!user) throw new HttpError(404, NOT_FOUND);
  return user;
}

// GET /api/users/:id (admin): one user plus their registered vehicles.
export async function getUserDetails(id) {
  const user = await users.findById(id);
  if (!user) throw new HttpError(404, NOT_FOUND);
  return { user, vehicles: await listOwnVehicles(id) };
}

// GET /api/users (admin): search, filter, sort and page through user records.
// Selects named columns only, so the password hash is never read.
export async function listUsers({ role, status, roleVerified, q, from, to, sort, order, page, limit }) {
  const params = [];
  const where = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (role) where.push(`u.role = ${add(role)}`);
  if (status) where.push(`u.status = ${add(status)}`);
  // roleVerified=false: accounts waiting for an admin to confirm their role (e.g. new faculty).
  if (roleVerified === false) {
    where.push(`(u.role = ANY(${add(ROLES_NEEDING_VERIFICATION)}::text[]) AND u.role_verified_at IS NULL)`);
  } else if (roleVerified === true) {
    where.push(`(u.role <> ALL(${add(ROLES_NEEDING_VERIFICATION)}::text[]) OR u.role_verified_at IS NOT NULL)`);
  }
  if (from) where.push(`u.created_at >= ${add(from)}`);
  if (to) where.push(`u.created_at <= ${add(to)}`);
  if (q) {
    const p = add(likePattern(q));
    where.push(`(u.first_name ILIKE ${p} OR u.last_name ILIKE ${p}
      OR (u.first_name || ' ' || u.last_name) ILIKE ${p} OR u.email ILIKE ${p} OR u.school_id ILIKE ${p})`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // Sort column and direction come from fixed lists (validated), never raw user text.
  const orderSql = `ORDER BY ${SORTABLE[sort]} ${order === 'asc' ? 'ASC' : 'DESC'}, u.id`;

  const countResult = await pool.query(`SELECT count(*)::int AS total FROM users u ${whereSql}`, params);
  const { rows } = await pool.query(
    `SELECT u.id, u.role, u.status, u.first_name, u.last_name, u.email, u.school_id, u.created_at,
            u.role_verified_at,
            (SELECT count(*)::int FROM vehicles v WHERE v.owner_id = u.id) AS vehicle_count
       FROM users u ${whereSql} ${orderSql}
      LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`,
    params,
  );

  return {
    users: rows.map((row) => ({
      id: row.id,
      role: row.role,
      status: row.status,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      schoolId: row.school_id,
      roleVerified: isRoleVerified(row.role, row.role_verified_at),
      createdAt: row.created_at.toISOString(),
      vehicleCount: row.vehicle_count,
    })),
    total: countResult.rows[0].total,
  };
}

// PATCH /api/users/:id/status (admin): enable or disable a student or faculty account.
// A disabled user is signed out on their next request (requireAuth checks status every time).
export async function setUserStatus(actor, id, status) {
  if (id === actor.id) throw new HttpError(400, 'You can\'t change the status of your own account.');
  const target = await users.findById(id);
  if (!target) throw new HttpError(404, NOT_FOUND);
  // Admin accounts are managed separately, so one admin can't lock out another.
  if (target.role === ROLE.ADMIN) throw new HttpError(403, 'Admin accounts can\'t be changed here.');
  return users.update(id, { status });
}

// Loads a student or faculty account for a role change. Admin and guard accounts aren't changed here.
async function findMember(id) {
  const target = await users.findById(id);
  if (!target) throw new HttpError(404, NOT_FOUND);
  if (!MEMBER_ROLES.includes(target.role)) {
    throw new HttpError(403, 'Only student and faculty accounts have a role to confirm or change.');
  }
  return target;
}

// PATCH /api/users/:id/verify-role (admin): confirms the role the user chose at sign-up, after the
// admin checked it (e.g. their faculty ID). Until then a faculty account can't apply for a sticker.
export async function verifyRole(actor, id) {
  const target = await findMember(id);
  if (target.roleVerifiedAt) return target; // already confirmed: nothing changes
  return users.update(id, { roleVerifiedAt: new Date(), roleVerifiedBy: actor.id });
}

// PATCH /api/users/:id/role (admin): corrects a wrong role (e.g. a student who signed up as faculty).
// The admin decided the role, so it counts as confirmed. Stickers already approved stay approved
// (the admin can see them on the user's record); the new role applies from the next gate entry.
// The old role's sign-up details are cleared (a faculty position means nothing on a student
// account); the user then fills in the new role's details in their profile.
export async function changeRole(actor, id, role) {
  const target = await findMember(id);
  const cleared = target.role === role
    ? {}
    : Object.fromEntries(ALL_ROLE_FIELDS.map((field) => [field, null]));
  return users.update(id, {
    role, ...cleared, roleVerifiedAt: new Date(), roleVerifiedBy: actor.id,
  });
}

// POST /api/users/guards (admin): creates a gate guard account. Guards may use any email address
// (security agency staff may have no school email). The admin chose the role, so it is confirmed.
export async function createGuard(actor, data) {
  if ((await users.findByEmail(data.email)) || (await users.findBySchoolId(data.employeeId))) {
    throw new HttpError(409, 'An account with this email or ID number already exists.');
  }
  return users.create({
    role: ROLE.GUARD,
    status: USER_STATUS.ACTIVE,
    firstName: data.firstName,
    lastName: data.lastName,
    email: data.email,
    schoolId: data.employeeId,
    contactNumber: data.contactNumber ?? null,
    passwordHash: await bcrypt.hash(data.password, BCRYPT_COST),
    roleVerifiedAt: new Date(),
    roleVerifiedBy: actor.id,
  });
}
