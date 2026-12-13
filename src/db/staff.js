// FIXED STAFF ACCOUNTS: the 4 admins and 4 gate guards the system starts with.
//   npm run db:staff                      (reads ./staff-accounts.json)
//   npm run db:staff -- path/to/file.json
//   npm run db:staff -- --reset-passwords    (also sets the file's passwords on existing accounts)
//
// Run it ONCE from your own PC against the real database (Supabase), right after `npm run db:migrate`.
// The file holds real passwords, so it is in .gitignore: never commit it, never send it in a chat.
// Delete it (or move it to a password manager) after the run. Copy staff-accounts.example.json to start.
//
// Safe to run again: accounts that already exist (same email, same role) are left exactly as they
// are, so passwords people changed are not overwritten. With --reset-passwords, only their password
// is replaced by the one in the file. It never deletes or changes anything else.
// [DB REVIEW 2026-12-13: new script for the fixed admin and guard accounts]
import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import {
  BCRYPT_COST, ROLE, STAFF_ADMIN_COUNT, STAFF_GUARD_COUNT, STAFF_PASSWORD_MIN_LENGTH, USER_STATUS,
} from '../config/constants.js';
import { email, schoolId } from '../validators/auth.schemas.js';
import { contactNumber, personName } from '../validators/common.schemas.js';
import { pool, users } from './index.js';

// Long passwords only: these accounts can approve stickers and record every car.
// (Owner's decision 2026-12-13: symbols optional for staff, so testing passwords stay easy to type.)
const password = z.string()
  .min(STAFF_PASSWORD_MIN_LENGTH, `Use at least ${STAFF_PASSWORD_MIN_LENGTH} characters.`)
  .max(72, 'Use 72 characters or fewer.')
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'Use letters and numbers.');

const person = z.object({
  firstName: personName,
  lastName: personName,
  email,
  employeeId: schoolId,
  contactNumber: contactNumber.optional(),
  password,
}).strict();

const fileSchema = z.object({
  admins: z.array(person).length(STAFF_ADMIN_COUNT, `List exactly ${STAFF_ADMIN_COUNT} admins.`),
  guards: z.array(person).length(STAFF_GUARD_COUNT, `List exactly ${STAFF_GUARD_COUNT} guards.`),
}).strict().superRefine((data, ctx) => {
  const all = [...data.admins, ...data.guards];
  for (const key of ['email', 'employeeId']) {
    const seen = new Set();
    for (const p of all) {
      if (seen.has(p[key])) ctx.addIssue({ code: 'custom', path: [key], message: `${key} "${p[key]}" is listed twice.` });
      seen.add(p[key]);
    }
  }
});

const resetPasswords = process.argv.includes('--reset-passwords');

async function ensure(role, p, verifiedBy) {
  const existing = await users.findByEmail(p.email);
  if (existing) {
    if (existing.role !== role) {
      throw new Error(`${p.email} already exists as a ${existing.role}, not a ${role}. Fix the file or the account first.`);
    }
    if (resetPasswords) {
      await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2 AND role = $3',
        [await bcrypt.hash(p.password, BCRYPT_COST), existing.id, role]);
      console.log(`  ~ ${role} ${p.email} password reset`);
      return existing;
    }
    console.log(`  = ${role} ${p.email} already exists (left unchanged)`);
    return existing;
  }
  if (await users.findBySchoolId(p.employeeId)) {
    throw new Error(`Employee ID ${p.employeeId} (for ${p.email}) is already used by another account. Pick another ID.`);
  }
  const created = await users.create({
    role,
    status: USER_STATUS.ACTIVE,
    firstName: p.firstName,
    lastName: p.lastName,
    email: p.email,
    schoolId: p.employeeId,
    contactNumber: p.contactNumber ?? null,
    passwordHash: await bcrypt.hash(p.password, BCRYPT_COST),
    roleVerifiedAt: new Date(),
    roleVerifiedBy: verifiedBy ?? null,
  });
  console.log(`  + ${role} ${p.email} created`);
  return created;
}

try {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'staff-accounts.json';
  const raw = JSON.parse(await readFile(file, 'utf8'));
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) {
    // Messages name the field, never print the password itself.
    for (const issue of parsed.error.issues) console.error(`  ✗ ${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`${file} has problems (listed above). Nothing was saved.`);
  }
  const { admins, guards } = parsed.data;

  console.log('[db:staff] admins');
  const firstAdmin = await ensure(ROLE.ADMIN, admins[0]);
  for (const a of admins.slice(1)) await ensure(ROLE.ADMIN, a);
  console.log('[db:staff] gate guards');
  for (const g of guards) await ensure(ROLE.GUARD, g, firstAdmin.id);

  const { rows } = await pool.query(
    'SELECT role, count(*)::int AS n FROM users WHERE role = ANY($1::text[]) GROUP BY role',
    [[ROLE.ADMIN, ROLE.GUARD]],
  );
  const count = Object.fromEntries(rows.map((r) => [r.role, r.n]));
  console.log(`[db:staff] done. The database now has ${count.admin ?? 0} admins and ${count.guard ?? 0} guards.`);
  if ((count.admin ?? 0) !== STAFF_ADMIN_COUNT) {
    console.warn(`[db:staff] Note: expected exactly ${STAFF_ADMIN_COUNT} admins. Check for an extra admin (e.g. from SEED_ADMIN_EMAIL).`);
  }
} catch (err) {
  console.error('[db:staff] failed:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
