// Login sessions and role-based access control (RBAC).
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import {
  JWT_ALGORITHM,
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_PATH,
  SESSION_COOKIE_SAME_SITE,
  UUID_PATTERN,
} from '../config/constants.js';
import { getActiveUser } from '../services/auth.service.js';
import { HttpError } from '../utils/httpError.js';
import { isTokenRevoked, isTokenRevokedLocally, revokeToken } from '../services/revokedTokens.service.js';

export const SESSION_COOKIE = SESSION_COOKIE_NAME;

const cookieOptions = {
  httpOnly: true, // page JavaScript (and XSS) can't read the token
  secure: env.isProd, // HTTPS only in production
  sameSite: SESSION_COOKIE_SAME_SITE, // not sent on requests from other sites (blocks CSRF)
  path: SESSION_COOKIE_PATH,
};

export function setSessionCookie(res, user) {
  const token = jwt.sign({ role: user.role }, env.jwtSecret, {
    subject: user.id,
    expiresIn: env.jwtExpiresIn,
    algorithm: JWT_ALGORITHM,
    jwtid: randomUUID(), // unique token ID, so this one token can be signed out on logout
  });
  // No maxAge, so the cookie ends when the browser closes. The token itself also expires.
  res.cookie(SESSION_COOKIE, token, cookieOptions);
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions);
}

// Logout: stops this request's token from working anywhere (even if it was copied),
// then removes the cookie. An invalid or missing token just gets the cookie removed.
export async function endSession(req, res) {
  const token = req.cookies?.[SESSION_COOKIE];
  let payload = null;
  if (token) {
    try {
      payload = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] });
    } catch {
      // Already invalid or expired: nothing to revoke.
    }
  }
  clearSessionCookie(res);
  // Saved in the database, so the token is refused on every server copy.
  if (payload && hasTokenId(payload)) await revokeToken(payload.jti, payload.exp);
}

// Every token this API issues has a random UUID as its ID (jti).
const hasTokenId = (payload) => typeof payload.jti === 'string' && UUID_PATTERN.test(payload.jti);

// The account ID in this request's session cookie, or null. Only a token with a valid signature
// that wasn't signed out on this server copy counts, so nobody can invent IDs to get a fresh
// rate-limit allowance.
// No database read: used by the rate limiter on every request (requireAuth still checks the
// account itself). Never throws.
export function sessionUserId(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] });
    return hasTokenId(payload) && payload.sub && !isTokenRevokedLocally(payload.jti) ? payload.sub : null;
  } catch {
    return null;
  }
}

// Requires a valid session. Loads the user fresh on every request, so a
// disabled account or changed role takes effect immediately.
export async function requireAuth(req, res, next) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) throw new HttpError(401, 'Please sign in.');

  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] });
  } catch {
    clearSessionCookie(res);
    throw new HttpError(401, 'Your session has expired. Please sign in again.');
  }

  // Signed out, or issued before tokens had IDs: refuse, so the user signs in again.
  if (!hasTokenId(payload)) {
    clearSessionCookie(res);
    throw new HttpError(401, 'Please sign in.');
  }

  // Both reads at once: the account, and whether this token was signed out (on any server copy).
  const [revoked, user] = await Promise.all([isTokenRevoked(payload.jti), getActiveUser(payload.sub)]);
  if (revoked || !user) {
    clearSessionCookie(res);
    throw new HttpError(401, 'Please sign in.');
  }
  req.user = user;
  next();
}

// Use after requireAuth, e.g. router.get('/admin/x', requireAuth, requireRole(ROLE.ADMIN), handler).
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      throw new HttpError(403, 'You do not have access to this resource.');
    }
    next();
  };
}
