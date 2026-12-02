-- 004_clinical: encounters, diagnoses, the medication formulary and orders, lab catalogue, orders and results.
-- Composite foreign keys (x_id, patient_id) make it impossible to attach a diagnosis, prescription,
-- lab order or result to a different patient than the encounter/order it belongs to.

CREATE TABLE encounters (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id   uuid UNIQUE REFERENCES appointments(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  provider_id      uuid NOT NULL REFERENCES users(id),
  department_id    uuid NOT NULL REFERENCES departments(id),
  status           text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('planned', 'in_progress', 'finished', 'cancelled')),
  started_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz,
  chief_complaint  text CHECK (length(chief_complaint) <= 300),
  clinical_notes   text CHECK (length(clinical_notes) <= 5000),
  vitals           jsonb NOT NULL DEFAULT '{}',
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, patient_id),
  CHECK (status <> 'finished' OR ended_at IS NOT NULL),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX encounters_patient_idx ON encounters (patient_id, started_at DESC);
CREATE INDEX encounters_provider_idx ON encounters (provider_id, started_at DESC);

CREATE TABLE diagnoses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id  uuid NOT NULL,
  patient_id    uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$'),   -- ICD-10 shaped
  description   text NOT NULL CHECK (length(description) BETWEEN 2 AND 200),
  kind          text NOT NULL DEFAULT 'confirmed' CHECK (kind IN ('provisional', 'confirmed', 'ruled_out')),
  recorded_by   uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (encounter_id, patient_id) REFERENCES encounters(id, patient_id)
);
CREATE INDEX diagnoses_patient_idx ON diagnoses (patient_id, created_at DESC);

-- Synthetic formulary: what may be prescribed, in which unit and routes, and the dose limits.
CREATE TABLE medications (
  code             text PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]{3,20}$'),
  name             text NOT NULL UNIQUE,
  form             text NOT NULL,
  unit             text NOT NULL CHECK (unit IN ('mg', 'mcg', 'g', 'ml', 'units')),
  routes           text[] NOT NULL,
  min_single_dose  numeric(10,3) NOT NULL CHECK (min_single_dose > 0),
  max_single_dose  numeric(10,3) NOT NULL,
  max_daily_dose   numeric(10,3) NOT NULL,
  allergy_class    text,                                   -- matched against patient allergies
  CHECK (max_single_dose >= min_single_dose AND max_daily_dose >= max_single_dose)
);

CREATE TABLE medication_orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id       uuid NOT NULL,
  patient_id         uuid NOT NULL,
  prescriber_id      uuid NOT NULL REFERENCES users(id),
  medication_code    text NOT NULL REFERENCES medications(code),
  dose               numeric(10,3) NOT NULL CHECK (dose > 0),
  unit               text NOT NULL,
  route              text NOT NULL,
  frequency_per_day  integer NOT NULL CHECK (frequency_per_day BETWEEN 1 AND 6),
  duration_days      integer NOT NULL CHECK (duration_days BETWEEN 1 AND 90),
  instructions       text CHECK (length(instructions) <= 300),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'completed', 'cancelled')),
  signed_at          timestamptz,
  cancel_reason      text CHECK (length(cancel_reason) <= 200),
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (encounter_id, patient_id) REFERENCES encounters(id, patient_id),
  CHECK (status = 'draft' OR status = 'cancelled' OR signed_at IS NOT NULL)
);
CREATE INDEX medication_orders_patient_idx ON medication_orders (patient_id, created_at DESC);

CREATE TABLE lab_tests (
  code             text PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{1,12}$'),
  name             text NOT NULL UNIQUE,
  loinc            text,                                    -- for FHIR Observation.code
  specimen         text NOT NULL CHECK (specimen IN ('blood', 'serum', 'plasma', 'urine', 'swab')),
  unit             text NOT NULL,
  alt_unit         text,                                    -- accepted alternative unit (converted on entry)
  alt_factor       numeric(12,6),                           -- value_in_unit = value_in_alt_unit * alt_factor
  ref_low          numeric(12,3),
  ref_high         numeric(12,3),
  critical_low     numeric(12,3),
  critical_high    numeric(12,3),
  plausible_low    numeric(12,3) NOT NULL,                  -- values outside these are rejected as errors
  plausible_high   numeric(12,3) NOT NULL,
  turnaround_hours integer NOT NULL CHECK (turnaround_hours > 0),
  CHECK ((alt_unit IS NULL) = (alt_factor IS NULL))
);

CREATE SEQUENCE accession_seq START 500001;

CREATE TABLE lab_orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id      uuid NOT NULL,
  patient_id        uuid NOT NULL,
  ordered_by        uuid NOT NULL REFERENCES users(id),
  test_code         text NOT NULL REFERENCES lab_tests(code),
  priority          text NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine', 'urgent', 'stat')),
  -- The specimen label. A result is only accepted when it quotes this number AND the patient's MRN.
  accession_number  text NOT NULL UNIQUE DEFAULT ('ACC' || nextval('accession_seq')::text),
  status            text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'collected', 'in_progress', 'resulted', 'verified', 'cancelled')),
  clinical_note     text CHECK (length(clinical_note) <= 300),
  collected_at      timestamptz,
  collected_by      uuid REFERENCES users(id),
  resulted_at       timestamptz,
  verified_at       timestamptz,
  verified_by       uuid REFERENCES users(id),
  cancel_reason     text CHECK (length(cancel_reason) <= 200),
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, patient_id),
  FOREIGN KEY (encounter_id, patient_id) REFERENCES encounters(id, patient_id),
  CHECK (status NOT IN ('collected', 'in_progress', 'resulted', 'verified') OR collected_at IS NOT NULL),
  CHECK (status NOT IN ('resulted', 'verified') OR resulted_at IS NOT NULL),
  CHECK (status <> 'verified' OR verified_at IS NOT NULL)
);
CREATE INDEX lab_orders_status_idx ON lab_orders (status, created_at);
CREATE INDEX lab_orders_patient_idx ON lab_orders (patient_id, created_at DESC);

CREATE TABLE lab_results (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_order_id  uuid NOT NULL,
  patient_id    uuid NOT NULL,
  value         numeric(12,3) NOT NULL,
  unit          text NOT NULL,
  entered_value numeric(12,3) NOT NULL,                     -- as typed, before unit conversion
  entered_unit  text NOT NULL,
  ref_low       numeric(12,3),
  ref_high      numeric(12,3),
  flag          text NOT NULL CHECK (flag IN ('normal', 'low', 'high', 'critical_low', 'critical_high')),
  is_current    boolean NOT NULL DEFAULT true,
  supersedes    uuid REFERENCES lab_results(id),
  amend_reason  text CHECK (length(amend_reason) <= 300),
  entered_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (lab_order_id, patient_id) REFERENCES lab_orders(id, patient_id),
  CHECK (supersedes IS NULL OR amend_reason IS NOT NULL)
);
CREATE UNIQUE INDEX lab_results_one_current ON lab_results (lab_order_id) WHERE is_current;
CREATE INDEX lab_results_patient_idx ON lab_results (patient_id, created_at DESC);

-- Results are never edited: a correction is a new row that supersedes the old one. Only the
-- is_current flag of the old row may change (true -> false).
CREATE FUNCTION lab_results_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lab_results rows cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'is_current') <> (to_jsonb(OLD) - 'is_current') OR (NEW.is_current AND NOT OLD.is_current) THEN
    RAISE EXCEPTION 'lab_results are immutable; record an amendment instead' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lab_results_immutable BEFORE UPDATE OR DELETE ON lab_results
  FOR EACH ROW EXECUTE FUNCTION lab_results_guard();
