// Run with: npm test (no database needed for this file).
// The real rate limiters, switched ON (NODE_ENV is not 'test' in this file), on a tiny local app.
// Checks the campus case: many people share ONE IP, so signed-in users are limited per account.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'development';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.DATABASE_URL = 'postgres://unused@localhost:1/unused'; // never connected to in this file
process.env.ALLOWED_EMAIL_DOMAINS = 'adnu.edu.ph';

const { default: express } = await import('express');
const { default: cookieParser } = await import('cookie-parser');
const { default: jwt } = await import('jsonwebtoken');
const C = await import('../src/config/constants.js');
const { parseTrustProxy } = await import('../src/config/env.js');
const {
  apiLimiter, authLimiter, gateLimiter, liveConnectLimiter,
} = await import('../src/middleware/rateLimits.js');

let server;
let base;

// A session cookie exactly like the real login makes (same secret, algorithm and claims).
const cookieFor = (userId, secret = process.env.JWT_SECRET) => `${C.SESSION_COOKIE_NAME}=${jwt.sign(
  { role: 'student' }, secret, { subject: userId, expiresIn: '1h', algorithm: C.JWT_ALGORITHM, jwtid: crypto.randomUUID() },
)}`;

const get = (path, cookie) => fetch(base + path, { headers: cookie ? { Cookie: cookie } : {} });
const failLogin = (email) => fetch(`${base}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'wrong' }),
});
// "remaining" from the standard RateLimit header (draft-8: ...; r=<remaining>; t=<seconds>)
const remaining = (res) => Number(/r=(\d+)/.exec(res.headers.get('ratelimit') ?? '')?.[1]);

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.post('/auth/login', authLimiter, (req, res) => res.status(401).json({ error: { message: 'Incorrect email or password.' } }));
  // Stands in for GET /api/parking/live: requireAuth would set req.user first.
  app.get('/live-connect', (req, res, next) => { req.user = { id: req.get('x-test-user') }; next(); },
    liveConnectLimiter, (req, res) => res.json({ ok: true }));
  app.use(apiLimiter);
  app.get('/ping', (req, res) => res.json({ ok: true }));
  app.get(C.PARKING_LIVE_PATH, (req, res) => res.json({ ok: true }));
  // Stands in for POST /api/parking/scan: requireAuth + requireRole would set req.user first.
  app.post(C.PARKING_GATE_PATHS[0], (req, res, next) => { req.user = { id: req.get('x-test-user') }; next(); },
    gateLimiter, (req, res) => res.json({ ok: true }));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('signed-in users each get their own allowance, even from the same IP (campus Wi-Fi)', async () => {
  const ana = cookieFor(crypto.randomUUID());
  const ben = cookieFor(crypto.randomUUID());
  for (let i = 0; i < C.API_RATE_LIMIT.max; i += 1) {
    assert.equal((await get('/ping', ana)).status, 200, `request ${i + 1}`);
  }
  assert.equal((await get('/ping', ana)).status, 429); // Ana used up her own allowance
  assert.equal((await get('/ping', ben)).status, 200); // Ben on the same Wi-Fi is not affected
  assert.equal((await get('/ping')).status, 200); // nor are visitors who aren't signed in
});

test('a forged cookie counts as "not signed in", so made-up accounts cannot dodge the limit', async () => {
  const start = remaining(await get('/ping'));
  const forged = cookieFor(crypto.randomUUID(), 'not-the-real-secret-but-long-enough-123');
  const r1 = remaining(await get('/ping', forged));
  const r2 = remaining(await get('/ping', cookieFor('x', 'another-wrong-secret-that-is-long-enough')));
  // All three used the same per-IP allowance instead of getting fresh ones.
  assert.deepEqual([r1, r2], [start - 1, start - 2]);
  assert.ok(start > C.API_RATE_LIMIT.max, 'visitors get the higher per-IP allowance');
});

test('the live map stream is left out of the general limit', async () => {
  const res = await get(C.PARKING_LIVE_PATH, cookieFor(crypto.randomUUID()));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('ratelimit'), null);
});

test('the live map stream has its own per-account reconnect limit', async () => {
  const connect = (user) => fetch(`${base}/live-connect`, { headers: { 'x-test-user': user } });
  for (let i = 0; i < C.PARKING_LIVE_CONNECT_LIMIT.max; i += 1) assert.equal((await connect('ana')).status, 200);
  assert.equal((await connect('ana')).status, 429);
  assert.equal((await connect('ben')).status, 200);
});

test('failed sign-ins: one account is slowed down, other students on the same IP can still try', async () => {
  for (let i = 0; i < C.AUTH_RATE_LIMIT.max; i += 1) assert.equal((await failLogin('ana@gbox.adnu.edu.ph')).status, 401);
  assert.equal((await failLogin('ana@gbox.adnu.edu.ph')).status, 429);
  assert.equal((await failLogin(' ANA@gbox.adnu.edu.ph ')).status, 429, 'same email in another case/spacing');
  assert.equal((await failLogin('ben@gbox.adnu.edu.ph')).status, 401, 'a different account is not blocked');
});

test('failed sign-ins: one IP trying many different accounts is stopped', async () => {
  let blockedAt = null;
  for (let i = 0; i < C.AUTH_IP_RATE_LIMIT.max + 5 && blockedAt === null; i += 1) {
    if ((await failLogin(`guess${i}@gbox.adnu.edu.ph`)).status === 429) blockedAt = i;
  }
  assert.ok(blockedAt !== null && blockedAt <= C.AUTH_IP_RATE_LIMIT.max, `blocked after ${blockedAt}`);
});

test('TRUST_PROXY accepts false/true or a number of proxies, and refuses anything else', () => {
  assert.equal(parseTrustProxy(undefined), 0);
  assert.equal(parseTrustProxy(''), 0);
  assert.equal(parseTrustProxy('false'), 0);
  assert.equal(parseTrustProxy('true'), 1);
  assert.equal(parseTrustProxy(' 2 '), 2);
  for (const bad of ['yes', '-1', '1.5', '99']) assert.throws(() => parseTrustProxy(bad), /TRUST_PROXY/);
});

test('with 2 proxies (Netlify -> Render), the visitor IP is read correctly and cannot be faked', async () => {
  const app = express();
  app.set('trust proxy', parseTrustProxy('2'));
  app.get('/ip', (req, res) => res.json({ ip: req.ip }));
  const s = app.listen(0);
  await new Promise((resolve) => s.once('listening', resolve));
  const ipFor = async (xff) => (await (await fetch(`http://127.0.0.1:${s.address().port}/ip`, {
    headers: { 'X-Forwarded-For': xff },
  })).json()).ip;
  // Netlify appends the visitor's IP; Render then appends Netlify's.
  assert.equal(await ipFor('203.0.113.7, 198.51.100.2'), '203.0.113.7');
  // A visitor who sends a fake X-Forwarded-For only adds entries on the left, which are ignored.
  assert.equal(await ipFor('6.6.6.6, 203.0.113.7, 198.51.100.2'), '203.0.113.7');
  await new Promise((resolve) => s.close(resolve));
});

test('a guard at a busy gate gets the higher gate allowance instead of the general one', async () => {
  const guardId = crypto.randomUUID();
  const scan = () => fetch(base + C.PARKING_GATE_PATHS[0], {
    method: 'POST', headers: { Cookie: cookieFor(guardId), 'x-test-user': guardId },
  });
  assert.ok(C.GATE_RATE_LIMIT.max > C.API_RATE_LIMIT.max);
  for (let i = 0; i < C.API_RATE_LIMIT.max + 10; i += 1) {
    assert.equal((await scan()).status, 200, `scan ${i + 1}`);
  }
  // The gate scans were not taken from the guard's general allowance.
  const ping = await get('/ping', cookieFor(guardId));
  assert.equal(ping.status, 200);
  assert.equal(remaining(ping), C.API_RATE_LIMIT.max - 1);
});
