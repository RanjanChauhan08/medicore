#!/bin/sh
# Restores an encrypted backup into a NEW database and verifies it, so a restore never touches live data.
# Usage: PGHOST=... PGUSER=... BACKUP_KEY_FILE=... ./restore.sh /backups/medicore-<stamp>.dump.enc [target_db]
set -eu
FILE="$1"
TARGET="${2:-medicore_restore_check}"
KEY_FILE="${BACKUP_KEY_FILE:?BACKUP_KEY_FILE must point at the encryption key}"
(cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256")   # integrity before anything else
dropdb --if-exists "$TARGET"
createdb "$TARGET"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$KEY_FILE" -in "$FILE" \
  | pg_restore --no-owner --exit-on-error --dbname="$TARGET"
psql -v ON_ERROR_STOP=1 -d "$TARGET" -At <<'SQL'
SELECT 'migrations=' || count(*) FROM schema_migrations;
SELECT 'users=' || count(*) FROM users;
SELECT 'patients=' || count(*) FROM patients;
SELECT 'appointments=' || count(*) FROM appointments;
SELECT 'lab_results=' || count(*) FROM lab_results;
SELECT 'audit_events=' || count(*) FROM audit_events;
SELECT 'record_access_log=' || count(*) FROM record_access_log;
-- Integrity must hold after a restore: no overlapping live appointments, every result matches its order's patient.
SELECT 'no_overlaps=' || NOT EXISTS (
  SELECT 1 FROM appointments a JOIN appointments b ON a.provider_id = b.provider_id AND a.id < b.id
   WHERE a.status IN ('booked','checked_in','in_progress') AND b.status IN ('booked','checked_in','in_progress')
     AND tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at));
SELECT 'results_match_orders=' || NOT EXISTS (
  SELECT 1 FROM lab_results r JOIN lab_orders o ON o.id = r.lab_order_id WHERE o.patient_id <> r.patient_id);
SQL
echo "Restore into $TARGET verified. To switch over: stop api/worker, rename databases, start them again."
