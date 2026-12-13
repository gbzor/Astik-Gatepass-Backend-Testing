// ---------------------------------------------------------------------------
// DATA ACCESS LAYER: POSTGRES VERSION
//
// The rest of the backend only talks to the data through the functions in
// this file, so names, inputs and return shapes must stay the same.
// Every query is parameterized ($1, $2...). Never build SQL by joining strings.
// The tables live in src/db/schema.sql.
// ---------------------------------------------------------------------------
import pg from 'pg';
import { env } from '../config/env.js';
import {
  PG_ERROR,
  PG_STILL_REFERENCED,
  ROLE,
  USER_STATUS,
  UUID_PATTERN,
} from '../config/constants.js';
import { HttpError } from '../utils/httpError.js';

// Hosted databases (Supabase/Neon) require SSL; a local one on this machine does not.
// The certificate is always checked. Supabase signs it with its own authority, so its certificate
// is given in DATABASE_CA_CERT; Neon uses a public authority and needs nothing extra.
const isLocal = ['localhost', '127.0.0.1'].includes(new URL(env.databaseUrl).hostname);
const ssl = { rejectUnauthorized: true, ...(env.databaseCaCert && { ca: env.databaseCaCert }) };

export const pool = new pg.Pool({
  connectionString: env.databaseUrl,
  ssl: isLocal ? false : ssl,
  max: env.dbPoolMax, // DB_POOL_MAX in .env (small on Vercel: every server copy has its own pool)
  // Serverless copies sleep between requests; give idle connections back to the database soon.
  idleTimeoutMillis: env.onVercel ? 5000 : 10000,
});
// An idle connection dropping must not crash the whole server.
pool.on('error', (err) => console.error('[db] idle client error:', err.message));

// Postgres columns are snake_case; the app expects camelCase. Dates become ISO strings.
function toUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    role: row.role,
    status: row.status,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    schoolId: row.school_id,
    passwordHash: row.password_hash,
    contactNumber: row.contact_number, // +639XXXXXXXXX or null
    // Sign-up details (schema.sql 1c). Students: program, yearLevel. Faculty: department, position.
    program: row.program ?? null,
    yearLevel: row.year_level ?? null,
    department: row.department ?? null,
    position: row.faculty_position ?? null,
    licenseNumber: row.license_number ?? null, // personal data: only the user and admins see it
    // When an admin confirmed the role chosen at sign-up (null = not yet). See schema.sql 1b.
    roleVerifiedAt: row.role_verified_at ? row.role_verified_at.toISOString() : null,
    roleVerifiedBy: row.role_verified_by ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

// Only these app fields may be changed through users.update (also keeps column names out of user input).
const UPDATABLE = {
  role: 'role',
  status: 'status',
  firstName: 'first_name',
  lastName: 'last_name',
  email: 'email',
  schoolId: 'school_id',
  passwordHash: 'password_hash',
  contactNumber: 'contact_number',
  program: 'program',
  yearLevel: 'year_level',
  department: 'department',
  position: 'faculty_position',
  licenseNumber: 'license_number',
  roleVerifiedAt: 'role_verified_at',
  roleVerifiedBy: 'role_verified_by',
};

const isUuid = (id) => UUID_PATTERN.test(String(id));

// Postgres error 23505 = unique violation (duplicate email or school ID).
const isDuplicate = (err) => err.code === PG_ERROR.UNIQUE_VIOLATION;
const DUPLICATE_MESSAGE = 'An account with this email or ID number already exists.';

// --- users ------------------------------------------------------------------
export const users = {
  async findById(id) {
    // A malformed id can't match a uuid column; return null instead of a database error.
    if (!isUuid(id)) return null;
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return toUser(rows[0]);
  },
  async findByEmail(email) {
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    return toUser(rows[0]);
  },
  async findBySchoolId(schoolId) {
    const { rows } = await pool.query('SELECT * FROM users WHERE school_id = $1', [schoolId.toUpperCase()]);
    return toUser(rows[0]);
  },
  async create(data) {
    const client = await pool.connect();
    try {
      // One transaction: an admin user and its admin_accounts row are saved together or not at all.
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO users (role, status, first_name, last_name, email, school_id, password_hash, contact_number,
                            role_verified_at, role_verified_by, program, year_level, department, faculty_position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING *`,
        [
          data.role,
          data.status ?? USER_STATUS.ACTIVE,
          data.firstName,
          data.lastName,
          data.email.toLowerCase(),
          data.schoolId.toUpperCase(),
          data.passwordHash,
          data.contactNumber ?? null,
          data.roleVerifiedAt ?? null, // set when an admin creates the account (role already known)
          data.roleVerifiedBy ?? null,
          data.program ?? null,
          data.yearLevel ?? null,
          data.department ?? null,
          data.position ?? null,
        ],
      );
      // Sticker approvals point at admin_accounts, so every admin needs a row there.
      if (rows[0].role === ROLE.ADMIN) {
        await client.query('INSERT INTO admin_accounts (user_id) VALUES ($1)', [rows[0].id]);
      }
      await client.query('COMMIT');
      return toUser(rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      if (isDuplicate(err)) throw new HttpError(409, DUPLICATE_MESSAGE);
      throw err;
    } finally {
      client.release();
    }
  },
  async update(id, patch) {
    if (!isUuid(id)) return null;
    const entries = Object.entries(patch).filter(([key]) => Object.hasOwn(UPDATABLE, key));
    if (entries.length === 0) return users.findById(id);
    const values = entries.map(([key, value]) => {
      if (key === 'email') return value.toLowerCase();
      if (key === 'schoolId') return value.toUpperCase();
      if (key === 'licenseNumber') return value === null ? null : value.toUpperCase();
      return value;
    });
    // Column names come from the fixed UPDATABLE list above, never from user input; values are parameters.
    const sets = entries.map(([key], i) => `${UPDATABLE[key]} = $${i + 2}`).join(', ');
    try {
      const { rows } = await pool.query(`UPDATE users SET ${sets} WHERE id = $1 RETURNING *`, [id, ...values]);
      return toUser(rows[0]);
    } catch (err) {
      if (isDuplicate(err)) throw new HttpError(409, DUPLICATE_MESSAGE);
      throw err;
    }
  },
};

// --- vehicles ---------------------------------------------------------------
function toVehicle(row) {
  if (!row) return null;
  return {
    id: row.id,
    ownerId: row.owner_id,
    plateNumber: row.plate_number,
    type: row.type,
    make: row.make,
    model: row.model,
    color: row.color,
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

// Only these fields may change through vehicles.update (the owner never changes).
const VEHICLE_UPDATABLE = {
  plateNumber: 'plate_number',
  type: 'type',
  make: 'make',
  model: 'model',
  color: 'color',
  isActive: 'is_active',
};

const PLATE_TAKEN = 'That plate number is already registered.';
// 23503 = foreign key violation, 23001 = restrict violation: stickers or parking records still point here.
const VEHICLE_HAS_HISTORY = 'This vehicle has sticker or parking records and cannot be deleted. Deactivate it instead.';

export const vehicles = {
  async findById(id) {
    if (!isUuid(id)) return null;
    const { rows } = await pool.query('SELECT * FROM vehicles WHERE id = $1', [id]);
    return toVehicle(rows[0]);
  },
  async findByPlateNumber(plateNumber) {
    const { rows } = await pool.query('SELECT * FROM vehicles WHERE plate_number = $1', [plateNumber.toUpperCase()]);
    return toVehicle(rows[0]);
  },
  // Every vehicle of one owner, active and deactivated, newest first.
  async listByOwner(ownerId) {
    if (!isUuid(ownerId)) return [];
    const { rows } = await pool.query('SELECT * FROM vehicles WHERE owner_id = $1 ORDER BY created_at DESC', [ownerId]);
    return rows.map(toVehicle);
  },
  async create(data) {
    try {
      const { rows } = await pool.query(
        `INSERT INTO vehicles (owner_id, plate_number, type, make, model, color)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [data.ownerId, data.plateNumber.toUpperCase(), data.type, data.make ?? null, data.model ?? null, data.color ?? null],
      );
      return toVehicle(rows[0]);
    } catch (err) {
      if (isDuplicate(err)) throw new HttpError(409, PLATE_TAKEN);
      throw err;
    }
  },
  async update(id, patch) {
    if (!isUuid(id)) return null;
    const entries = Object.entries(patch).filter(([key]) => Object.hasOwn(VEHICLE_UPDATABLE, key));
    if (entries.length === 0) return vehicles.findById(id);
    const values = entries.map(([key, value]) => (key === 'plateNumber' ? value.toUpperCase() : value));
    // Column names come from the fixed list above, never from user input; values are parameters.
    const sets = entries.map(([key], i) => `${VEHICLE_UPDATABLE[key]} = $${i + 2}`).join(', ');
    try {
      const { rows } = await pool.query(`UPDATE vehicles SET ${sets} WHERE id = $1 RETURNING *`, [id, ...values]);
      return toVehicle(rows[0]);
    } catch (err) {
      if (isDuplicate(err)) throw new HttpError(409, PLATE_TAKEN);
      throw err;
    }
  },
  // true if a row was deleted, false if it didn't exist.
  async remove(id) {
    if (!isUuid(id)) return false;
    try {
      const { rowCount } = await pool.query('DELETE FROM vehicles WHERE id = $1', [id]);
      return rowCount > 0;
    } catch (err) {
      if (PG_STILL_REFERENCED.includes(err.code)) throw new HttpError(409, VEHICLE_HAS_HISTORY);
      throw err;
    }
  },
};
