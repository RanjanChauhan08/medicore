import type { Db } from '../db/pool.js';
import { AppError } from './errors.js';

export const CONSENT_TYPES = ['treatment', 'data_sharing', 'communications', 'research'] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

export async function hasConsent(db: Db, patientId: string, type: ConsentType): Promise<boolean> {
  const { rows } = await db.query<{ status: string }>('SELECT status FROM consents WHERE patient_id = $1 AND type = $2', [patientId, type]);
  return rows[0]?.status === 'granted';
}

const MESSAGES: Record<ConsentType, string> = {
  treatment: 'The patient has not consented to treatment. Record consent before starting clinical work.',
  data_sharing: 'The patient has not consented to sharing their record with other systems.',
  communications: 'The patient has opted out of messages.',
  research: 'The patient has not consented to research use.',
};

/** Consent-aware workflows call this; the check is made inside the same transaction as the action. */
export async function requireConsent(db: Db, patientId: string, type: ConsentType) {
  if (!(await hasConsent(db, patientId, type))) throw new AppError(422, 'CONSENT_REQUIRED', MESSAGES[type], { consentType: type });
}
