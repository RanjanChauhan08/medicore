-- 002_patients: departments, staff profiles, patients, allergies, care teams, consents and the record-access log.

CREATE TABLE departments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{2,10}$'),
  name        text NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 80),
  timezone    text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Staff details. Doctors and nurses belong to a department and work in its time zone unless set otherwise.
CREATE TABLE staff_profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  department_id  uuid REFERENCES departments(id),
  title          text CHECK (length(title) <= 60),
  specialty      text CHECK (length(specialty) <= 80),
  license_number text UNIQUE CHECK (license_number ~ '^SYN-[A-Z0-9-]{4,20}$'),  -- synthetic registration numbers only
  timezone       text NOT NULL DEFAULT 'Asia/Kolkata'
);
CREATE INDEX staff_profiles_department_idx ON staff_profiles (department_id);

CREATE SEQUENCE mrn_seq START 100001;

CREATE TABLE patients (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mrn              text NOT NULL UNIQUE DEFAULT ('MRN' || nextval('mrn_seq')::text),
  user_id          uuid UNIQUE REFERENCES users(id),              -- portal account, optional
  given_name       text NOT NULL CHECK (length(given_name) BETWEEN 1 AND 60),
  family_name      text NOT NULL CHECK (length(family_name) BETWEEN 1 AND 60),
  date_of_birth    date NOT NULL CHECK (date_of_birth > DATE '1900-01-01'),
  sex              text NOT NULL CHECK (sex IN ('female', 'male', 'other', 'unknown')),
  phone            text CHECK (phone ~ '^\+[0-9]{8,15}$'),
  email            citext CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  address_line     text CHECK (length(address_line) <= 200),
  city             text CHECK (length(city) <= 80),
  postal_code      text CHECK (postal_code ~ '^[A-Za-z0-9 -]{3,10}$'),
  preferred_language text NOT NULL DEFAULT 'en' CHECK (preferred_language ~ '^[a-z]{2}$'),
  timezone         text NOT NULL DEFAULT 'Asia/Kolkata',
  -- This system must only ever hold synthetic records. The flag is required and must be true.
  is_synthetic     boolean NOT NULL DEFAULT true CHECK (is_synthetic),
  fhir_source      text,                                         -- set when imported from a FHIR server
  created_by       uuid REFERENCES users(id),
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX patients_name_idx ON patients (lower(family_name), lower(given_name));
CREATE INDEX patients_dob_idx ON patients (date_of_birth);
CREATE INDEX patients_created_idx ON patients (created_at DESC, id DESC);
CREATE UNIQUE INDEX patients_fhir_source_idx ON patients (fhir_source) WHERE fhir_source IS NOT NULL;

CREATE TABLE allergies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  substance   text NOT NULL CHECK (length(substance) BETWEEN 2 AND 80),
  reaction    text CHECK (length(reaction) <= 200),
  severity    text NOT NULL CHECK (severity IN ('mild', 'moderate', 'severe')),
  recorded_by uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX allergies_unique_idx ON allergies (patient_id, lower(substance));

-- Who may see a patient's clinical record. Doctors join when an appointment is booked with them;
-- nurses are assigned; break-glass rows are time-limited emergency access and always need a reason.
CREATE TABLE care_team_members (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id    uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id),
  relationship  text NOT NULL CHECK (relationship IN ('attending', 'nurse', 'consulting', 'break_glass')),
  reason        text CHECK (length(reason) <= 300),
  starts_at     timestamptz NOT NULL DEFAULT now(),
  ends_at       timestamptz,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT break_glass_needs_reason_and_expiry CHECK (relationship <> 'break_glass' OR (reason IS NOT NULL AND length(reason) >= 10 AND ends_at IS NOT NULL)),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX care_team_user_idx ON care_team_members (user_id, patient_id);
CREATE UNIQUE INDEX care_team_open_unique ON care_team_members (patient_id, user_id, relationship) WHERE ends_at IS NULL;

-- Current consent per patient and type, plus an append-only history of every change.
CREATE TABLE consents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  type        text NOT NULL CHECK (type IN ('treatment', 'data_sharing', 'communications', 'research')),
  status      text NOT NULL CHECK (status IN ('granted', 'revoked')),
  method      text NOT NULL CHECK (method IN ('portal', 'in_person', 'paper')),
  recorded_by uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (patient_id, type)
);

CREATE TABLE consent_events (
  id          bigserial PRIMARY KEY,
  consent_id  uuid NOT NULL REFERENCES consents(id),
  patient_id  uuid NOT NULL REFERENCES patients(id),
  type        text NOT NULL,
  status      text NOT NULL,
  method      text NOT NULL,
  changed_by  uuid REFERENCES users(id),
  note        text CHECK (length(note) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_events_patient_idx ON consent_events (patient_id, created_at DESC);
CREATE TRIGGER consent_events_append_only BEFORE UPDATE OR DELETE ON consent_events
  FOR EACH ROW EXECUTE FUNCTION reject_change();

-- Every read of, or refused attempt at, a patient's record. Append-only; patients can see their own.
CREATE TABLE record_access_log (
  id          bigserial PRIMARY KEY,
  patient_id  uuid NOT NULL REFERENCES patients(id),
  actor_id    uuid REFERENCES users(id),
  actor_role  text,
  resource    text NOT NULL,
  basis       text NOT NULL CHECK (basis IN ('self', 'care_team', 'break_glass', 'administrative', 'lab', 'billing', 'none')),
  outcome     text NOT NULL CHECK (outcome IN ('allowed', 'denied')),
  request_id  text,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX record_access_patient_idx ON record_access_log (patient_id, created_at DESC, id DESC);
CREATE INDEX record_access_denied_idx ON record_access_log (created_at DESC) WHERE outcome = 'denied';
CREATE INDEX record_access_created_idx ON record_access_log (created_at DESC, id DESC);
CREATE TRIGGER record_access_append_only BEFORE UPDATE OR DELETE ON record_access_log
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER record_access_no_truncate BEFORE TRUNCATE ON record_access_log
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
