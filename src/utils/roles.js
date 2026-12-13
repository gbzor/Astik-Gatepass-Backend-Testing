// Role helpers shared by services and response shapes.
import { ROLES_NEEDING_VERIFICATION } from '../config/constants.js';

// Students (and staff roles) need no confirmation; faculty count only once an admin confirmed the
// role chosen at sign-up (users.role_verified_at, schema.sql 1b).
export const isRoleVerified = (role, verifiedAt) => !ROLES_NEEDING_VERIFICATION.includes(role) || Boolean(verifiedAt);
