/**
 * FHIR exchange. Exports push a patient's Patient, Appointment, Encounter and Observation resources to the
 * configured FHIR server with conditional updates keyed on MediCore identifiers, so a retried export
 * updates the same resources instead of creating duplicates. Unchanged resources are skipped (content hash).
 * Consent to data sharing is checked when the export is requested AND again when the job runs.
 */
import { UnrecoverableError } from 'bullmq';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { requirePatientAccess } from '../../lib/access.js';
import { recordAudit } from '../../lib/audit.js';
import { hasConsent, requireConsent } from '../../lib/consent.js';
import type { Actor } from '../../lib/context.js';
import { sha256 } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { fhirExchanges } from '../../lib/metrics.js';
import { emit } from '../../lib/outbox.js';
import { fhirRequest, FhirError } from './client.js';
import { fromFhirPatient, ID_SYSTEM, MRN_SYSTEM, toFhirAppointment, toFhirEncounter, toFhirObservation, toFhirPatient } from './mapper.js';

async function patientData(patientId: string) {
  const [p, appts, encs, obs] = await Promise.all([
    pool.query('SELECT * FROM patients WHERE id = $1', [patientId]),
    pool.query(
      `SELECT a.*, u.full_name AS provider_name FROM appointments a JOIN users u ON u.id = a.provider_id WHERE a.patient_id = $1 ORDER BY a.starts_at`,
      [patientId],
    ),
    pool.query(
      `SELECT e.*, u.full_name AS provider_name FROM encounters e JOIN users u ON u.id = e.provider_id WHERE e.patient_id = $1 ORDER BY e.started_at`,
      [patientId],
    ),
    pool.query(
      `SELECT lo.id AS order_id, lo.encounter_id, lo.accession_number, lo.status, lo.collected_at, t.name AS test_name, t.loinc,
              lr.id AS result_id, lr.value, lr.unit AS result_unit, lr.flag, lr.ref_low, lr.ref_high, lr.created_at AS result_entered_at
         FROM lab_orders lo JOIN lab_tests t ON t.code = lo.test_code JOIN lab_results lr ON lr.lab_order_id = lo.id AND lr.is_current
        WHERE lo.patient_id = $1 AND lo.status = 'verified' ORDER BY lo.created_at`,
      [patientId],
    ),
  ]);
  return { patient: p.rows[0], appointments: appts.rows, encounters: encs.rows, observations: obs.rows };
}

/** Local read-only FHIR view of one patient's record as a Bundle (what an export would send). */
export async function everything(actor: Actor, patientId: string) {
  await requirePatientAccess(actor, patientId, 'clinical', 'fhir.everything');
  await requireConsent(pool, patientId, 'data_sharing');
  const d = await patientData(patientId);
  const ref = `Patient/${patientId}`;
  const entries = [
    toFhirPatient(d.patient),
    ...d.appointments.map((a) => toFhirAppointment(a, ref)),
    ...d.encounters.map((e) => toFhirEncounter(e, ref, e.appointment_id ? `Appointment/${e.appointment_id}` : undefined)),
    ...d.observations.map((o) => toFhirObservation(o, ref, `Encounter/${o.encounter_id}`)),
  ];
  return {
    resourceType: 'Bundle',
    type: 'searchset',
    total: entries.length,
    entry: entries.map((resource) => ({
      fullUrl: `urn:uuid:${(resource.identifier as { value: unknown }[])[resource.resourceType === 'Patient' ? 1 : 0]!.value}`,
      resource,
    })),
  };
}

/** force=true ignores the unchanged-content cache (full re-sync, e.g. after the remote server was restored). */
export async function requestExport(actor: Actor, patientId: string, force = false) {
  await requirePatientAccess(actor, patientId, 'clinical', 'fhir.export');
  return withTransaction(async (db) => {
    await requireConsent(db, patientId, 'data_sharing');
    const { rows } = await db.query(
      `INSERT INTO fhir_exchanges (direction, patient_id, requested_by, remote_ref, summary) VALUES ('export', $1, $2, $3, $4) RETURNING *`,
      [patientId, actor.actorId, env.FHIR_BASE_URL, JSON.stringify({ force })],
    );
    await recordAudit(db, actor, { action: 'fhir.export_requested', entityType: 'fhir_exchange', entityId: rows[0].id, patientId });
    await emit(db, 'fhir.export', { exchangeId: rows[0].id });
    return rows[0];
  });
}

export async function requestImport(actor: Actor, remoteId: string) {
  return withTransaction(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO fhir_exchanges (direction, remote_ref, requested_by) VALUES ('import', $1, $2) RETURNING *`,
      [`Patient/${remoteId}`, actor.actorId],
    );
    await recordAudit(db, actor, {
      action: 'fhir.import_requested',
      entityType: 'fhir_exchange',
      entityId: rows[0].id,
      after: { remoteId },
    });
    await emit(db, 'fhir.import', { exchangeId: rows[0].id });
    return rows[0];
  });
}

async function finish(id: string, status: 'succeeded' | 'failed' | 'blocked', summary: object, error?: string) {
  await pool.query(`UPDATE fhir_exchanges SET status = $2, summary = summary || $3::jsonb, error = $4, finished_at = now() WHERE id = $1`, [
    id,
    status,
    JSON.stringify(summary),
    error ?? null,
  ]);
}

/** Pushes one resource unless its content is unchanged since the last successful push. */
async function push(
  type: 'Patient' | 'Appointment' | 'Encounter' | 'Observation',
  localId: string,
  resource: Record<string, unknown>,
  stats: Record<string, number>,
  force = false,
) {
  const hash = sha256(JSON.stringify(resource));
  const link = (
    await pool.query<{ remote_id: string; content_hash: string }>(
      'SELECT remote_id, content_hash FROM fhir_links WHERE resource_type = $1 AND local_id = $2',
      [type, localId],
    )
  ).rows[0];
  if (!force && link?.content_hash === hash) {
    stats.unchanged = (stats.unchanged ?? 0) + 1;
    return link.remote_id;
  }
  // Conditional update on our own identifier: idempotent, so job retries are safe.
  const { body } = await fhirRequest<{ id: string; meta?: { versionId?: string } }>(
    'PUT',
    `/${type}?identifier=${encodeURIComponent(`${ID_SYSTEM}|${localId}`)}`,
    resource,
  );
  await pool.query(
    `INSERT INTO fhir_links (resource_type, local_id, remote_id, remote_version, content_hash) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (resource_type, local_id) DO UPDATE SET remote_id = EXCLUDED.remote_id, remote_version = EXCLUDED.remote_version, content_hash = EXCLUDED.content_hash, synced_at = now()`,
    [type, localId, body.id, body.meta?.versionId ?? null, hash],
  );
  stats.pushed = (stats.pushed ?? 0) + 1;
  return body.id;
}

export async function runExport(exchangeId: string, attempt = 1, maxAttempts = 5) {
  const ex = (await pool.query('SELECT * FROM fhir_exchanges WHERE id = $1', [exchangeId])).rows[0];
  if (!ex || ['succeeded', 'blocked'].includes(ex.status)) return { skipped: true };
  if (!(await hasConsent(pool, ex.patient_id, 'data_sharing'))) {
    await finish(exchangeId, 'blocked', {}, 'Consent to data sharing was revoked before the export ran');
    fhirExchanges.inc({ direction: 'export', outcome: 'blocked' });
    return { blocked: true };
  }
  await pool.query(`UPDATE fhir_exchanges SET status = 'running' WHERE id = $1`, [exchangeId]);
  const stats: Record<string, number> = {};
  const force = Boolean(ex.summary?.force);
  try {
    const d = await patientData(ex.patient_id);
    const pid = await push('Patient', d.patient.id, toFhirPatient(d.patient), stats, force);
    const ref = `Patient/${pid}`;
    const apptRefs = new Map<string, string>();
    for (const a of d.appointments)
      apptRefs.set(a.id, `Appointment/${await push('Appointment', a.id, toFhirAppointment(a, ref), stats, force)}`);
    const encRefs = new Map<string, string>();
    for (const e of d.encounters)
      encRefs.set(
        e.id,
        `Encounter/${await push('Encounter', e.id, toFhirEncounter(e, ref, e.appointment_id ? apptRefs.get(e.appointment_id) : undefined), stats, force)}`,
      );
    for (const o of d.observations)
      await push('Observation', o.result_id, toFhirObservation(o, ref, encRefs.get(o.encounter_id)), stats, force);
    await finish(exchangeId, 'succeeded', { ...stats, force, remotePatient: ref });
    fhirExchanges.inc({ direction: 'export', outcome: 'succeeded' });
    return stats;
  } catch (err) {
    const retryable = err instanceof FhirError ? err.retryable : true;
    logger.warn({ exchangeId, attempt, err: (err as Error).message }, 'fhir export failed');
    if (!retryable || attempt >= maxAttempts) {
      await finish(exchangeId, 'failed', stats, (err as Error).message.slice(0, 300));
      fhirExchanges.inc({ direction: 'export', outcome: 'failed' });
      if (!retryable) throw new UnrecoverableError((err as Error).message);
    } else
      await pool.query(`UPDATE fhir_exchanges SET status = 'queued', error = $2, summary = summary || $3::jsonb WHERE id = $1`, [
        exchangeId,
        (err as Error).message.slice(0, 300),
        JSON.stringify(stats),
      ]);
    throw err;
  }
}

/** Imports one Patient. Idempotent: the same remote patient always maps to the same local record. */
export async function runImport(exchangeId: string, attempt = 1, maxAttempts = 5) {
  const ex = (await pool.query('SELECT * FROM fhir_exchanges WHERE id = $1', [exchangeId])).rows[0];
  if (!ex || ex.status === 'succeeded') return { skipped: true };
  try {
    const { body } = await fhirRequest('GET', `/${ex.remote_ref}`);
    const parsed = fromFhirPatient(body);
    if (!parsed.ok) {
      await finish(exchangeId, 'failed', { problems: parsed.problems }, 'The FHIR Patient failed validation');
      fhirExchanges.inc({ direction: 'import', outcome: 'invalid' });
      return { invalid: parsed.problems };
    }
    const source = `${env.FHIR_BASE_URL}/${ex.remote_ref}`;
    const p = parsed.patient;
    const id = await withTransaction(async (db) => {
      const { rows } = await db.query<{ id: string; mrn: string; inserted: boolean }>(
        `INSERT INTO patients (given_name, family_name, date_of_birth, sex, phone, email, city, fhir_source, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (fhir_source) WHERE fhir_source IS NOT NULL DO UPDATE SET given_name = EXCLUDED.given_name, family_name = EXCLUDED.family_name,
           date_of_birth = EXCLUDED.date_of_birth, sex = EXCLUDED.sex, version = patients.version + 1, updated_at = now()
         RETURNING id, mrn, (xmax = 0) AS inserted`,
        [p.givenName, p.familyName, p.dateOfBirth, p.sex, p.phone, p.email, p.city, source, ex.requested_by],
      );
      await recordAudit(
        db,
        { actorId: ex.requested_by },
        {
          action: rows[0]!.inserted ? 'fhir.patient_imported' : 'fhir.patient_reimported',
          entityType: 'patient',
          entityId: rows[0]!.id,
          patientId: rows[0]!.id,
          after: { source },
        },
      );
      return rows[0]!;
    });
    await finish(exchangeId, 'succeeded', { patientId: id.id, mrn: id.mrn, created: id.inserted });
    await pool.query('UPDATE fhir_exchanges SET patient_id = $2 WHERE id = $1', [exchangeId, id.id]);
    fhirExchanges.inc({ direction: 'import', outcome: 'succeeded' });
    return id;
  } catch (err) {
    const retryable = err instanceof FhirError ? err.retryable : true;
    if (err instanceof FhirError && err.status === 404) {
      await finish(exchangeId, 'failed', {}, 'Patient not found on the FHIR server');
      return { notFound: true };
    }
    if (!retryable || attempt >= maxAttempts) {
      await finish(exchangeId, 'failed', {}, (err as Error).message.slice(0, 300));
      fhirExchanges.inc({ direction: 'import', outcome: 'failed' });
    }
    throw err;
  }
}

export async function listExchanges(actor: Actor) {
  const own = actor.role === 'hospital_admin' ? '' : 'WHERE x.requested_by = $1';
  const { rows } = await pool.query(
    `SELECT x.id, x.direction, x.status, x.summary, x.error, x.remote_ref, x.created_at, x.finished_at, p.mrn, u.full_name AS requested_by_name
       FROM fhir_exchanges x LEFT JOIN patients p ON p.id = x.patient_id LEFT JOIN users u ON u.id = x.requested_by ${own}
      ORDER BY x.created_at DESC LIMIT 100`,
    actor.role === 'hospital_admin' ? [] : [actor.actorId],
  );
  return rows;
}

export function assertMrn(v: string) {
  if (!/^MRN\d{6,}$/.test(v)) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid MRN.');
  return `${MRN_SYSTEM}|${v}`;
}
