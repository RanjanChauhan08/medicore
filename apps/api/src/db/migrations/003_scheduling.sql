-- 003_scheduling: provider working hours, blocked time, appointments (no overlaps, enforced by the
-- database), appointment state history and the waiting list.

-- Weekly working hours in the provider's own time zone (wall-clock times, so DST is handled when
-- slots are generated, not by storing UTC offsets that change twice a year).
CREATE TABLE provider_schedules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id uuid NOT NULL REFERENCES departments(id),
  weekday       smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- ISO: 1 = Monday
  start_time    time NOT NULL,
  end_time      time NOT NULL,
  slot_minutes  integer NOT NULL CHECK (slot_minutes IN (10, 15, 20, 30, 45, 60)),
  timezone      text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_time > start_time),
  -- two blocks for the same provider and weekday may not overlap
  CONSTRAINT provider_schedules_no_overlap EXCLUDE USING gist (
    provider_id WITH =, weekday WITH =,
    tsrange(DATE '2000-01-01' + start_time, DATE '2000-01-01' + end_time, '[)') WITH &&)
);

-- Leave, training or other blocked time.
CREATE TABLE schedule_blocks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  reason      text NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX schedule_blocks_provider_idx ON schedule_blocks (provider_id, starts_at);

CREATE TABLE appointments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id     uuid NOT NULL REFERENCES patients(id),
  provider_id    uuid NOT NULL REFERENCES users(id),
  department_id  uuid NOT NULL REFERENCES departments(id),
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL,
  timezone       text NOT NULL,                          -- the provider's zone, for display
  type           text NOT NULL DEFAULT 'consultation' CHECK (type IN ('consultation', 'follow_up', 'procedure', 'telehealth')),
  reason         text CHECK (length(reason) <= 200),
  status         text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show')),
  booked_by      uuid REFERENCES users(id),
  checked_in_at  timestamptz,
  cancelled_at   timestamptz,
  cancelled_by   uuid REFERENCES users(id),
  cancel_reason  text CHECK (length(cancel_reason) <= 200),
  rescheduled_from uuid REFERENCES appointments(id),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '4 hours'),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
  -- The capstone rule, enforced by PostgreSQL itself: a doctor cannot have two live appointments that
  -- overlap, however many requests arrive at once. Cancelled and no-show appointments free the slot.
  CONSTRAINT appointments_no_provider_overlap EXCLUDE USING gist (
    provider_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('booked', 'checked_in', 'in_progress')),
  -- ...and a patient cannot be in two places at once either.
  CONSTRAINT appointments_no_patient_overlap EXCLUDE USING gist (
    patient_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('booked', 'checked_in', 'in_progress'))
);
CREATE INDEX appointments_provider_idx ON appointments (provider_id, starts_at);
CREATE INDEX appointments_patient_idx ON appointments (patient_id, starts_at DESC);
CREATE INDEX appointments_department_day_idx ON appointments (department_id, starts_at);
CREATE INDEX appointments_status_idx ON appointments (status, starts_at);

-- Every status change, append-only (used for wait-time and no-show analytics and for incident review).
CREATE TABLE appointment_events (
  id              bigserial PRIMARY KEY,
  appointment_id  uuid NOT NULL REFERENCES appointments(id),
  from_status     text,
  to_status       text NOT NULL,
  actor_id        uuid REFERENCES users(id),
  reason          text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX appointment_events_appt_idx ON appointment_events (appointment_id, id);
CREATE TRIGGER appointment_events_append_only BEFORE UPDATE OR DELETE ON appointment_events
  FOR EACH ROW EXECUTE FUNCTION reject_change();

CREATE TABLE waitlist_entries (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id         uuid NOT NULL REFERENCES patients(id),
  provider_id        uuid REFERENCES users(id),
  department_id      uuid NOT NULL REFERENCES departments(id),
  earliest_date      date NOT NULL,
  latest_date        date NOT NULL,
  status             text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'booked', 'expired', 'cancelled')),
  offered_provider_id uuid REFERENCES users(id),
  offered_starts_at  timestamptz,
  offered_ends_at    timestamptz,
  offer_expires_at   timestamptz,
  booked_appointment_id uuid REFERENCES appointments(id),
  note               text CHECK (length(note) <= 200),
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (latest_date >= earliest_date),
  CHECK (status <> 'offered' OR (offered_starts_at IS NOT NULL AND offer_expires_at IS NOT NULL))
);
CREATE INDEX waitlist_waiting_idx ON waitlist_entries (department_id, created_at) WHERE status = 'waiting';
CREATE UNIQUE INDEX waitlist_one_open_per_patient ON waitlist_entries (patient_id, department_id) WHERE status IN ('waiting', 'offered');
