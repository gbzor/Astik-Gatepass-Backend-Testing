// /api/users: profile editing (any signed-in user), user records, role checks and guard accounts (admin only).
import { Router } from 'express';
import * as usersCtrl from '../controllers/users.controller.js';
import { ROLE } from '../config/constants.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import { idParams } from '../validators/common.schemas.js';
import {
  changeRoleSchema, createGuardSchema, listUsersQuery, updateProfileSchema, updateStatusSchema,
} from '../validators/users.schemas.js';

const router = Router();
const admin = [requireAuth, requireRole(ROLE.ADMIN)];

// "/me" is declared before "/:id" so it is never read as an ID.
router.patch('/me', requireAuth, validateBody(updateProfileSchema), usersCtrl.updateMe);

// "/guards" is declared before "/:id" so it is never read as an ID.
router.post('/guards', ...admin, validateBody(createGuardSchema), usersCtrl.createGuard);

router.get('/', ...admin, validateQuery(listUsersQuery), usersCtrl.list);
router.get('/:id', ...admin, validateParams(idParams), usersCtrl.getOne);
router.patch('/:id/status', ...admin, validateParams(idParams), validateBody(updateStatusSchema), usersCtrl.setStatus);
router.patch('/:id/verify-role', ...admin, validateParams(idParams), usersCtrl.verifyRole);
router.patch('/:id/role', ...admin, validateParams(idParams), validateBody(changeRoleSchema), usersCtrl.changeRole);

export default router;
