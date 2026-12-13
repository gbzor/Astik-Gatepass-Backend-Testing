// Inputs for the user management routes (/api/users).
import { z } from 'zod';
import {
  MEMBER_ROLES, ROLES, USER_SORT_FIELDS, USER_STATUSES,
} from '../config/constants.js';
import {
  email, licenseNumber, newPassword, profileFields, schoolId,
} from './auth.schemas.js';
import {
  booleanText, checkDateRange, dateRange, optionalContactNumber, order, pagination, personName, searchText, sortBy,
} from './common.schemas.js';

// PATCH /api/users/me: a user edits their own profile.
// Email, ID number, role and status are NOT here, so a user can never change them.
// contactNumber: null or "" removes it (then no SMS is sent, only emails).
// program/yearLevel (students) and department/position (faculty): each user may only send their
// own role's fields; that is checked in users.service.js, where the role is known.
// licenseNumber: the driver's licence; null or "" removes it.
export const updateProfileSchema = z.object({
  firstName: personName.optional(),
  lastName: personName.optional(),
  contactNumber: optionalContactNumber.optional(),
  ...Object.fromEntries(Object.entries(profileFields).map(([k, v]) => [k, v.optional()])),
  licenseNumber: z.union([z.literal('').transform(() => null), z.null(), licenseNumber]).optional(),
}).refine((d) => Object.values(d).some((v) => v !== undefined), {
  message: 'Send at least one field to update.',
});

// PATCH /api/users/:id/status: an admin enables or disables an account.
export const updateStatusSchema = z.object({
  status: z.enum(USER_STATUSES, { error: `Status must be one of: ${USER_STATUSES.join(', ')}.` }),
});

// GET /api/users?role=student&status=active&q=juan&from=2026-08-01&to=2026-08-31&page=1&limit=20&sort=lastName&order=asc
// from/to filter by sign-up date.
export const listUsersQuery = z.object({
  role: z.enum(ROLES).optional(),
  status: z.enum(USER_STATUSES).optional(),
  // false = accounts waiting for an admin to confirm their role (new faculty).
  roleVerified: booleanText('roleVerified').optional(),
  q: searchText,
  ...dateRange,
  sort: sortBy(USER_SORT_FIELDS),
  order,
  ...pagination,
}).superRefine(checkDateRange);

// PATCH /api/users/:id/role (admin): correct a student or faculty account's role.
export const changeRoleSchema = z.object({
  role: z.enum(MEMBER_ROLES, { error: 'Choose student or faculty.' }),
});

// POST /api/users/guards (admin): a gate guard account. Any email domain (agency guards may have
// no school email). employeeId is their guard or employee ID (stored like a school ID).
export const createGuardSchema = z.object({
  firstName: personName,
  lastName: personName,
  email,
  employeeId: schoolId,
  contactNumber: optionalContactNumber.optional(),
  password: newPassword,
  confirmPassword: z.string(),
}).refine((d) => d.password === d.confirmPassword, {
  message: 'Passwords do not match.',
  path: ['confirmPassword'],
});
