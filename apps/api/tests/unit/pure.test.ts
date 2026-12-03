/** Pure logic: time zones/DST, state machines, permissions, prescription and lab rules, FHIR mapping, config. */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { can, ROLES } from '../../src/lib/permissions.js';
import { availableSlots, fitsSchedule, type ScheduleRule } from '../../src/lib/schedule.js';
import { APPOINTMENT, assertTransition, assertVersion, canTransition, INVOICE, LAB_ORDER, PRESCRIPTION } from '../../src/lib/state.js';
import { checkPrescription } from '../../src/modules/clinical/prescriptions.js';
import { interpretResult, type LabTest } from '../../src/modules/clinical/labs.js';
import { fromFhirPatient, toFhirObservation, toFhirPatient } from '../../src/modules/fhir/mapper.js';
import { toAmount } from '../../src/modules/billing/routes.js';
import { TEST_ENV } from '../env.js';

const london: ScheduleRule[] = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
  weekday,
  start_time: '01:00:00',
  end_time: '03:00:00',
  slot_minutes: 30,
  timezone: 'Europe/London',
}));
const kolkata: ScheduleRule[] = [{ weekday: 2, start_time: '09:00', end_time: '10:00', slot_minutes: 15, timezone: 'Asia/Kolkata' }];
const PAST = new Date('2000-01-01T00:00:00Z');

describe('time zones and daylight saving', () => {
  it('converts local working hours to UTC (IST is UTC+5:30, no DST)', () => {
    const slots = availableSlots('2026-12-08', kolkata, [], PAST); // a Tuesday
    expect(slots.map((s) => s.startsAt)).toEqual([
      '2026-12-08T03:30:00.000Z',
      '2026-12-08T03:45:00.000Z',
      '2026-12-08T04:00:00.000Z',
      '2026-12-08T04:15:00.000Z',
    ]);
  });

  it('skips local times that do not exist on the spring-forward day', () => {
    // 29 Mar 2026: clocks go 01:00 -> 02:00 in London, so 01:00 and 01:30 local never happen.
    const slots = availableSlots('2026-03-29', london, [], PAST);
    expect(slots.map((s) => s.localStart)).toEqual(['02:00', '02:30']);
    expect(slots[0]!.startsAt).toBe('2026-03-29T01:00:00.000Z');
  });

  it('keeps wall-clock times on the fall-back day (UTC shifts by an hour)', () => {
    const summer = availableSlots('2026-07-01', london, [], PAST);
    const winter = availableSlots('2026-12-01', london, [], PAST);
    expect(summer[0]!.startsAt).toBe('2026-07-01T00:00:00.000Z'); // 01:00 BST
    expect(winter[0]!.startsAt).toBe('2026-12-01T01:00:00.000Z'); // 01:00 GMT
    const fallBack = availableSlots('2026-10-25', london, [], PAST);
    expect(fallBack[0]!.localStart).toBe('01:00');
  });

  it('removes booked and past slots', () => {
    const busy = [{ starts_at: '2026-12-08T03:45:00Z', ends_at: '2026-12-08T04:00:00Z' }];
    expect(availableSlots('2026-12-08', kolkata, busy, PAST)).toHaveLength(3);
    expect(availableSlots('2026-12-08', kolkata, [], new Date('2026-12-08T04:00:00Z'))).toHaveLength(1);
    expect(availableSlots('2026-12-09', kolkata, [], PAST)).toHaveLength(0); // Wednesday: not working
  });

  it('checks a booking fits one block, on the slot grid, in whole slots', () => {
    const at = (s: string, mins: number) => [new Date(s), new Date(new Date(s).getTime() + mins * 60_000)] as const;
    expect(fitsSchedule(...at('2026-12-08T03:30:00Z', 15), kolkata)).toEqual({ ok: true, slotMinutes: 15 });
    expect(fitsSchedule(...at('2026-12-08T03:30:00Z', 30), kolkata).ok).toBe(true);
    expect(fitsSchedule(...at('2026-12-08T03:35:00Z', 15), kolkata)).toEqual({ ok: false, reason: 'NOT_ON_SLOT_BOUNDARY' });
    expect(fitsSchedule(...at('2026-12-08T04:30:00Z', 15), kolkata)).toEqual({ ok: false, reason: 'OUTSIDE_WORKING_HOURS' });
    expect(fitsSchedule(...at('2026-12-08T04:15:00Z', 30), kolkata)).toEqual({ ok: false, reason: 'OUTSIDE_WORKING_HOURS' });
  });
});

describe('state machines', () => {
  it('only allows the documented transitions', () => {
    expect(canTransition(APPOINTMENT, 'booked', 'checked_in')).toBe(true);
    expect(canTransition(APPOINTMENT, 'completed', 'cancelled')).toBe(false);
    expect(canTransition(APPOINTMENT, 'cancelled', 'booked')).toBe(false);
    expect(canTransition(PRESCRIPTION, 'draft', 'completed')).toBe(false);
    expect(canTransition(LAB_ORDER, 'ordered', 'resulted')).toBe(false);
    expect(canTransition(LAB_ORDER, 'verified', 'resulted')).toBe(true); // amendment
    expect(canTransition(INVOICE, 'paid', 'void')).toBe(false);
    expect(() => assertTransition(APPOINTMENT, 'appointment', 'no_show', 'checked_in')).toThrow(/no show/);
  });

  it('checks optimistic-concurrency versions', () => {
    expect(() => assertVersion('"3"', 3)).not.toThrow();
    expect(() => assertVersion('W/"3"', 3)).not.toThrow();
    expect(() => assertVersion('"2"', 3)).toThrow(/changed by someone else/);
    expect(() => assertVersion(undefined, 3)).not.toThrow();
  });
});

describe('least privilege', () => {
  it('separates duties between roles', () => {
    expect(can('doctor', 'prescriptions:write')).toBe(true);
    expect(can('nurse', 'prescriptions:write')).toBe(false);
    expect(can('receptionist', 'clinical:read')).toBe(false);
    expect(can('billing_officer', 'clinical:read')).toBe(false);
    expect(can('hospital_admin', 'clinical:read')).toBe(false); // admins run the system, not care
    expect(can('hospital_admin', 'patients:read_demographics')).toBe(false);
    expect(can('lab_technician', 'labs:verify')).toBe(false);
    expect(can('patient', 'audit:read')).toBe(false);
    expect(ROLES).toHaveLength(7);
  });
});

const med = {
  code: 'PARA500',
  name: 'Paracetamol',
  unit: 'mg',
  routes: ['oral'],
  min_single_dose: '250',
  max_single_dose: '1000',
  max_daily_dose: '4000',
  allergy_class: null,
};
const rx = { medicationCode: 'PARA500', dose: 500, unit: 'mg', route: 'oral', frequencyPerDay: 4, durationDays: 3 };

describe('prescription rules', () => {
  it('accepts a valid order and names the first problem otherwise', () => {
    expect(checkPrescription(med, rx)).toBeNull();
    expect(checkPrescription(undefined, rx)?.code).toBe('UNKNOWN_MEDICATION');
    expect(checkPrescription(med, { ...rx, unit: 'g' })?.code).toBe('UNIT_MISMATCH');
    expect(checkPrescription(med, { ...rx, route: 'iv' })?.code).toBe('INVALID_ROUTE');
    expect(checkPrescription(med, { ...rx, dose: 1001 })?.code).toBe('DOSE_OUT_OF_RANGE');
    expect(checkPrescription(med, { ...rx, dose: 1000, frequencyPerDay: 4 })).toBeNull(); // exactly the daily limit
    expect(checkPrescription(med, { ...rx, dose: 1000, frequencyPerDay: 5 })?.code).toBe('DAILY_DOSE_EXCEEDED');
  });
});

const glucose: LabTest = {
  code: 'GLU',
  name: 'Glucose',
  unit: 'mg/dL',
  alt_unit: 'mmol/L',
  alt_factor: '18.016',
  ref_low: '70',
  ref_high: '99',
  critical_low: '40',
  critical_high: '400',
  plausible_low: '5',
  plausible_high: '2000',
};

describe('lab result interpretation', () => {
  it('converts units and flags against reference and critical limits', () => {
    expect(interpretResult(glucose, 90, 'mg/dL')).toEqual({ value: 90, unit: 'mg/dL', flag: 'normal' });
    expect(interpretResult(glucose, 5, 'mmol/L')).toEqual({ value: 90.08, unit: 'mg/dL', flag: 'normal' });
    expect(interpretResult(glucose, 69, 'mg/dL').flag).toBe('low');
    expect(interpretResult(glucose, 39, 'mg/dL').flag).toBe('critical_low');
    expect(interpretResult(glucose, 401, 'mg/dL').flag).toBe('critical_high');
  });

  it('rejects unknown units, impossible values and non-numbers', () => {
    expect(() => interpretResult(glucose, 90, 'g/L')).toThrow(/mg\/dL or mmol\/L/);
    expect(() => interpretResult(glucose, 90_000, 'mg/dL')).toThrow(/possible range/);
    expect(() => interpretResult(glucose, Number.NaN, 'mg/dL')).toThrow(/number/);
  });
});

describe('FHIR mapping', () => {
  const patient = {
    id: 'p1',
    mrn: 'MRN100001',
    given_name: 'Asha',
    family_name: 'Kapoor',
    sex: 'female',
    date_of_birth: '1988-04-12',
    phone: '+919811000001',
    email: null,
    city: 'Pune',
    address_line: null,
    postal_code: null,
    preferred_language: 'en',
  };

  it('maps a patient to R4 with identifiers and the test-data label, and back', () => {
    const r = toFhirPatient(patient);
    expect(r.identifier[0]).toEqual({ system: 'urn:medicore:mrn', value: 'MRN100001' });
    expect(r.meta.security[0]!.code).toBe('HTEST');
    const back = fromFhirPatient(r);
    expect(back).toEqual({
      ok: true,
      patient: expect.objectContaining({
        givenName: 'Asha',
        familyName: 'Kapoor',
        dateOfBirth: '1988-04-12',
        sex: 'female',
        phone: '+919811000001',
      }),
    });
  });

  it('lists every problem with an invalid incoming Patient', () => {
    const bad = fromFhirPatient({ resourceType: 'Patient', name: [{}], birthDate: '2999-01-01' });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems).toHaveLength(3);
    expect(fromFhirPatient({ resourceType: 'Observation' })).toEqual({ ok: false, problems: ['resourceType must be Patient'] });
    expect(fromFhirPatient(null).ok).toBe(false);
  });

  it('maps a verified result to a final Observation with interpretation', () => {
    const o = toFhirObservation(
      {
        result_id: 'r1',
        accession_number: 'ACC500001',
        status: 'verified',
        test_name: 'Glucose',
        loinc: '1558-6',
        value: '112',
        result_unit: 'mg/dL',
        flag: 'high',
        ref_low: '70',
        ref_high: '99',
        collected_at: null,
        result_entered_at: null,
      },
      'Patient/x',
    );
    expect(o).toMatchObject({ status: 'final', valueQuantity: { value: 112, unit: 'mg/dL' } });
    expect(o.interpretation[0]!.coding[0]!.code).toBe('H');
  });
});

describe('billing amounts', () => {
  it('formats minor units without floating point', () => {
    expect(toAmount(150_000)).toBe('1500.00');
    expect(toAmount(5)).toBe('0.05');
    expect(toAmount(-1234)).toBe('-12.34');
  });
});

describe('configuration', () => {
  it('fails fast on weak secrets and normalises service URLs', () => {
    expect(() => loadEnv({ ...TEST_ENV, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(loadEnv({ ...TEST_ENV, ANALYTICS_URL: 'analytics:8000' }).ANALYTICS_URL).toBe('http://analytics:8000');
    expect(loadEnv({ ...TEST_ENV, FHIR_BASE_URL: 'fhir-mock:8090/fhir' }).FHIR_BASE_URL).toBe('http://fhir-mock:8090/fhir');
    expect(loadEnv({ ...TEST_ENV, FHIR_BASE_URL: 'https://medicore-fhir.onrender.com' }).FHIR_BASE_URL).toBe(
      'https://medicore-fhir.onrender.com/fhir',
    );
    expect(loadEnv({ ...TEST_ENV, FHIR_BASE_URL: 'https://hapi.fhir.org/baseR4' }).FHIR_BASE_URL).toBe('https://hapi.fhir.org/baseR4');
    expect(() => loadEnv({ ...TEST_ENV, BREAK_GLASS_HOURS: '48' })).toThrow(/BREAK_GLASS_HOURS/);
  });

  it('reads NAME_FILE secrets so secrets need not live in environment variables', async () => {
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'mc-')), 'jwt');
    writeFileSync(file, 'file-secret-that-is-definitely-32-characters-long\n');
    const { JWT_ACCESS_SECRET: _drop, ...rest } = TEST_ENV;
    expect(loadEnv({ ...rest, JWT_ACCESS_SECRET_FILE: file }).JWT_ACCESS_SECRET).toBe('file-secret-that-is-definitely-32-characters-long');
  });

  it('inline job mode needs no Redis but must run jobs in the API', () => {
    const { REDIS_URL: _r, ...rest } = TEST_ENV;
    expect(loadEnv({ ...rest, JOB_BACKEND: 'inline', RUN_JOBS_IN_API: 'true' }).REDIS_URL).toBeUndefined();
    expect(() => loadEnv({ ...rest, JOB_BACKEND: 'inline', RUN_JOBS_IN_API: 'false' })).toThrow(/RUN_JOBS_IN_API/);
  });

  it('builds its own database URL on a shared server from SHARED_PG_*', () => {
    const { DATABASE_URL: _d, ...rest } = TEST_ENV;
    const e = loadEnv({
      ...rest,
      SHARED_PG_HOST: 'dpg-1',
      SHARED_PG_USER: 'ws',
      SHARED_PG_PASSWORD: 'p@ss',
      SHARED_PG_DATABASE: 'worksphere',
    });
    expect(e.DATABASE_URL).toBe('postgres://ws:p%40ss@dpg-1:5432/medicore');
    expect(e.DATABASE_ADMIN_URL).toBe('postgres://ws:p%40ss@dpg-1:5432/worksphere');
  });
});
