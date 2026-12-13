// Every input the API accepts is checked here on the server, even if the
// frontend already checked it.
import { z } from 'zod';
import { env } from '../config/env.js';
import {
  DEPARTMENTS,
  EMAIL_MAX_LENGTH,
  FACULTY_POSITIONS,
  LICENSE_NUMBER_MAX_LENGTH,
  LICENSE_NUMBER_MIN_LENGTH,
  LICENSE_NUMBER_PATTERN,
  LOGIN_PASSWORD_MAX_LENGTH,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  PROGRAMS,
  ROLE_PROFILE_FIELDS,
  SCHOOL_ID_MAX_LENGTH,
  SCHOOL_ID_MIN_LENGTH,
  SCHOOL_ID_PATTERN,
  SIGNUP_ROLES,
  YEAR_LEVELS,
} from '../config/constants.js';
import { optionalContactNumber, personName } from './common.schemas.js';

export const email = z.string().trim().toLowerCase().max(EMAIL_MAX_LENGTH).pipe(z.email('Enter a valid email address.'));

const schoolEmail = email.refine((value) => {
  const domain = value.split('@')[1];
  return env.allowedEmailDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
}, `Use your school email (${env.allowedEmailDomains.map((d) => `@${d}`).join(' or ')}).`);

// Letters, numbers and symbols, checked in BYTES at the top end (see PASSWORD_MAX_BYTES).
export const newPassword = z.string().min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .refine(
    (v) => Buffer.byteLength(v, 'utf8') <= PASSWORD_MAX_BYTES,
    `Password is too long. Use ${PASSWORD_MAX_BYTES} characters or fewer.`,
  )
  .regex(/[A-Za-z]/, 'Include at least one letter.')
  .regex(/\d/, 'Include at least one number.')
  .regex(/[^A-Za-z0-9]/, 'Include at least one symbol.');

// Student ID or Employee ID.
export const schoolId = z.string().trim().toUpperCase()
  .min(SCHOOL_ID_MIN_LENGTH, 'Enter your ID number.')
  .max(SCHOOL_ID_MAX_LENGTH)
  .regex(SCHOOL_ID_PATTERN, 'Use letters, numbers and hyphens only.');

// Sign-up details, one dropdown each (lists in constants.js, same as the frontend's).
const LABEL = { program: 'program', yearLevel: 'year level', department: 'department', position: 'position' };
const pick = (list, field) => z.enum(list, { error: `Choose your ${LABEL[field]}.` });
export const profileFields = {
  program: pick(PROGRAMS, 'program'),
  yearLevel: pick(YEAR_LEVELS, 'yearLevel'),
  department: pick(DEPARTMENTS, 'department'),
  position: pick(FACULTY_POSITIONS, 'position'),
};

// Students must send program + year level; faculty must send department + position. The other
// role's fields are refused, so a student account never carries faculty details (and the reverse).
// mode 'required' (sign-up) or 'optional' (profile edit: only send what changes).
export function checkRoleFields(role, data, ctx, mode) {
  for (const [fieldRole, fields] of Object.entries(ROLE_PROFILE_FIELDS)) {
    for (const field of fields) {
      if (fieldRole === role) {
        if (mode === 'required' && data[field] === undefined) {
          ctx.addIssue({ code: 'custom', path: [field], message: `Choose your ${LABEL[field]}.` });
        }
      } else if (data[field] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: `Only ${fieldRole} accounts have a ${LABEL[field]}.` });
      }
    }
  }
}

// Driver's licence number, e.g. "N01-23-456789". Spaces are removed; stored in capitals.
export const licenseNumber = z.string().trim().toUpperCase().transform((v) => v.replace(/\s+/g, ''))
  .pipe(z.string()
    .min(LICENSE_NUMBER_MIN_LENGTH, "Enter your driver's license number.")
    .max(LICENSE_NUMBER_MAX_LENGTH, `Use ${LICENSE_NUMBER_MAX_LENGTH} characters or fewer.`)
    .regex(LICENSE_NUMBER_PATTERN, 'Use letters, numbers and hyphens only.'));

export const registerSchema = z.object({
  role: z.enum(SIGNUP_ROLES, { error: 'Choose Student or Faculty.' }),
  firstName: personName,
  lastName: personName,
  email: schoolEmail,
  schoolId,
  // Optional: needed only to receive SMS notifications. Can be added later in the profile.
  contactNumber: optionalContactNumber.optional(),
  ...Object.fromEntries(Object.entries(profileFields).map(([k, v]) => [k, v.optional()])),
  password: newPassword,
  confirmPassword: z.string(),
}).superRefine((d, ctx) => {
  if (d.password !== d.confirmPassword) {
    ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'Passwords do not match.' });
  }
  checkRoleFields(d.role, d, ctx, 'required');
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password.').max(LOGIN_PASSWORD_MAX_LENGTH),
});
