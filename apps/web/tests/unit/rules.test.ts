import { describe, expect, it } from 'vitest';
import { can, canAccess, homeFor, isRole, ROLES } from '@/lib/auth/roles';
import { safeNext } from '@/lib/auth/session';
import { addDays, formatDate, label } from '@/lib/format';
import { navFor } from '@/lib/navigation';
import { labResultSchema, prescriptionSchema, registerSchema } from '@/lib/validation/schemas';

describe('roles and areas', () => {
  it('sends every role to exactly one area', () => {
    expect(ROLES.map(homeFor)).toEqual(['/patient', '/reception', '/clinic', '/clinic', '/lab', '/billing', '/admin']);
    expect(canAccess('doctor', '/clinic/encounters/x')).toBe(true);
    expect(canAccess('doctor', '/patient')).toBe(false);
    expect(canAccess('patient', '/login')).toBe(true);
    expect(isRole('customer')).toBe(false);
  });

  it('only shows clinical actions to the right roles', () => {
    expect(can('doctor', 'prescriptions:write')).toBe(true);
    expect(can('nurse', 'prescriptions:write')).toBe(false);
    expect(can('nurse', 'vitals:record')).toBe(true);
    expect(can('receptionist', 'break_glass')).toBe(false);
  });

  it('builds role-specific navigation', () => {
    expect(navFor('lab_technician').map((n) => n.href)).toEqual(['/lab']);
    expect(navFor('hospital_admin').some((n) => n.href === '/admin/audit')).toBe(true);
    expect(navFor('patient').some((n) => n.href.startsWith('/admin'))).toBe(false);
  });

  it('accepts only same-site redirect targets', () => {
    expect(safeNext('/clinic')).toBe('/clinic');
    expect(safeNext('//evil.test')).toBe('/');
    expect(safeNext('https://evil.test')).toBe('/');
  });
});

describe('client-side validation (mirrors the API)', () => {
  const patient = {
    givenName: 'Lena',
    familyName: 'Fernandes',
    dateOfBirth: '1985-03-14',
    sex: 'female',
    phone: '',
    email: '',
    city: '',
    treatment: true,
    communications: true,
    data_sharing: false,
  };
  it('registration', () => {
    expect(registerSchema.safeParse(patient).success).toBe(true);
    const bad = registerSchema.safeParse({ ...patient, givenName: '', dateOfBirth: '2999-01-01', phone: '12345' });
    expect(bad.success).toBe(false);
    expect(Object.keys(bad.error!.flatten().fieldErrors).sort()).toEqual(['dateOfBirth', 'givenName', 'phone']);
  });
  it('prescriptions', () => {
    const ok = { medicationCode: 'PARA500', dose: '500', unit: 'mg', route: 'oral', frequencyPerDay: '3', durationDays: '5' };
    expect(prescriptionSchema.safeParse(ok).success).toBe(true);
    expect(prescriptionSchema.safeParse({ ...ok, dose: '-1' }).success).toBe(false);
    expect(prescriptionSchema.safeParse({ ...ok, frequencyPerDay: '1.5' }).success).toBe(false);
  });
  it('lab results require the label identifiers and a numeric value', () => {
    expect(labResultSchema.safeParse({ accessionNumber: 'acc500001', patientMrn: 'mrn100001', value: '4.2', unit: 'mmol/L' }).success).toBe(
      true,
    );
    const bad = labResultSchema.safeParse({ accessionNumber: 'X', patientMrn: '', value: '', unit: '' });
    expect(Object.keys(bad.error!.flatten().fieldErrors).sort()).toEqual(['accessionNumber', 'patientMrn', 'unit', 'value']);
  });
});

describe('formatting', () => {
  it('dates and labels', () => {
    expect(formatDate('1988-04-12')).toBe('12 Apr 1988');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(label('critical_high')).toBe('Critical high');
  });
});
