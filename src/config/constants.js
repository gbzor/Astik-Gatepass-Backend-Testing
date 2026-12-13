// Every fixed rule and limit the backend uses lives here, so a value is changed in one place.
// Settings that differ per machine (secrets, URLs, ports) live in .env and src/config/env.js instead.
//
// Values marked "schema.sql" must match the database rules in src/db/schema.sql (owned by the
// database developer). If one changes, ask them to change the database too.

// ─── Roles and statuses ─────────────────────────────────────────────────────────

// Who can use the system. "admin" and "guard" accounts are never created by sign-up:
// the first admin is seeded, and admins create guard accounts (POST /api/users/guards).
// Guards work at the campus gates: they scan stickers, record entries and exits, and see the map.
export const ROLE = Object.freeze({ STUDENT: 'student', FACULTY: 'faculty', ADMIN: 'admin', GUARD: 'guard' });
export const ROLES = Object.freeze(Object.values(ROLE)); // schema.sql

// Students and faculty: they sign up, own vehicles and apply for stickers.
export const MEMBER_ROLES = Object.freeze([ROLE.STUDENT, ROLE.FACULTY]);
// Roles a person may choose when signing up.
export const SIGNUP_ROLES = MEMBER_ROLES;
// Sign-up roles an admin must confirm before they count. Students and faculty share one email
// domain, so anyone could claim to be faculty (and park in faculty-only sections). Unverified
// faculty can't apply for a sticker, and an admin can't approve one for them (schema.sql 1b).
export const ROLES_NEEDING_VERIFICATION = Object.freeze([ROLE.FACULTY]);
// Roles only an admin can create, through the API.
export const ADMIN_CREATED_ROLES = Object.freeze([ROLE.GUARD]);

// Account status. Only "active" accounts can sign in.
export const USER_STATUS = Object.freeze({ ACTIVE: 'active', DISABLED: 'disabled' });
export const USER_STATUSES = Object.freeze(Object.values(USER_STATUS)); // schema.sql

// The two login pages. Each accepts different roles (see services/auth.service.js).
export const LOGIN_PORTAL = Object.freeze({ MEMBER: 'user', ADMIN: 'admin' });
// Who may use each login page. Staff (admins and gate guards) sign in ONLY on the admin login
// page; students and faculty ONLY on the member login page.
export const PORTAL_ROLES = Object.freeze({
  [LOGIN_PORTAL.MEMBER]: MEMBER_ROLES,
  [LOGIN_PORTAL.ADMIN]: Object.freeze([ROLE.ADMIN, ROLE.GUARD]),
});

// Campus sticker application statuses (schema.sql).
// pending -> approved -> expired, or pending -> rejected. Admins only approve or reject;
// the database sets 'expired' itself once expires_at has passed (expire_stickers()).
export const STICKER_STATUS = Object.freeze({
  PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected', EXPIRED: 'expired',
});
export const STICKER_STATUSES = Object.freeze(Object.values(STICKER_STATUS));

// Vehicle types a user can register (schema.sql).
export const VEHICLE_TYPES = Object.freeze(['car', 'motorcycle', 'tricycle', 'van', 'other']);

// ─── Accounts and passwords ─────────────────────────────────────────────────────

// bcrypt work factor for password hashing. Higher = slower to crack (and to log in).
export const BCRYPT_COST = 12;

// New passwords: at least this long, with a letter, a number and a symbol.
export const PASSWORD_MIN_LENGTH = 8;
// bcrypt only uses the first 72 BYTES (emoji and accented letters take 2-4 bytes each),
// so longer passwords would be silently cut short. Checked in bytes, not characters.
export const PASSWORD_MAX_BYTES = 72;
// Login form only: stops huge inputs from reaching bcrypt.
export const LOGIN_PASSWORD_MAX_LENGTH = 200;

// First and last names (schema.sql: VARCHAR(60)).
export const NAME_MAX_LENGTH = 60;
export const NAME_PATTERN = /^[\p{L} .'-]+$/u;

// Longest valid email address (RFC 5321; schema.sql: VARCHAR(254)).
export const EMAIL_MAX_LENGTH = 254;

// Student ID or Employee ID (schema.sql: VARCHAR(20)). Stored in capitals.
export const SCHOOL_ID_MIN_LENGTH = 4;
export const SCHOOL_ID_MAX_LENGTH = 20;
export const SCHOOL_ID_PATTERN = /^[A-Z0-9-]+$/;

// The first admin account, created at startup from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD in .env
// (see src/db/seed.js). Its password must be at least this long, and it gets this fixed ID.
export const SEED_ADMIN_PASSWORD_MIN_LENGTH = 12;
export const SEED_ADMIN_SCHOOL_ID = 'ADMIN-0001';

// The fixed staff accounts created with `npm run db:staff` (src/db/staff.js) before going live.
export const STAFF_ADMIN_COUNT = 4;
export const STAFF_GUARD_COUNT = 4;
export const STAFF_PASSWORD_MIN_LENGTH = 12;

// ─── Profile details (asked at sign-up) ─────────────────────────────────────────
// The choices must match the frontend's sign-up dropdowns. To offer another program or
// department, add it here (and tell the frontend team). schema.sql: VARCHAR sizes below.
// Students: program + year level. Faculty: department + position.
export const PROGRAMS = Object.freeze(['BSIT']); // schema.sql: users.program VARCHAR(20)
export const YEAR_LEVELS = Object.freeze(['1st Year', '2nd Year', '3rd Year', '4th Year']); // VARCHAR(10)
export const DEPARTMENTS = Object.freeze(['College of Computer Studies']); // VARCHAR(80)
export const FACULTY_POSITIONS = Object.freeze([ // users.faculty_position VARCHAR(40)
  'Instructor', 'Assistant Professor', 'Associate Professor', 'Professor',
]);
// Which profile fields belong to which role (API names). Other roles may not send them.
export const ROLE_PROFILE_FIELDS = Object.freeze({
  student: Object.freeze(['program', 'yearLevel']),
  faculty: Object.freeze(['department', 'position']),
});

// Driver's licence number, e.g. "N01-23-456789" (LTO). Personal data: only the driver and admins
// see it. Stored in capitals (schema.sql: users.license_number VARCHAR(20)).
export const LICENSE_NUMBER_MIN_LENGTH = 5;
export const LICENSE_NUMBER_MAX_LENGTH = 20;
export const LICENSE_NUMBER_PATTERN = /^[A-Z0-9-]+$/;

// ─── Vehicles ───────────────────────────────────────────────────────────────────

// How many vehicles one student or faculty member may register (limits spam/abuse).
export const MAX_VEHICLES_PER_USER = 5;

// Plate numbers, e.g. "ABC 1234" (schema.sql: '^[A-Z0-9 -]{3,15}$'). Stored in capitals.
export const PLATE_NUMBER_MIN_LENGTH = 3;
export const PLATE_NUMBER_MAX_LENGTH = 15;
export const PLATE_NUMBER_PATTERN = /^[A-Z0-9 -]+$/;

// Optional details such as "Toyota", "Vios" or "Pearl White" (schema.sql: VARCHAR sizes).
export const VEHICLE_MAKE_MAX_LENGTH = 40;
export const VEHICLE_MODEL_MAX_LENGTH = 40;
export const VEHICLE_COLOR_MAX_LENGTH = 30;
export const VEHICLE_DETAIL_PATTERN = /^[\p{L}\p{N} .'&/-]*$/u;

// ─── Campus stickers ────────────────────────────────────────────────────────────

// Printed on the physical sticker, e.g. "2026-0001" (schema.sql: VARCHAR(20)). Stored in capitals.
export const STICKER_NUMBER_MAX_LENGTH = 20;
export const STICKER_NUMBER_PATTERN = /^[A-Z0-9-]+$/;

// Longest validity an admin can give a sticker when approving it (about 2 school years).
export const STICKER_MAX_VALIDITY_DAYS = 730;
// Default validity duration when a sticker is approved (exactly 2 years upon approval).
export const STICKER_VALIDITY_YEARS = 2;
// How often the server marks lapsed approved stickers as 'expired' (also runs once at start).
// Only on a normal server (npm start). On Vercel the daily cron job does it instead (vercel.json).
export const STICKER_EXPIRY_JOB_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

// Sticker restriction: the days of the week a sticker may enter campus, chosen by the admin when
// approving (e.g. Mon-Fri). No days chosen = every day. Checked at the gate in campus time.
// The index + 1 is the ISO day number stored in the database (mon = 1 ... sun = 7;
// schema.sql: campus_stickers.allowed_days SMALLINT[]).
export const WEEK_DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

// ─── Application documents (uploads) ────────────────────────────────────────────
// Every applicant uploads all four before an admin can approve the sticker.
// API name -> database value (schema.sql: application_documents.type).
export const DOCUMENT_TYPE = Object.freeze({
  driversLicense: 'drivers_license',
  officialReceipt: 'official_receipt',
  schoolId: 'school_id',
  certificateOfRegistration: 'certificate_of_registration',
});
export const DOCUMENT_TYPES = Object.freeze(Object.keys(DOCUMENT_TYPE));
// File types accepted, recognised from the file's first bytes (never its name or the browser's
// claim). mime -> extension used for the download name. schema.sql: application_documents.mime_type.
export const DOCUMENT_MIME_TYPES = Object.freeze({
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
});
// Vercel refuses request bodies over 4.5 MB, so one file per request and at most 4 MB each.
export const DOCUMENT_MAX_BYTES = 4 * 1024 * 1024; // schema.sql: application_documents.size_bytes CHECK
export const DOCUMENT_MIN_BYTES = 100; // anything smaller can't be a real scan or photo
// Where uploads are kept: 'local' (a folder on this PC, for development and tests) or 'supabase'
// (a PRIVATE Supabase Storage bucket, for the deployed system).
export const STORAGE_DRIVER = Object.freeze({ LOCAL: 'local', SUPABASE: 'supabase' });
export const STORAGE_DRIVERS = Object.freeze(Object.values(STORAGE_DRIVER));
export const STORAGE_TIMEOUT_MS = 15 * 1000;

// Reason shown to the applicant when an application is rejected.
export const REJECTION_REASON_MIN_LENGTH = 3;
export const REJECTION_REASON_MAX_LENGTH = 500;

// The campus time zone (Philippines, UTC+8). A date-only expiry means the end of that day here.
export const CAMPUS_UTC_OFFSET = '+08:00';

export const DAY_MS = 24 * 60 * 60 * 1000;

// ─── Parking ────────────────────────────────────────────────────────────────────

// Who may scan stickers and record a vehicle's entry and exit: gate guards, and admins.
export const PARKING_RECORDER_ROLES = Object.freeze([ROLE.ADMIN, ROLE.GUARD]);

// What the guard should do after scanning a car (POST /api/parking/scan).
//   enter  = it may come in: pick a section (the API suggests one)
//   exit   = it's parked inside right now: record its exit
//   refuse = it may not come in (the reason is sent along)
export const PARKING_SCAN_ACTION = Object.freeze({ ENTER: 'enter', EXIT: 'exit', REFUSE: 'refuse' });

// A parking record is "parked" while it has no exit time, and "exited" once it has one.
// Not stored as a column: worked out from parking_records.exited_at (schema.sql).
export const PARKING_STATUS = Object.freeze({ PARKED: 'parked', EXITED: 'exited' });
export const PARKING_STATUSES = Object.freeze(Object.values(PARKING_STATUS));

// Parking area names, e.g. "Main Gate Lot" (schema.sql: VARCHAR(80), unique ignoring case).
export const PARKING_AREA_NAME_MAX_LENGTH = 80;
export const PARKING_AREA_NAME_PATTERN = /^[\p{L}\p{N} .,'()&/#-]+$/u;

// Optional text about an area, e.g. "Next to the library, 2 levels" (schema.sql: VARCHAR(500),
// NULL or not blank).
export const PARKING_AREA_DESCRIPTION_MAX_LENGTH = 500;

// Most vehicles one parking area can hold (schema.sql only requires more than 0).
// Stops typos like 50000 from making an area look endlessly free.
export const PARKING_AREA_CAPACITY_MAX = 5000;

// Map coordinates (schema.sql: NUMERIC(9,6), so 6 decimal places, about 10 cm).
export const LATITUDE_MIN = -90;
export const LATITUDE_MAX = 90;
export const LONGITUDE_MIN = -180;
export const LONGITUDE_MAX = 180;
export const COORDINATE_DECIMALS = 6;

// Fields the parking lists can be sorted by, and their default. Every name must also be in
// the matching SORTABLE map in services/parking.service.js.
export const PARKING_RECORD_SORT_FIELDS = Object.freeze(['enteredAt', 'exitedAt', 'plateNumber', 'areaName']);
export const PARKING_RECORD_SORT_DEFAULT = 'enteredAt';
export const PARKING_AREA_SORT_FIELDS = Object.freeze(['name', 'capacity', 'createdAt']);
export const PARKING_AREA_SORT_DEFAULT = 'name';

// ─── Campus parking map (Ateneo de Naga University) ─────────────────────────────
// Served to the frontend by GET /api/parking/map. The frontend draws it with MapLibre GL JS and
// OpenFreeMap tiles: free, open source, no API key and no billing account (Google Maps needs one).
// Coordinates are [longitude, latitude] (GeoJSON order). Campus outline and gates come from
// OpenStreetMap (© OpenStreetMap contributors, ODbL); section shapes were drawn by the team.

// Map tiles and the credit that must stay visible on the map (OpenFreeMap / OpenStreetMap terms).
export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const MAP_ATTRIBUTION = '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors';

// Locks the map to the campus: it can't be dragged outside LOCK_BOUNDS or zoomed out past
// MIN_ZOOM, and rotating/tilting is off. LOCK_BOUNDS is the campus plus a small margin so the
// parts of section B on the road just outside the mapped campus edge stay visible.
export const CAMPUS_MAP = Object.freeze({
  name: 'Ateneo de Naga University',
  center: Object.freeze([123.18456, 13.63095]),
  fitBounds: Object.freeze([Object.freeze([123.18308, 13.62913]), Object.freeze([123.18604, 13.63277])]),
  lockBounds: Object.freeze([Object.freeze([123.1822, 13.6283]), Object.freeze([123.1869, 13.6336])]),
  minZoom: 16.5,
  maxZoom: 20,
  allowRotation: false,
  // OpenStreetMap way 222268858 (the campus outline).
  boundary: Object.freeze([
    [123.18604, 13.631261], [123.185113, 13.63167], [123.185366, 13.632394], [123.184223, 13.632772],
    [123.18405, 13.632237], [123.18389, 13.632281], [123.183788, 13.632004], [123.183526, 13.631636],
    [123.183479, 13.631493], [123.183476, 13.631215], [123.183086, 13.630413], [123.183078, 13.630375],
    [123.183121, 13.63011], [123.183078, 13.629782], [123.183086, 13.629744], [123.18311, 13.62972],
    [123.183379, 13.629645], [123.183906, 13.629515], [123.184327, 13.629418], [123.18458, 13.629346],
    [123.18493, 13.629192], [123.185062, 13.629134], [123.185148, 13.62929], [123.185111, 13.629315],
    [123.185203, 13.629516], [123.185176, 13.62953], [123.185283, 13.629765], [123.185305, 13.629755],
    [123.185572, 13.630315], [123.185598, 13.630304], [123.18604, 13.631261],
  ].map((p) => Object.freeze(p))),
});

// Parking sections. A parking area belongs to the section whose shape contains the area's
// latitude/longitude (worked out by the API, no database column needed). allowedRoles is
// ENFORCED at entry: a vehicle whose owner has another role is refused (403).
// labelAt is a point inside the shape: where the map puts the label, and a good spot for the
// section's sample parking area. Capacities come from the parking areas inside each section.
const ring = (points) => Object.freeze(points.map((p) => Object.freeze(p)));
export const PARKING_SECTIONS = Object.freeze([
  Object.freeze({
    code: 'A',
    name: 'Section A',
    description: 'Road strip south of the Alingal Building',
    allowedRoles: Object.freeze([ROLE.FACULTY]),
    labelAt: Object.freeze([123.18411, 13.6315]),
    boundary: ring([[123.184006, 13.631645], [123.184282, 13.631519], [123.184225, 13.631376],
      [123.183932, 13.631477], [123.184006, 13.631645]]),
  }),
  Object.freeze({
    code: 'B',
    name: 'Section B',
    description: 'West road beside the soccer field and the road between the field and Alingal',
    allowedRoles: Object.freeze([ROLE.STUDENT]),
    labelAt: Object.freeze([123.18452, 13.63174]),
    boundary: ring([[123.1841, 13.63274], [123.1843, 13.63266], [123.18406, 13.63201], [123.18505, 13.63166],
      [123.185, 13.63147], [123.18394, 13.63183], [123.18383, 13.63195], [123.1841, 13.63274]]),
  }),
  Object.freeze({
    code: 'C',
    name: 'Section C',
    description: 'Parking lot and curved road beside Coko Cafe',
    allowedRoles: Object.freeze([ROLE.STUDENT]),
    labelAt: Object.freeze([123.18525, 13.6313]),
    boundary: ring([[123.185103, 13.631464], [123.185437, 13.631286], [123.185442, 13.631193],
      [123.18534, 13.630924], [123.185282, 13.630945], [123.18531, 13.631165], [123.185224, 13.631231],
      [123.185046, 13.631316], [123.185103, 13.631464]]),
  }),
  Object.freeze({
    code: 'D',
    name: 'Section D',
    description: 'Parking lot by the Dolan, Phelan and Engineering buildings',
    allowedRoles: Object.freeze([ROLE.STUDENT]),
    labelAt: Object.freeze([123.18412, 13.6299]),
    boundary: ring([[123.183835, 13.629908], [123.183921, 13.630098], [123.184404, 13.629883],
      [123.184339, 13.629742], [123.183835, 13.629908]]),
  }),
  Object.freeze({
    code: 'E',
    name: 'Section E',
    description: 'East road strip by the main gate',
    allowedRoles: Object.freeze([ROLE.FACULTY]),
    labelAt: Object.freeze([123.185121, 13.630408]),
    boundary: ring([[123.185172, 13.63069], [123.185325, 13.63069], [123.185055, 13.6301],
      [123.184932, 13.630153], [123.185172, 13.63069]]),
  }),
]);

// How full a section looks on the map. ALMOST_FULL from this share of spaces taken.
// CLOSED = the section has no active parking area.
export const PARKING_SECTION_STATUS = Object.freeze({
  AVAILABLE: 'available', ALMOST_FULL: 'almost_full', FULL: 'full', CLOSED: 'closed',
});
export const PARKING_SECTION_STATUSES = Object.freeze(Object.values(PARKING_SECTION_STATUS));
export const PARKING_SECTION_ALMOST_FULL_RATIO = 0.8;

// Campus gates, each with a guard (OpenStreetMap "Guard House" buildings).
export const CAMPUS_GATES = Object.freeze([
  Object.freeze({ code: '1', name: 'Gate 1 (Main Gate)', street: 'Pedro Santos Street / Ateneo Avenue', location: Object.freeze([123.185542, 13.630218]) }),
  Object.freeze({ code: '2', name: 'Gate 2', street: 'Santa Cruz Street', location: Object.freeze([123.183422, 13.629732]) }),
  Object.freeze({ code: '3', name: 'Gate 3', street: 'Queborac Street', location: Object.freeze([123.184557, 13.632596]) }),
]);

// Gate codes accepted by entry, exit and scan (gateCode). schema.sql: gates.code.
export const GATE_CODES = Object.freeze(CAMPUS_GATES.map((g) => g.code));

// Live map updates (GET /api/parking/live, Server-Sent Events). One open connection per map
// instead of repeated requests, so shared campus Wi-Fi never hits the API rate limit.
export const PARKING_LIVE = Object.freeze({
  heartbeatMs: 25 * 1000, // keeps proxies from closing a quiet connection
  // Then the browser reconnects and the session is checked again. Kept under Vercel's 300-second
  // function limit (Hobby plan), so the server ends the stream cleanly before Vercel cuts it.
  maxStreamMs: 4 * 60 * 1000,
  // While maps are open, each server copy re-reads the counts this often and sends them if they
  // changed. On Vercel several copies run at once, and an entry recorded on one copy can't tell
  // the maps connected to another; this check makes them catch up within a few seconds.
  pollMs: 5 * 1000,
  retryMs: 5 * 1000, // how long the browser waits before reconnecting
  debounceMs: 250, // several entries in a burst are sent as one update
  maxConnections: 1000, // whole server
  maxConnectionsPerUser: 3, // e.g. a phone and two browser tabs
  // A reconnecting map gets the last counts again instead of a fresh database read, if they're
  // newer than this and nothing changed since (every entry/exit clears it).
  snapshotCacheMs: 15 * 1000,
});

// Sticker QR code (printed on the sticker, scanned by the guard at the gate). It holds the prefix,
// the sticker number and a signature: "ASTIK-STICKER:2026-0001.<signature>". No names, plates or
// other personal data. The signature is an HMAC made with STICKER_QR_SECRET (.env), so a QR code
// someone printed with a guessed sticker number is refused (utils/stickerQr.js).
export const STICKER_QR_PREFIX = 'ASTIK-STICKER:';
export const STICKER_QR_SIGNATURE_SEPARATOR = '.';
// 16 bytes of HMAC-SHA256 (128 bits), written as 22 base64url characters.
export const STICKER_QR_SIGNATURE_BYTES = 16;
export const STICKER_QR_SIGNATURE_LENGTH = 22;
// Shortest STICKER_QR_SECRET accepted (checked in src/config/env.js).
export const STICKER_QR_SECRET_MIN_LENGTH = 32;
// Longest scanned QR text accepted (prefix + sticker number + separator + signature, with room to spare).
export const STICKER_QR_TEXT_MAX_LENGTH = 100;
export const STICKER_QR = Object.freeze({ widthPx: 512, margin: 2, errorCorrectionLevel: 'M' });

// ─── Lists, search and sorting ──────────────────────────────────────────────────

// Record lists: default and largest page size (stops one request from dumping every row).
export const PAGE_SIZE_DEFAULT = 20;
export const PAGE_SIZE_MAX = 100;
// Highest page number accepted (keeps OFFSET values sane).
export const PAGE_NUMBER_MAX = 100000;

// ?q= search text: letters, numbers and a few punctuation marks only.
export const SEARCH_TEXT_MAX_LENGTH = 100;
export const SEARCH_TEXT_PATTERN = /^[\p{L}\p{N} .@'_-]*$/u;

// Invisible control characters (NUL, escape codes, ...) are never real typing. Any text field that
// contains one is refused before it reaches the database or a log. Tab, line feed and carriage
// return are allowed, because announcements and descriptions may span lines.
// eslint-disable-next-line no-control-regex
export const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const SORT_ORDERS = Object.freeze(['asc', 'desc']);
export const SORT_ORDER_DEFAULT = 'desc';

// Fields each admin list can be sorted by. Every name here must also be in the
// matching SORTABLE map in the service, which turns it into a database column.
export const USER_SORT_FIELDS = Object.freeze(['createdAt', 'lastName', 'firstName', 'email', 'schoolId']);
export const VEHICLE_SORT_FIELDS = Object.freeze(['createdAt', 'plateNumber', 'type', 'make']);
export const STICKER_SORT_FIELDS = Object.freeze(['createdAt', 'reviewedAt', 'status', 'plateNumber', 'stickerNumber', 'expiresAt']);
export const SORT_FIELD_DEFAULT = 'createdAt';

// ?from=2026-08-01&to=2026-12-31 on admin lists: the widest date range one request may ask for
// (about 5 school years), so a typo like year 20266 is refused instead of searched.
export const DATE_RANGE_MAX_DAYS = 1830;

// ─── Admin dashboard and activity feed ──────────────────────────────────────────

// Dashboard counts: "new" means created within this many days; "expiring soon" means an
// approved sticker that runs out within this many days.
export const DASHBOARD_NEW_WITHIN_DAYS = 7;
export const DASHBOARD_EXPIRING_WITHIN_DAYS = 30;

// Admin Guards page (GET /api/admin/guards): a guard counts as "on duty" if they recorded an
// entry or exit within this many minutes.
export const GUARD_ACTIVE_WITHIN_MINUTES = 60;

// What the recent activities feed (GET /api/admin/activities) reports. Each one is read from
// the time stamps the main tables already keep, so no extra table is needed.
export const ACTIVITY_TYPE = Object.freeze({
  USER_REGISTERED: 'user_registered', // a student or faculty member signed up
  VEHICLE_REGISTERED: 'vehicle_registered', // a vehicle was added
  STICKER_SUBMITTED: 'sticker_submitted', // a sticker application was sent
  STICKER_APPROVED: 'sticker_approved', // an admin approved it
  STICKER_REJECTED: 'sticker_rejected', // an admin rejected it
});
export const ACTIVITY_TYPES = Object.freeze(Object.values(ACTIVITY_TYPE));

// ─── HTTP and security ──────────────────────────────────────────────────────────

// Largest JSON request body accepted.
export const JSON_BODY_LIMIT = '100kb';

// HTTP methods the frontend may use across origins.
export const CORS_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']); // PUT: document uploads

// Shortest JWT_SECRET the app will start with (checked in src/config/env.js).
export const JWT_SECRET_MIN_LENGTH = 32;
// The only signing algorithm accepted, so a forged token can't pick a weaker one.
export const JWT_ALGORITHM = 'HS256';

// Login session cookie. HttpOnly is always on (see middleware/auth.js).
export const SESSION_COOKIE_NAME = 'gp_session';
export const SESSION_COOKIE_PATH = '/api';
// "strict": not sent on requests from other sites (blocks CSRF).
export const SESSION_COOKIE_SAME_SITE = 'strict';

// Rate limits (middleware/rateLimits.js). Everyone on the campus Wi-Fi shares ONE public IP, so
// limits are counted per signed-in ACCOUNT wherever possible, and per IP only for visitors who
// aren't signed in.
// - API_RATE_LIMIT: requests per signed-in account.
// - API_ANON_RATE_LIMIT: requests per IP from visitors who aren't signed in (login pages, the
//   "who am I?" check on page load). High, because a whole campus can share that IP.
// - AUTH_RATE_LIMIT: FAILED sign-ins/sign-ups per IP + email (slows password guessing on one
//   account without locking out the rest of the campus).
// - AUTH_IP_RATE_LIMIT: FAILED sign-ins/sign-ups per IP across all emails (stops one attacker
//   trying many accounts).
// - PARKING_LIVE_CONNECT_LIMIT: opens of the live map stream per account. The stream is left
//   out of the general limit because hosting proxies may cut it every ~30 s and the browser
//   reconnects by itself.
export const API_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, max: 300 });
export const API_ANON_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, max: 1500 });
export const AUTH_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, max: 10 });
export const AUTH_IP_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, max: 100 });
export const PARKING_LIVE_CONNECT_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, max: 120 });
// The live map route, as seen inside the /api router (used to leave it out of the general limit).
export const PARKING_LIVE_PATH = '/parking/live';
// Gate routes (scan, entry, exit), as seen inside the /api router. A guard at a busy gate sends two
// requests per car (scan, then entry), so these routes have their own, higher per-account limit
// (GATE_RATE_LIMIT, counted only after the guard/admin check) instead of API_RATE_LIMIT.
export const PARKING_GATE_PATHS = Object.freeze(['/parking/scan', '/parking/entry', '/parking/exit']);
// 1200 per 15 minutes = more than one car every 2 seconds, per guard.
export const GATE_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, max: 1200 });

// How many proxies may sit in front of the API (TRUST_PROXY in .env). Render alone = 1;
// a frontend host forwarding /api (Netlify/Vercel) and then Render = 2.
export const TRUST_PROXY_MAX_HOPS = 5;

// Where rate-limit counters are kept (RATE_LIMIT_STORE in .env): 'memory' (one server, e.g. your
// PC) or 'postgres' (shared by every server copy, needed on Vercel). Default: postgres in production.
export const RATE_LIMIT_STORE = Object.freeze({ MEMORY: 'memory', POSTGRES: 'postgres' });
export const RATE_LIMIT_STORES = Object.freeze(Object.values(RATE_LIMIT_STORE));

// Scheduled job (GET /api/internal/cron/daily, run by Vercel Cron once a day; see vercel.json).
// Shortest CRON_SECRET accepted (Vercel sends it as "Authorization: Bearer <CRON_SECRET>").
export const CRON_SECRET_MIN_LENGTH = 32;
export const CRON_DAILY_PATH = '/internal/cron/daily';

// Contact number as people type it: "0917 123 4567", "+63 917-123-4567", "639171234567".
// Spaces, hyphens, dots and brackets are removed, then it's stored as +639XXXXXXXXX
// (PH_MOBILE_PATTERN in the Notifications section).
export const PHONE_SEPARATORS = /[\s().-]/g;

// Postgres error codes the services turn into friendly messages.
export const PG_ERROR = Object.freeze({
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  RESTRICT_VIOLATION: '23001',
});
// Deleting a row other tables still point at. Which code Postgres uses depends on the
// foreign key's ON DELETE rule: RESTRICT gives 23001, NO ACTION gives 23503.
export const PG_STILL_REFERENCED = Object.freeze([PG_ERROR.RESTRICT_VIOLATION, PG_ERROR.FOREIGN_KEY_VIOLATION]);

// ─── Database ───────────────────────────────────────────────────────────────────

// Most connections the database pool opens at once (see src/db/index.js). Keep it small: free
// Supabase and Neon plans only allow a limited number of connections in total.
export const DB_POOL_MAX_CONNECTIONS = 10;
// Highest DB_POOL_MAX accepted from .env. On Vercel use a small value (e.g. 3): every server copy
// opens its own pool, and the free database allows only a limited number of connections.
export const DB_POOL_MAX_LIMIT = 50;

// What an ID must look like before it is sent to a uuid column. Anything else can't match a row,
// and Postgres would answer with an error instead of "not found".
export const UUID_PATTERN = /^[0-9a-f-]{36}$/i;

// ─── Notifications ──────────────────────────────────────────────────────────

// SMS providers supported by the notification service.
export const SMS_PROVIDER = Object.freeze({
  CONSOLE: 'console',
  TWILIO: 'twilio',
  ANDROID_GATEWAY: 'android-gateway',
  TEXTBEE: 'textbee',
});

// textbee.dev (free plan: 1 Android phone, 50 SMS a day, 300 a month, no credit card). The
// address is fixed here, so a setting can never point the server at another site.
export const TEXTBEE_SEND_URL = 'https://api.textbee.dev/api/v1/gateway/send-sms';
export const SMS_PROVIDERS = Object.freeze(Object.values(SMS_PROVIDER));

// Standard single-segment GSM text character limit.
export const SMS_MAX_LENGTH = 160;

// Philippine mobile number format (E.164, schema.sql: VARCHAR(13)).
export const PH_MOBILE_PATTERN = /^\+639\d{9}$/;

// How an email was handled: printed to the server console (no SMTP_HOST set, free local
// development) or sent through the SMTP server in .env.
export const EMAIL_MODE = Object.freeze({ CONSOLE: 'console', SMTP: 'smtp' });

// Longest wait for an SMS provider (Twilio, Android gateway) or the SMTP server before giving up,
// so a slow provider can never hold up a request such as POST /sticker-applications/reminders.
export const NOTIFICATION_TIMEOUT_MS = 10 * 1000;

// Renewal notification intervals: reminders sent at 3 months and 1 month before expiry.
export const STICKER_RENEWAL_REMINDER_MONTHS = Object.freeze([3, 1]);


// ─── Notification Management ────────────────────────────────────────────────

// Notification delivery statuses.
export const NOTIFICATION_STATUS = Object.freeze({
  PENDING: 'pending',
  SENT: 'sent',
  FAILED: 'failed',
});
export const NOTIFICATION_STATUSES = Object.freeze(Object.values(NOTIFICATION_STATUS));

// Notification channels.
export const NOTIFICATION_CHANNEL = Object.freeze({
  EMAIL: 'email',
  SMS: 'sms',
});
export const NOTIFICATION_CHANNELS = Object.freeze(Object.values(NOTIFICATION_CHANNEL));

// Max delivery retry attempts for transient delivery failures.
export const NOTIFICATION_MAX_RETRIES = 3;

// Delay between retry attempts (milliseconds).
export const NOTIFICATION_RETRY_DELAY_MS = 500;

// Most notifications kept in server memory as a fast cache (the database keeps all of them).
// The oldest are dropped first, so memory can't grow without limit.
export const NOTIFICATION_MEMORY_MAX = 500;

// Longest provider error text saved in the history (after phone numbers and emails are masked).
export const NOTIFICATION_ERROR_MAX_LENGTH = 300;

// GET /api/notifications?recipient=: longest search text.
export const NOTIFICATION_RECIPIENT_FILTER_MAX_LENGTH = 254;

// Announcements are sent in the background, this many recipients at a time, so one slow
// provider doesn't hold up the admin's request and the SMTP/SMS provider isn't flooded.
export const ANNOUNCEMENT_SEND_CONCURRENCY = 5;
// Shown in the reply to POST /api/notifications/announcements while it is still being sent.
export const ANNOUNCEMENT_STATUS_SENDING = 'sending';

// Window within which identical notifications are suppressed as duplicates (5 minutes).
export const NOTIFICATION_DEDUP_WINDOW_MS = 5 * 60 * 1000;


// Basic email sanity pattern for runtime notification delivery validation.
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ─── Admin Notification Integration ─────────────────────────────────────────

// Target audience categories for admin announcements.
export const ANNOUNCEMENT_TARGET = Object.freeze({
  ALL: 'all',
  STUDENT: ROLE.STUDENT,
  FACULTY: ROLE.FACULTY,
  SELECTED: 'selected',
});
export const ANNOUNCEMENT_TARGETS = Object.freeze(Object.values(ANNOUNCEMENT_TARGET));

// Admin announcement validation limits.
export const ANNOUNCEMENT_TITLE_MIN_LENGTH = 3;
export const ANNOUNCEMENT_TITLE_MAX_LENGTH = 150;
export const ANNOUNCEMENT_MESSAGE_MIN_LENGTH = 5;
export const ANNOUNCEMENT_MESSAGE_MAX_LENGTH = 2000;
export const ANNOUNCEMENT_MAX_SELECTED_USERS = 100;
