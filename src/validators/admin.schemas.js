// Inputs for the admin dashboard routes (/api/admin).
import { z } from 'zod';
import { ACTIVITY_TYPES, USER_STATUSES } from '../config/constants.js';
import {
  checkDateRange, dateRange, pagination, searchText,
} from './common.schemas.js';

// GET /api/admin/activities?type=sticker_approved&from=2026-08-01&to=2026-08-31&page=1&limit=20
// Always newest first, so there is no sort option.
export const listActivitiesQuery = z.object({
  type: z.enum(ACTIVITY_TYPES, { error: `Type must be one of: ${ACTIVITY_TYPES.join(', ')}.` }).optional(),
  ...dateRange,
  ...pagination,
}).superRefine(checkDateRange);

// GET /api/admin/guards?status=active&q=ramon&page=1&limit=20
// Active guards first, then the most recently active.
export const listGuardsQuery = z.object({
  status: z.enum(USER_STATUSES, { error: `Status must be one of: ${USER_STATUSES.join(', ')}.` }).optional(),
  q: searchText,
  ...pagination,
});
