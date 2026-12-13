-- Astik Gate Pass: schema with relationships + constraints (Postgres 13+).
-- Tables are created in dependency order. Safe to re-run on a FRESH database.
-- If an older version of this file was already run, run reset.sql first (dev only, deletes data)
-- (CREATE TABLE IF NOT EXISTS silently skips tables that already exist).

-- NOTE: values copied from src/config/constants.js are marked "constants.js: NAME" below. SQL can't
-- import JavaScript, so when you change one of those constants, change the matching line here too.

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role            VARCHAR(10)  NOT NULL CHECK (role IN ('student', 'faculty', 'admin', 'guard')), -- constants.js: ROLES
  status          VARCHAR(10)  NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')), -- constants.js: USER_STATUSES (default = USER_STATUS.ACTIVE)
  first_name      VARCHAR(60)  NOT NULL CHECK (btrim(first_name) <> ''), -- constants.js: NAME_MAX_LENGTH
  last_name       VARCHAR(60)  NOT NULL CHECK (btrim(last_name) <> ''), -- constants.js: NAME_MAX_LENGTH
  email           VARCHAR(254) NOT NULL UNIQUE, -- constants.js: EMAIL_MAX_LENGTH
  school_id       VARCHAR(20)  NOT NULL UNIQUE, -- constants.js: SCHOOL_ID_MAX_LENGTH
  password_hash   TEXT         NOT NULL,
  -- Agreed with the SMS developer: +639XXXXXXXXX (E.164, PH mobile). Nullable.
  contact_number  VARCHAR(13)  CHECK (contact_number ~ '^\+639[0-9]{9}$'),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lowercase     CHECK (email = lower(email)),
  CONSTRAINT users_email_format        CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  CONSTRAINT users_school_id_uppercase CHECK (school_id = upper(school_id)),
  CONSTRAINT users_school_id_not_blank CHECK (btrim(school_id) <> ''),
  -- Lets other tables prove "this user really is an admin" (see admin_accounts).
  CONSTRAINT users_id_role_key UNIQUE (id, role)
);

-- Databases created before the 'guard' role existed have the old 3-value role CHECK. Find it by its
-- definition (not by guessing its name) and replace it, only if 'guard' is missing from it.
-- Guards are created by an admin through the API; they never get an admin_accounts row (see below).
DO $$
DECLARE
  old_check TEXT;
BEGIN
  SELECT conname INTO old_check
    FROM pg_constraint
   WHERE conrelid = 'users'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) ~ '\mrole\M'
     AND pg_get_constraintdef(oid) NOT LIKE '%guard%'
   LIMIT 1;
  IF old_check IS NOT NULL THEN
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', old_check);
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('student', 'faculty', 'admin', 'guard')); -- constants.js: ROLES
  END IF;
END $$;

-- 1b. ROLE VERIFICATION -------------------------------------------------------
-- Students and faculty share one email domain, so the role is chosen at sign-up and an admin
-- confirms it. role_verified_at is NULL until then. Unverified faculty can't apply for a sticker
-- (and an admin can't approve one for them), so nobody can park in a faculty-only section by
-- claiming to be faculty. constants.js: ROLES_NEEDING_VERIFICATION.
-- role_verified_by points at users (not admin_accounts, which is created further down).
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS role_verified_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- 1c. PROFILE DETAILS (added 2026-12-08 for the frontend's sign-up form; DB developer: please review)
-- Students give program + year level, faculty give department + position, at sign-up (the API
-- requires them; NULL here so admins, guards and accounts made earlier stay valid).
-- faculty_position is not called "position" so it can't be confused with admin_accounts.position.
-- license_number is the driver's licence: personal data, only the driver and admins see it.
-- constants.js: PROGRAMS, YEAR_LEVELS, DEPARTMENTS, FACULTY_POSITIONS, LICENSE_NUMBER_* (the lists
-- are checked by the API, so adding a program needs no database change).
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS program          VARCHAR(20) CHECK (program IS NULL OR btrim(program) <> ''),
  ADD COLUMN IF NOT EXISTS year_level       VARCHAR(10) CHECK (year_level IS NULL OR btrim(year_level) <> ''),
  ADD COLUMN IF NOT EXISTS department       VARCHAR(80) CHECK (department IS NULL OR btrim(department) <> ''),
  ADD COLUMN IF NOT EXISTS faculty_position VARCHAR(40) CHECK (faculty_position IS NULL OR btrim(faculty_position) <> ''),
  ADD COLUMN IF NOT EXISTS license_number   VARCHAR(20)
    CHECK (license_number IS NULL OR license_number ~ '^[A-Z0-9-]{5,20}$'); -- constants.js: LICENSE_NUMBER_PATTERN

-- 2. ADMIN ACCOUNTS ---------------------------------------------------------
-- Extra details for admins. Login stays in users (role = 'admin').
CREATE TABLE IF NOT EXISTS admin_accounts (
  user_id     UUID PRIMARY KEY,
  role        VARCHAR(10) NOT NULL DEFAULT 'admin' CHECK (role = 'admin'), -- constants.js: ROLE.ADMIN
  position    VARCHAR(80),
  is_super    BOOLEAN     NOT NULL DEFAULT FALSE,
  created_by  UUID REFERENCES admin_accounts(user_id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Only a users row whose role is 'admin' can be an admin account.
  CONSTRAINT admin_accounts_user_fk
    FOREIGN KEY (user_id, role) REFERENCES users(id, role) ON DELETE CASCADE
);

-- 3. VEHICLES  (users 1 --- * vehicles) -------------------------------------
CREATE TABLE IF NOT EXISTS vehicles (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  plate_number  VARCHAR(15) NOT NULL UNIQUE, -- constants.js: PLATE_NUMBER_MAX_LENGTH
  type          VARCHAR(15) NOT NULL CHECK (type IN ('car', 'motorcycle', 'tricycle', 'van', 'other')), -- constants.js: VEHICLE_TYPES
  make          VARCHAR(40), -- constants.js: VEHICLE_MAKE_MAX_LENGTH
  model         VARCHAR(40), -- constants.js: VEHICLE_MODEL_MAX_LENGTH
  color         VARCHAR(30), -- constants.js: VEHICLE_COLOR_MAX_LENGTH
  -- FALSE = deactivated: kept for sticker/parking history but no longer usable.
  is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vehicles_plate_uppercase CHECK (plate_number = upper(plate_number)),
  CONSTRAINT vehicles_plate_format    CHECK (plate_number ~ '^[A-Z0-9 -]{3,15}$'), -- constants.js: PLATE_NUMBER_PATTERN, PLATE_NUMBER_MIN_LENGTH, PLATE_NUMBER_MAX_LENGTH
  -- Lets child tables prove "this vehicle belongs to this user".
  CONSTRAINT vehicles_id_owner_key UNIQUE (id, owner_id)
);
-- For databases created before is_active existed (CREATE TABLE above skips existing tables).
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS idx_vehicles_owner ON vehicles(owner_id);

-- 3b. GATES -------------------------------------------------------------------
-- The three campus entrances. Real campus data, not sample data: the rows are inserted below.
CREATE TABLE IF NOT EXISTS gates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(2)   NOT NULL UNIQUE CHECK (code IN ('1', '2', '3')),
  name        VARCHAR(60)  NOT NULL CHECK (btrim(name) <> ''),
  street      VARCHAR(100),
  latitude    NUMERIC(9,6) NOT NULL CHECK (latitude  BETWEEN -90  AND 90),
  longitude   NUMERIC(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- constants.js: CAMPUS_GATES (change both together). ON CONFLICT makes re-running harmless.
INSERT INTO gates (code, name, street, latitude, longitude) VALUES
  ('1', 'Gate 1 (Main Gate)', 'Pedro Santos Street / Ateneo Avenue', 13.630218, 123.185542),
  ('2', 'Gate 2',             'Santa Cruz Street',                   13.629732, 123.183422),
  ('3', 'Gate 3',             'Queborac Street',                     13.632596, 123.184557)
ON CONFLICT (code) DO NOTHING;

-- 4. PARKING AREAS ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS parking_areas (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(80)  NOT NULL CHECK (btrim(name) <> ''),
  latitude    NUMERIC(9,6) NOT NULL CHECK (latitude  BETWEEN -90  AND 90),
  longitude   NUMERIC(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  capacity    INTEGER      NOT NULL CHECK (capacity > 0),
  is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
-- Optional text about the area (for example "Next to the library, 2 levels").
-- Added with ADD COLUMN IF NOT EXISTS so databases created earlier upgrade without losing rows.
-- The CHECK is part of the same statement, so it is added only together with the column.
-- constants.js: PARKING_AREA_DESCRIPTION_MAX_LENGTH = 500 (VARCHAR(500) below).
ALTER TABLE parking_areas
  ADD COLUMN IF NOT EXISTS description VARCHAR(500)
  CHECK (description IS NULL OR btrim(description) <> '');
-- Case-insensitive unique name ("Gate A" and "gate a" are the same area).
CREATE UNIQUE INDEX IF NOT EXISTS uq_parking_areas_name ON parking_areas(lower(name));

-- 5. CAMPUS STICKERS  (vehicles 1 --- * stickers, approved by admin_accounts) -
-- constants.js: status values = STICKER_STATUSES (the CHECK on status below);
-- sticker_number VARCHAR(20) = STICKER_NUMBER_MAX_LENGTH.
CREATE TABLE IF NOT EXISTS campus_stickers (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id        UUID NOT NULL,
  applicant_id      UUID NOT NULL,
  status            VARCHAR(10) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  sticker_number    VARCHAR(20) UNIQUE,
  expires_at        TIMESTAMPTZ,
  reviewed_by       UUID REFERENCES admin_accounts(user_id) ON DELETE RESTRICT,
  reviewed_at       TIMESTAMPTZ,
  rejection_reason  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The applicant must be the vehicle's actual owner.
  CONSTRAINT stickers_vehicle_owner_fk
    FOREIGN KEY (vehicle_id, applicant_id) REFERENCES vehicles(id, owner_id) ON DELETE RESTRICT,
  -- Pending = nobody reviewed it yet; approved/rejected = an admin did.
  CONSTRAINT stickers_review_matches_status CHECK (
    (status = 'pending'  AND reviewed_by IS NULL     AND reviewed_at IS NULL) OR
    (status <> 'pending' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  ),
  CONSTRAINT stickers_approved_complete CHECK (
    status <> 'approved' OR (sticker_number IS NOT NULL AND expires_at IS NOT NULL)
  ),
  CONSTRAINT stickers_rejected_has_reason CHECK (
    status <> 'rejected' OR btrim(coalesce(rejection_reason, '')) <> ''
  ),
  CONSTRAINT stickers_number_not_blank CHECK (sticker_number IS NULL OR btrim(sticker_number) <> ''),
  CONSTRAINT stickers_expiry_after_creation CHECK (expires_at IS NULL OR expires_at > created_at),
  -- Lets parking_records prove "this sticker belongs to this vehicle".
  CONSTRAINT stickers_id_vehicle_key UNIQUE (id, vehicle_id)
);
-- Sticker restriction (added 2026-12-08; DB developer: please review): the ISO days of the week
-- (1 = Monday ... 7 = Sunday, campus time) the sticker may enter. Chosen by the admin when approving.
-- NULL = every day. constants.js: WEEK_DAYS.
ALTER TABLE campus_stickers
  ADD COLUMN IF NOT EXISTS allowed_days SMALLINT[]
  CHECK (allowed_days IS NULL OR (cardinality(allowed_days) BETWEEN 1 AND 7
                                  AND allowed_days <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[]));
CREATE UNIQUE INDEX IF NOT EXISTS uq_stickers_one_open_per_vehicle
  ON campus_stickers(vehicle_id) WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_stickers_applicant ON campus_stickers(applicant_id);
CREATE INDEX IF NOT EXISTS idx_stickers_status    ON campus_stickers(status);
CREATE INDEX IF NOT EXISTS idx_stickers_reviewer  ON campus_stickers(reviewed_by);

-- 5b. STICKER LIFECYCLE: expiry, history, automatic numbering ---------------
-- Status flow:  pending -> approved -> expired      pending -> rejected
-- 'expired' is a real status (set by expire_stickers() or automatically, see below), so the
-- partial index above, which only covers pending/approved, stops blocking the vehicle.

-- Databases created before 'expired' existed still have the old 3-value CHECK; widen it once.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conname = 'campus_stickers_status_check'
                AND pg_get_constraintdef(oid) NOT LIKE '%expired%') THEN
    ALTER TABLE campus_stickers DROP CONSTRAINT campus_stickers_status_check;
    ALTER TABLE campus_stickers ADD CONSTRAINT campus_stickers_status_check
      CHECK (status IN ('pending', 'approved', 'rejected', 'expired'));
  END IF;
END $$;

-- Audit trail of every status change. Insert-only: rows are never changed or deleted.
-- changed_by is NULL when nobody in particular did it (applicant submitting, automatic expiry).
CREATE TABLE IF NOT EXISTS sticker_application_history (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  UUID        NOT NULL REFERENCES campus_stickers(id) ON DELETE RESTRICT,
  from_status     VARCHAR(10) CHECK (from_status IN ('pending', 'approved', 'rejected', 'expired')),
  to_status       VARCHAR(10) NOT NULL CHECK (to_status IN ('pending', 'approved', 'rejected', 'expired')),
  changed_by      UUID REFERENCES admin_accounts(user_id) ON DELETE RESTRICT,
  reason          TEXT,
  changed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sticker_history_application
  ON sticker_application_history(application_id, changed_at);

CREATE OR REPLACE FUNCTION forbid_history_changes() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'sticker_application_history is insert-only';
END;
$$ LANGUAGE plpgsql;

-- One counter row per year. Taking the row lock inside next_sticker_number() makes
-- concurrent approvals queue up, so two of them can never receive the same number.
CREATE TABLE IF NOT EXISTS sticker_number_counters (
  year         INTEGER PRIMARY KEY CHECK (year BETWEEN 2000 AND 9999),
  last_number  INTEGER NOT NULL CHECK (last_number >= 0)
);

-- Returns the next number like '2026-0001' (year restarts the count). The year is the
-- campus year (Asia/Manila). Numbers already used by hand-typed stickers are skipped.
CREATE OR REPLACE FUNCTION next_sticker_number(p_year INTEGER DEFAULT NULL) RETURNS TEXT AS $$
DECLARE
  y INTEGER := COALESCE(p_year, extract(year FROM (now() AT TIME ZONE 'Asia/Manila'))::INTEGER);
  n INTEGER;
  candidate TEXT;
BEGIN
  LOOP
    INSERT INTO sticker_number_counters (year, last_number) VALUES (y, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = sticker_number_counters.last_number + 1
    RETURNING last_number INTO n;
    -- lpad would cut a 5-digit number short, so only pad below 10000.
    candidate := y::TEXT || '-' || CASE WHEN n < 10000 THEN lpad(n::TEXT, 4, '0') ELSE n::TEXT END;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM campus_stickers WHERE sticker_number = candidate);
  END LOOP;
  RETURN candidate;
END;
$$ LANGUAGE plpgsql;

-- Turns every APPROVED sticker whose expires_at has passed into 'expired'. Safe to run any
-- time, as often as you like; returns how many it changed. Run it from a scheduled job
-- (for example at server start and hourly): SELECT expire_stickers();
CREATE OR REPLACE FUNCTION expire_stickers() RETURNS INTEGER AS $$
DECLARE
  changed INTEGER;
BEGIN
  UPDATE campus_stickers SET status = 'expired'
   WHERE status = 'approved' AND expires_at <= now();
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$ LANGUAGE plpgsql;

-- Before a NEW application is saved, expire this vehicle's lapsed sticker. This is what lets
-- the owner reapply right away even if the scheduled job hasn't run yet.
CREATE OR REPLACE FUNCTION expire_vehicle_stickers_before_insert() RETURNS trigger AS $$
BEGIN
  UPDATE campus_stickers SET status = 'expired'
   WHERE vehicle_id = NEW.vehicle_id AND status = 'approved' AND expires_at <= now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Approving without a number (sticker_number NULL) assigns the next one automatically.
CREATE OR REPLACE FUNCTION assign_sticker_number() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'approved' AND NEW.sticker_number IS NULL THEN
    NEW.sticker_number := next_sticker_number();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Writes the history row for every new application and every status change.
CREATE OR REPLACE FUNCTION log_sticker_status_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO sticker_application_history (application_id, from_status, to_status)
    VALUES (NEW.id, NULL, NEW.status);
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO sticker_application_history (application_id, from_status, to_status, changed_by, reason)
    VALUES (
      NEW.id, OLD.status, NEW.status,
      CASE WHEN NEW.status IN ('approved', 'rejected') THEN NEW.reviewed_by END,
      CASE WHEN NEW.status = 'rejected' THEN NEW.rejection_reason END
    );
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stickers_expire_before_insert ON campus_stickers;
CREATE TRIGGER trg_stickers_expire_before_insert BEFORE INSERT ON campus_stickers
  FOR EACH ROW EXECUTE FUNCTION expire_vehicle_stickers_before_insert();
DROP TRIGGER IF EXISTS trg_stickers_assign_number ON campus_stickers;
CREATE TRIGGER trg_stickers_assign_number BEFORE UPDATE ON campus_stickers
  FOR EACH ROW EXECUTE FUNCTION assign_sticker_number();
DROP TRIGGER IF EXISTS trg_stickers_log_insert ON campus_stickers;
CREATE TRIGGER trg_stickers_log_insert AFTER INSERT ON campus_stickers
  FOR EACH ROW EXECUTE FUNCTION log_sticker_status_change();
DROP TRIGGER IF EXISTS trg_stickers_log_update ON campus_stickers;
CREATE TRIGGER trg_stickers_log_update AFTER UPDATE OF status ON campus_stickers
  FOR EACH ROW EXECUTE FUNCTION log_sticker_status_change();
DROP TRIGGER IF EXISTS trg_sticker_history_insert_only ON sticker_application_history;
CREATE TRIGGER trg_sticker_history_insert_only BEFORE UPDATE OR DELETE ON sticker_application_history
  FOR EACH ROW EXECUTE FUNCTION forbid_history_changes();

-- 6. PARKING RECORDS  (-> users, vehicles, parking_areas, stickers) ----------
-- exited_at IS NULL means the vehicle is still parked.
CREATE TABLE IF NOT EXISTS parking_records (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL,
  vehicle_id       UUID NOT NULL,
  parking_area_id  UUID NOT NULL REFERENCES parking_areas(id) ON DELETE RESTRICT,
  sticker_id       UUID,
  entered_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  exited_at        TIMESTAMPTZ,
  -- The user on the record must own the vehicle on the record.
  CONSTRAINT records_vehicle_owner_fk
    FOREIGN KEY (vehicle_id, user_id) REFERENCES vehicles(id, owner_id) ON DELETE RESTRICT,
  -- A sticker (if any) must belong to that same vehicle. NULL sticker_id skips the check.
  CONSTRAINT records_sticker_vehicle_fk
    FOREIGN KEY (sticker_id, vehicle_id) REFERENCES campus_stickers(id, vehicle_id) ON DELETE RESTRICT,
  CONSTRAINT records_exit_after_entry CHECK (exited_at IS NULL OR exited_at >= entered_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_records_one_open_per_vehicle
  ON parking_records(vehicle_id) WHERE exited_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_records_area_open
  ON parking_records(parking_area_id) WHERE exited_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_records_user    ON parking_records(user_id);
CREATE INDEX IF NOT EXISTS idx_records_vehicle ON parking_records(vehicle_id);

-- Which gate the car came in and went out through. Nullable: old rows, and API calls that don't send
-- a gate, stay valid.
ALTER TABLE parking_records
  ADD COLUMN IF NOT EXISTS entry_gate_id UUID REFERENCES gates(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS exit_gate_id  UUID REFERENCES gates(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_records_entry_gate ON parking_records(entry_gate_id); -- "cars per gate" reports
-- An exit gate only makes sense once the car has left.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'records_exit_gate_needs_exit' AND conrelid = 'parking_records'::regclass) THEN
    ALTER TABLE parking_records ADD CONSTRAINT records_exit_gate_needs_exit
      CHECK (exit_gate_id IS NULL OR exited_at IS NOT NULL);
  END IF;
END $$;

-- Who recorded the entry and the exit (the gate guard, or an admin). Lets the admin's Guards page
-- show each guard's activity. Nullable: old rows stay valid. SET NULL keeps the parking history if
-- an account is ever removed. [DB REVIEW 2026-12-13: added for the admin Guards page]
ALTER TABLE parking_records
  ADD COLUMN IF NOT EXISTS entry_recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS exit_recorded_by  UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_records_entry_recorder ON parking_records(entry_recorded_by, entered_at);
CREATE INDEX IF NOT EXISTS idx_records_exit_recorder  ON parking_records(exit_recorded_by, exited_at);

-- 7. NOTIFICATION HISTORY -----------------------------------------------------
-- Every email and SMS the system sends (services/notifications.service.js): pending -> sent or
-- failed. Kept in the database so the admin's history, statistics and the duplicate check survive
-- a server restart. recipient is the email address or +639 number. error is masked (no full
-- addresses or numbers). constants.js: NOTIFICATION_STATUSES, NOTIFICATION_CHANNELS.
-- Earlier versions of the API created this table by itself at runtime with the same columns;
-- CREATE TABLE IF NOT EXISTS keeps such a table as it is.
CREATE TABLE IF NOT EXISTS notification_history (
  id                 UUID PRIMARY KEY,
  recipient          VARCHAR(255) NOT NULL,
  channel            VARCHAR(10)  NOT NULL CHECK (channel IN ('email', 'sms')),
  status             VARCHAR(10)  NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
  subject            VARCHAR(255),
  message            TEXT,
  deduplication_key  VARCHAR(255),
  attempts           INTEGER      NOT NULL DEFAULT 1 CHECK (attempts >= 0),
  error              TEXT,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  sent_at            TIMESTAMPTZ,
  failed_at          TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notif_hist_status  ON notification_history(status);
CREATE INDEX IF NOT EXISTS idx_notif_hist_dedup   ON notification_history(deduplication_key, created_at);
CREATE INDEX IF NOT EXISTS idx_notif_hist_created ON notification_history(created_at DESC);

-- 8. APPLICATION DOCUMENTS (added 2026-12-08; DB developer: please review) -------
-- The files an applicant uploads for a sticker application (licence, OR, school ID, COR).
-- The file itself is in storage (a private Supabase bucket, or a local folder while developing);
-- storage_key is its random name there. One file per type per application: uploading again
-- replaces it. constants.js: DOCUMENT_TYPE, DOCUMENT_MIME_TYPES, DOCUMENT_MAX_BYTES (4 MB).
CREATE TABLE IF NOT EXISTS application_documents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  UUID         NOT NULL REFERENCES campus_stickers(id) ON DELETE RESTRICT,
  type            VARCHAR(30)  NOT NULL CHECK (type IN ('drivers_license', 'official_receipt', 'school_id', 'certificate_of_registration')),
  storage_key     VARCHAR(200) NOT NULL UNIQUE CHECK (storage_key ~ '^[0-9a-f/-]+$'),
  mime_type       VARCHAR(30)  NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes      INTEGER      NOT NULL CHECK (size_bytes BETWEEN 1 AND 4194304),
  uploaded_by     UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT documents_one_per_type UNIQUE (application_id, type)
);

-- 9. SIGNED-OUT LOGIN TOKENS (added 2026-12-08; DB developer: please review) -------
-- A login token stays valid until it expires, even after logout. Its ID (jti) is kept here until
-- then, so a copied token stops working at once on EVERY server copy (Vercel runs several).
-- Rows past expires_at are useless and are deleted by the daily job.
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti         UUID        PRIMARY KEY,
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expiry ON revoked_tokens(expires_at);

-- 10. RATE-LIMIT COUNTERS (added 2026-12-08; DB developer: please review) ---------
-- Request counts per account/IP for the rate limits (middleware/rateLimits.js), shared by every
-- server copy. key is a SHA-256 hash, so no IP address or email is stored. UNLOGGED: faster, and
-- losing the counters in a database crash only resets the limits. Old rows are deleted daily.
CREATE UNLOGGED TABLE IF NOT EXISTS rate_limit_hits (
  key       CHAR(64)    PRIMARY KEY,
  hits      INTEGER     NOT NULL CHECK (hits >= 0),
  reset_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_reset ON rate_limit_hits(reset_at);

-- updated_at triggers -------------------------------------------------------
DROP TRIGGER IF EXISTS trg_users_updated ON users;
CREATE TRIGGER trg_users_updated BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_vehicles_updated ON vehicles;
CREATE TRIGGER trg_vehicles_updated BEFORE UPDATE ON vehicles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_parking_areas_updated ON parking_areas;
CREATE TRIGGER trg_parking_areas_updated BEFORE UPDATE ON parking_areas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_gates_updated ON gates;
CREATE TRIGGER trg_gates_updated BEFORE UPDATE ON gates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_stickers_updated ON campus_stickers;
CREATE TRIGGER trg_stickers_updated BEFORE UPDATE ON campus_stickers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 11. SUPABASE LOCKDOWN (keep this section LAST) -----------------------------------
-- Why: Supabase automatically publishes every table in the "public" schema through its own REST
-- "Data API". With row level security (RLS) off, anyone holding the project's PUBLIC "anon" key
-- could read or change our tables, password hashes included. Our API connects as the table OWNER,
-- and owners skip RLS (we do NOT use FORCE ROW LEVEL SECURITY), so turning RLS on with no policies
-- blocks the Data API and changes nothing for our API. The privileges of the Supabase roles are
-- also removed, now and for tables created later. On a normal Postgres (your PC, the tests) the
-- roles "anon" and "authenticated" don't exist, so that part is skipped. Re-runnable.
DO $$
DECLARE
  t RECORD;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
  END IF;
END
$$;
