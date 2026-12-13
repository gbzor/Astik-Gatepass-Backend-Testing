// /api/notifications: centralized notification management and admin announcement routes.
// Allows admins to view notification history, monitor delivery statistics, retry failed
// deliveries, and broadcast announcements to all members, student/faculty categories, or selected users.
import { Router } from 'express';
import * as notificationsCtrl from '../controllers/notifications.controller.js';
import { ROLE } from '../config/constants.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import { idParams } from '../validators/common.schemas.js';
import {
  adminAnnouncementSchema,
  listNotificationsQuery,
} from '../validators/notifications.schemas.js';

const router = Router();
const admin = [requireAuth, requireRole(ROLE.ADMIN)];

// "/stats" and "/announcements" are declared before "/:id" so they are never matched as UUIDs.
router.get('/stats', ...admin, notificationsCtrl.stats);
router.post('/announcements', ...admin, validateBody(adminAnnouncementSchema), notificationsCtrl.announce);
router.get('/', ...admin, validateQuery(listNotificationsQuery), notificationsCtrl.list);
router.get('/:id', ...admin, validateParams(idParams), notificationsCtrl.getOne);
router.post('/:id/retry', ...admin, validateParams(idParams), notificationsCtrl.retry);

export default router;
