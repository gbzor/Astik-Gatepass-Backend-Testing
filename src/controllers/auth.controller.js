// Auth request handlers. HTTP only: read the request, call the service, send the response.
// All logic and database access lives in services/auth.service.js.
import { LOGIN_PORTAL } from '../config/constants.js';
import { endSession, setSessionCookie } from '../middleware/auth.js';
import * as authService from '../services/auth.service.js';
import { publicUser } from '../utils/present.js';

// POST /api/auth/register: students and faculty only.
export async function register(req, res) {
  const user = await authService.registerUser(req.body);
  const { roleVerified } = publicUser(user);
  const message = roleVerified
    ? 'Account created. You can now sign in.'
    : 'Account created. You can now sign in. An admin must confirm your faculty role before you can apply for a sticker. Please bring your faculty ID to the HR Office.';
  res.status(201).json({ user: publicUser(user), message });
}

// Shared by both login pages; `portal` picks which roles that page accepts.
async function signIn(req, res, portal) {
  const { email, password } = req.body;
  const user = await authService.signIn({ email, password, portal, ip: req.ip });
  setSessionCookie(res, user);
  res.json({ user: publicUser(user) });
}

// POST /api/auth/login: student and faculty login page.
export const login = (req, res) => signIn(req, res, LOGIN_PORTAL.MEMBER);

// POST /api/auth/admin/login: admin login page.
export const adminLogin = (req, res) => signIn(req, res, LOGIN_PORTAL.ADMIN);

// POST /api/auth/logout: the token stops working at once, even if someone copied it.
export async function logout(req, res) {
  await endSession(req, res);
  res.status(204).end();
}

// GET /api/auth/me: who is signed in (used by the frontend on page load).
export function me(req, res) {
  res.json({ user: publicUser(req.user) });
}
