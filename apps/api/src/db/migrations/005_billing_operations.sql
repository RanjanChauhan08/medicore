-- 005_billing_operations: invoices and simulated payments, notifications, outbox, failed jobs and FHIR exchange.

CREATE TABLE service_catalog (
  code         text PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]{3,20}$'),
  description  text NOT NULL,
  price_minor  bigint NOT NULL CHECK (price_minor > 0),
  currency     char(3) NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE SEQUENCE invoice_number_seq START 1001;

CREATE TABLE invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number  text NOT NULL UNIQUE DEFAULT ('INV-' || lpad(nextval('invoice_number_seq')::text, 6, '0')),
  patient_id      uuid NOT NULL REFERENCES patients(id),
  encounter_id    uuid,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'paid', 'void')),
  currency        char(3) NOT NULL DEFAULT 'INR',
  total_minor     bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  paid_minor      bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  issued_at       timestamptz,
  due_date        date,
  void_reason     text CHECK (length(void_reason) <= 200),
  created_by      uuid REFERENCES users(id),
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (encounter_id, patient_id) REFERENCES encounters(id, patient_id),
  CHECK (paid_minor <= total_minor),
  CHECK (status <> 'paid' OR paid_minor = total_minor),
  CHECK (status = 'draft' OR status = 'void' OR issued_at IS NOT NULL)
);
CREATE UNIQUE INDEX invoices_one_live_per_encounter ON invoices (encounter_id) WHERE status <> 'void' AND encounter_id IS NOT NULL;
CREATE INDEX invoices_patient_idx ON invoices (patient_id, created_at DESC);
CREATE INDEX invoices_status_idx ON invoices (status, created_at DESC);

CREATE TABLE invoice_lines (
  id                bigserial PRIMARY KEY,
  invoice_id        uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  service_code      text NOT NULL REFERENCES service_catalog(code),
  description       text NOT NULL,
  quantity          integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  unit_price_minor  bigint NOT NULL CHECK (unit_price_minor > 0),
  amount_minor      bigint NOT NULL,
  CHECK (amount_minor = quantity * unit_price_minor)
);

CREATE TABLE invoice_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid NOT NULL REFERENCES invoices(id),
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  method        text NOT NULL CHECK (method IN ('cash_simulated', 'card_simulated', 'insurance_simulated')),
  reference     text CHECK (length(reference) <= 60),
  received_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invoice_payments_invoice_idx ON invoice_payments (invoice_id);

-- Email/SMS through sandbox channels. dedupe_key stops a retried job from notifying twice.
-- A notification goes either to a user account or to a patient's contact details.
CREATE TABLE notifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid REFERENCES users(id),
  patient_id          uuid REFERENCES patients(id),
  channel             text NOT NULL CHECK (channel IN ('email', 'sms')),
  template            text NOT NULL,
  subject             text NOT NULL,
  body                text NOT NULL,
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'suppressed')),
  attempts            integer NOT NULL DEFAULT 0,
  provider_message_id text,
  last_error          text,
  dedupe_key          text NOT NULL UNIQUE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  CHECK (user_id IS NOT NULL OR patient_id IS NOT NULL)
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_patient_idx ON notifications (patient_id, created_at DESC);
CREATE INDEX notifications_queued_idx ON notifications (created_at) WHERE status = 'queued';

-- Transactional outbox: written in the same transaction as the change, dispatched afterwards.
CREATE TABLE outbox_events (
  id            bigserial PRIMARY KEY,
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX outbox_events_pending_idx ON outbox_events (id) WHERE dispatched_at IS NULL;

CREATE TABLE failed_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue       text NOT NULL,
  job_id      text NOT NULL,
  job_name    text NOT NULL,
  data        jsonb NOT NULL,
  error       text NOT NULL,
  attempts    integer NOT NULL,
  failed_at   timestamptz NOT NULL DEFAULT now(),
  retried_at  timestamptz,
  UNIQUE (queue, job_id)
);

-- FHIR exchange: which local record maps to which server resource, and a log of every exchange.
CREATE TABLE fhir_links (
  resource_type  text NOT NULL CHECK (resource_type IN ('Patient', 'Appointment', 'Encounter', 'Observation')),
  local_id       uuid NOT NULL,
  remote_id      text NOT NULL,
  remote_version text,
  content_hash   text NOT NULL,
  synced_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resource_type, local_id)
);

CREATE TABLE fhir_exchanges (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direction      text NOT NULL CHECK (direction IN ('export', 'import')),
  patient_id     uuid REFERENCES patients(id),
  remote_ref     text,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'blocked')),
  summary        jsonb NOT NULL DEFAULT '{}',
  error          text,
  requested_by   uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);
CREATE INDEX fhir_exchanges_created_idx ON fhir_exchanges (created_at DESC, id DESC);
