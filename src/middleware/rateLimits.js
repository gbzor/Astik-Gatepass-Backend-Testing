// Rate limits: slow down abuse without locking out the campus.
//
// Everyone on the campus Wi-Fi shares ONE public IP address. So:
//   - Signed-in requests are counted per ACCOUNT (API_RATE_LIMIT), not per IP.
//   - Requests from visitors who aren't signed in are counted per IP, with a high limit
//     (API_ANON_RATE_LIMIT).
//   - Failed sign-ins/sign-ups are counted per IP + email (AUTH_RATE_LIMIT), plus a wider per-IP
//     cap (AUTH_IP_RATE_LIMIT), so guessing one account's password is slow but other students on
//     the same Wi-Fi can still sign in.
//   - The live map stream has its own per-account limit (PARKING_LIVE_CONNECT_LIMIT) and is left
//     out of the general one, because hosting proxies may cut it every ~30 s and browsers reconnect.
//   - Signed-in requests to the gate routes (scan, entry, exit) have their own, higher per-account
//     limit (GATE_RATE_LIMIT), so a guard at a busy gate isn't locked out at rush hour.
// IPs go through ipKeyGenerator, so all addresses of one IPv6 network count as one.
// The real visitor IP depends on TRUST_PROXY (see config/env.js).
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import {
  API_ANON_RATE_LIMIT,
  API_RATE_LIMIT,
  AUTH_IP_RATE_LIMIT,
  AUTH_RATE_LIMIT,
  EMAIL_MAX_LENGTH,
  GATE_RATE_LIMIT,
  PARKING_GATE_PATHS,
  PARKING_LIVE_CONNECT_LIMIT,
  PARKING_LIVE_PATH,
  RATE_LIMIT_STORE,
} from '../config/constants.js';
import { env } from '../config/env.js';
import { sessionUserId } from './auth.js';
import { PostgresStore } from '../services/rateLimitStore.service.js';

const message = (text) => ({ error: { message: text } });
const minutes = (ms) => Math.round(ms / 60000);
// Automated tests send many requests quickly, so limits are off only when NODE_ENV=test.
const testing = () => process.env.NODE_ENV === 'test';
const common = { standardHeaders: 'draft-8', legacyHeaders: false };
// Counters in memory (one server, e.g. your PC) or in Postgres (shared by every server copy, needed
// on Vercel; RATE_LIMIT_STORE in .env). Each limiter gets its own store.
const store = (name) => (env.rateLimitStore === RATE_LIMIT_STORE.POSTGRES ? { store: new PostgresStore(name) } : {});

// The signed-in account for this request (checked once, then remembered on the request).
function accountOf(req) {
  if (!Object.hasOwn(req, 'rateLimitAccount')) req.rateLimitAccount = sessionUserId(req);
  return req.rateLimitAccount;
}
const ipOf = (req) => ipKeyGenerator(req.ip ?? '');
const isLiveStream = (req) => req.path === PARKING_LIVE_PATH;
const isGateRoute = (req) => PARKING_GATE_PATHS.includes(req.path);
const busy = message('Too many requests. Please try again in a few minutes.');

// General limit for the whole API: per account when signed in, per IP otherwise.
// Use as app.use('/api', apiLimiter, routes): an array of two middlewares, and only one counts each request.
export const apiLimiter = [
  rateLimit({
    ...common,
    ...store('api-account'),
    windowMs: API_RATE_LIMIT.windowMs,
    limit: API_RATE_LIMIT.max,
    keyGenerator: (req) => `account:${accountOf(req)}`,
    // Gate routes of a signed-in account use gateLimiter instead (on those routes, after the role check).
    skip: (req) => testing() || !accountOf(req) || isLiveStream(req) || isGateRoute(req),
    message: busy,
  }),
  rateLimit({
    ...common,
    ...store('api-ip'),
    windowMs: API_ANON_RATE_LIMIT.windowMs,
    limit: API_ANON_RATE_LIMIT.max,
    keyGenerator: (req) => `ip:${ipOf(req)}`,
    skip: (req) => testing() || Boolean(accountOf(req)) || isLiveStream(req),
    message: busy,
  }),
];

// Sign-in and sign-up: only FAILED attempts count. Two layers:
//   1. per IP + email: 10 wrong passwords for one account, then wait.
//   2. per IP: 100 failures across all emails (one attacker trying many accounts).
const authWait = message(`Too many attempts. Please wait ${minutes(AUTH_RATE_LIMIT.windowMs)} minutes and try again.`);
const emailOf = (req) => String(req.body?.email ?? '').trim().toLowerCase().slice(0, EMAIL_MAX_LENGTH);

export const authLimiter = [
  rateLimit({
    ...common,
    ...store('auth-ip'),
    windowMs: AUTH_IP_RATE_LIMIT.windowMs,
    limit: AUTH_IP_RATE_LIMIT.max,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `auth-ip:${ipOf(req)}`,
    skip: testing,
    message: authWait,
  }),
  rateLimit({
    ...common,
    ...store('auth-email'),
    windowMs: AUTH_RATE_LIMIT.windowMs,
    limit: AUTH_RATE_LIMIT.max,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `auth:${ipOf(req)}|${emailOf(req)}`,
    skip: testing,
    message: authWait,
  }),
];

// GET /api/parking/live: how often one account may (re)open the live map stream.
// requireAuth runs first on that route, so there is always an account here.
export const liveConnectLimiter = rateLimit({
  ...common,
  ...store('live'),
  windowMs: PARKING_LIVE_CONNECT_LIMIT.windowMs,
  limit: PARKING_LIVE_CONNECT_LIMIT.max,
  keyGenerator: (req) => `live:${req.user?.id ?? accountOf(req) ?? ipOf(req)}`,
  skip: testing,
  message: message('The live map is reconnecting too often. It will try again shortly.'),
});

// POST /api/parking/scan, /entry, /exit: per account, used after requireAuth + requireRole on those
// routes, so only guards and admins are counted here (everyone else got 401/403 already).
export const gateLimiter = rateLimit({
  ...common,
  ...store('gate'),
  windowMs: GATE_RATE_LIMIT.windowMs,
  limit: GATE_RATE_LIMIT.max,
  keyGenerator: (req) => `gate:${req.user?.id ?? accountOf(req) ?? ipOf(req)}`,
  skip: testing,
  message: message('Too many gate scans from this account. Please wait a moment and try again.'),
});
