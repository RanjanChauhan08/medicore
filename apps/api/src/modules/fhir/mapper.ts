/**
 * Maps MediCore records to FHIR R4 resources (and FHIR Patient back to MediCore). Every resource carries
 * the HL7 "HTEST" security label: it is test data and must never be mixed with real records.
 */
export const MRN_SYSTEM = 'urn:medicore:mrn';
export const ID_SYSTEM = 'urn:medicore:id';
const HTEST = { system: 'http://terminology.hl7.org/CodeSystem/v3-ActReason', code: 'HTEST', display: 'test health data' };
const meta = () => ({ security: [HTEST], tag: [{ system: 'urn:medicore:tag', code: 'synthetic' }] });

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : undefined);

export function toFhirPatient(p: Row) {
  return {
    resourceType: 'Patient',
    meta: meta(),
    identifier: [
      { system: MRN_SYSTEM, value: p.mrn },
      { system: ID_SYSTEM, value: p.id },
    ],
    active: true,
    name: [{ use: 'official', family: p.family_name, given: [p.given_name] }],
    gender: p.sex,
    birthDate: p.date_of_birth,
    telecom: [
      ...(p.phone ? [{ system: 'phone', value: p.phone, use: 'mobile' }] : []),
      ...(p.email ? [{ system: 'email', value: p.email }] : []),
    ],
    address: p.city
      ? [{ line: p.address_line ? [p.address_line] : undefined, city: p.city, postalCode: p.postal_code ?? undefined }]
      : undefined,
    communication: [{ language: { coding: [{ system: 'urn:ietf:bcp:47', code: p.preferred_language }] }, preferred: true }],
  };
}

const APPT_STATUS: Record<string, string> = {
  booked: 'booked',
  checked_in: 'checked-in',
  in_progress: 'arrived',
  completed: 'fulfilled',
  cancelled: 'cancelled',
  no_show: 'noshow',
};

export function toFhirAppointment(a: Row, patientRef: string) {
  return {
    resourceType: 'Appointment',
    meta: meta(),
    identifier: [{ system: ID_SYSTEM, value: a.id }],
    status: APPT_STATUS[a.status as string] ?? 'proposed',
    appointmentType: { text: a.type },
    description: a.reason ?? undefined,
    start: iso(a.starts_at),
    end: iso(a.ends_at),
    participant: [
      { actor: { reference: patientRef }, status: 'accepted' },
      { actor: { display: a.provider_name }, status: 'accepted' },
    ],
  };
}

const ENC_STATUS: Record<string, string> = { planned: 'planned', in_progress: 'in-progress', finished: 'finished', cancelled: 'cancelled' };

export function toFhirEncounter(e: Row, patientRef: string, appointmentRef?: string) {
  return {
    resourceType: 'Encounter',
    meta: meta(),
    identifier: [{ system: ID_SYSTEM, value: e.id }],
    status: ENC_STATUS[e.status as string] ?? 'unknown',
    class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
    subject: { reference: patientRef },
    appointment: appointmentRef ? [{ reference: appointmentRef }] : undefined,
    participant: [{ individual: { display: e.provider_name } }],
    period: { start: iso(e.started_at), end: iso(e.ended_at) },
    reasonCode: e.chief_complaint ? [{ text: e.chief_complaint }] : undefined,
  };
}

const INTERPRETATION: Record<string, string> = { normal: 'N', low: 'L', high: 'H', critical_low: 'LL', critical_high: 'HH' };

export function toFhirObservation(r: Row, patientRef: string, encounterRef?: string) {
  return {
    resourceType: 'Observation',
    meta: meta(),
    identifier: [
      { system: ID_SYSTEM, value: r.result_id },
      { system: 'urn:medicore:accession', value: r.accession_number },
    ],
    status: r.status === 'verified' ? 'final' : 'preliminary',
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
    code: { coding: r.loinc ? [{ system: 'http://loinc.org', code: r.loinc, display: r.test_name }] : undefined, text: r.test_name },
    subject: { reference: patientRef },
    encounter: encounterRef ? { reference: encounterRef } : undefined,
    effectiveDateTime: iso(r.collected_at),
    issued: iso(r.result_entered_at),
    valueQuantity: { value: Number(r.value), unit: r.result_unit, system: 'http://unitsofmeasure.org', code: r.result_unit },
    interpretation: [
      {
        coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', code: INTERPRETATION[r.flag as string] }],
      },
    ],
    referenceRange:
      r.ref_low !== null || r.ref_high !== null
        ? [
            {
              low: r.ref_low !== null ? { value: Number(r.ref_low), unit: r.result_unit } : undefined,
              high: r.ref_high !== null ? { value: Number(r.ref_high), unit: r.result_unit } : undefined,
            },
          ]
        : undefined,
  };
}

export interface ImportedPatient {
  givenName: string;
  familyName: string;
  dateOfBirth: string;
  sex: 'female' | 'male' | 'other' | 'unknown';
  phone: string | null;
  email: string | null;
  city: string | null;
}

/** Validates an incoming FHIR Patient. Returns a list of problems instead of throwing, for useful errors. */
export function fromFhirPatient(res: unknown): { ok: true; patient: ImportedPatient } | { ok: false; problems: string[] } {
  const r = res as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const problems: string[] = [];
  if (r?.resourceType !== 'Patient') return { ok: false, problems: ['resourceType must be Patient'] };
  const name = Array.isArray(r.name) ? (r.name.find((n: Row) => n.use === 'official') ?? r.name[0]) : null;
  const family = typeof name?.family === 'string' ? name.family.trim() : '';
  const given = Array.isArray(name?.given) && typeof name.given[0] === 'string' ? name.given[0].trim() : '';
  if (!family || family.length > 60) problems.push('name.family is missing or too long');
  if (!given || given.length > 60) problems.push('name.given is missing or too long');
  if (typeof r.birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.birthDate) || r.birthDate > new Date().toISOString().slice(0, 10))
    problems.push('birthDate must be a full past date (YYYY-MM-DD)');
  const gender = ['female', 'male', 'other', 'unknown'].includes(r.gender) ? r.gender : 'unknown';
  if (problems.length) return { ok: false, problems };
  const tel = (sys: string) => (Array.isArray(r.telecom) ? r.telecom.find((t: Row) => t.system === sys)?.value : null) ?? null;
  const phone = tel('phone');
  const email = tel('email');
  return {
    ok: true,
    patient: {
      givenName: given,
      familyName: family,
      dateOfBirth: r.birthDate,
      sex: gender,
      phone: typeof phone === 'string' && /^\+[0-9]{8,15}$/.test(phone) ? phone : null,
      email: typeof email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null,
      city: Array.isArray(r.address) && typeof r.address[0]?.city === 'string' ? r.address[0].city.slice(0, 80) : null,
    },
  };
}
