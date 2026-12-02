/**
 * Builds openapi.yaml from the code, so the documentation cannot drift from the implementation:
 *  - the list of operations is read from the route files (method + path);
 *  - request bodies come from the same Zod schemas the API validates with (zod-to-json-schema);
 *  - summaries, roles, examples and error codes come from the DOCS table below.
 * The build FAILS if a route has no documentation or the documentation names a route that does not exist.
 *
 *   npm run openapi        (writes openapi.yaml; CI runs it with --check and fails on a diff)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { globSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import type { ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

Object.assign(process.env, {
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://docs@localhost/docs',
  JWT_ACCESS_SECRET: 'docs-build-secret-docs-build-secret-1234',
  SERVICE_TOKEN_SECRET: 'docs-build-secret-docs-build-secret-1234',
  LOG_LEVEL: 'silent',
});

const root = path.resolve(import.meta.dirname, '..');
const { loginSchema, newPasswordSchema } = await import('../src/modules/auth/routes.js');
const { registerSchema, updatePatientSchema } = await import('../src/modules/patients/routes.js');
const { bookSchema } = await import('../src/modules/appointments/routes.js');
const { prescriptionSchema, vitalsSchema } = await import('../src/modules/clinical/routes.js');
const { createInvoiceSchema, paymentSchema } = await import('../src/modules/billing/routes.js');
const { scheduleSchema } = await import('../src/modules/directory/routes.js');
const { staffSchema } = await import('../src/modules/admin/routes.js');
const { z } = await import('zod');

type Doc = {
  tag: string;
  summary: string;
  roles: string;
  body?: ZodTypeAny;
  example?: unknown;
  query?: Record<string, string>;
  errors?: string[];
  status?: number;
  idempotency?: 'optional' | 'required';
  ifMatch?: boolean;
  reauth?: boolean;
  fhir?: boolean;
  noAuth?: boolean;
};

const reason = z.object({ reason: z.string().min(3).max(200) });
const accession = z.string().regex(/^ACC\d{6,}$/);

/** Errors that any authenticated operation can return; listed once in the description. */
const DOCS: Record<string, Doc> = {
  // Auth
  'POST /auth/login': {
    tag: 'Auth',
    summary: 'Sign in. Staff receive an MFA challenge; patients receive tokens.',
    roles: 'anyone',
    body: loginSchema,
    noAuth: true,
    errors: ['INVALID_CREDENTIALS', 'ACCOUNT_LOCKED', 'RATE_LIMITED'],
    example: { email: 'dr.mehta@medicore.test', password: 'Password123!' },
  },
  'POST /auth/mfa/verify': {
    tag: 'Auth',
    summary: 'Complete sign-in with the 6-digit code (sandbox SMS).',
    roles: 'anyone',
    noAuth: true,
    body: z.object({ challengeId: z.string().uuid(), code: z.string().regex(/^\d{6}$/) }),
    errors: ['MFA_CODE_INCORRECT', 'MFA_EXPIRED', 'MFA_ALREADY_USED', 'MFA_TOO_MANY_ATTEMPTS'],
  },
  'POST /auth/refresh': {
    tag: 'Auth',
    summary: 'Rotate the refresh token. Reusing an old token revokes the session.',
    roles: 'anyone',
    noAuth: true,
    body: z.object({ refreshToken: z.string() }),
    errors: ['REFRESH_INVALID', 'TOKEN_REUSED', 'SESSION_REVOKED', 'REFRESH_EXPIRED'],
  },
  'POST /auth/logout': { tag: 'Auth', summary: 'End this session.', roles: 'any signed-in user', status: 204 },
  'POST /auth/logout-all': { tag: 'Auth', summary: 'End every session of this user.', roles: 'any signed-in user' },
  'POST /auth/reauth': {
    tag: 'Auth',
    summary: 'Re-enter the password to unlock sensitive actions for 5 minutes.',
    roles: 'any signed-in user',
    body: z.object({ password: z.string() }),
    errors: ['INVALID_CREDENTIALS'],
  },
  'POST /auth/change-password': {
    tag: 'Auth',
    summary: 'Change password; other sessions are revoked.',
    roles: 'any signed-in user',
    body: newPasswordSchema,
    reauth: true,
  },
  'GET /auth/me': { tag: 'Auth', summary: 'The signed-in user.', roles: 'any signed-in user' },
  // Me
  'GET /me/profile': {
    tag: 'Me',
    summary: 'Profile, staff department and (for patients) their record id and MRN.',
    roles: 'any signed-in user',
  },
  'GET /me/notifications': {
    tag: 'Me',
    summary: 'Sandbox email/SMS sent to this user or their patient record.',
    roles: 'any signed-in user',
    query: { limit: '1–100' },
  },
  'GET /me/colleagues': {
    tag: 'Me',
    summary: 'Doctors or nurses (names only) for care-team assignment.',
    roles: 'doctor, nurse',
    query: { role: 'doctor | nurse' },
  },
  // Patients
  'POST /patients': {
    tag: 'Patients',
    summary: 'Register a synthetic patient (MRN assigned, consents recorded).',
    roles: 'receptionist',
    body: registerSchema,
    status: 201,
    idempotency: 'optional',
    errors: ['POSSIBLE_DUPLICATE'],
    example: {
      givenName: 'Lena',
      familyName: 'Fernandes',
      dateOfBirth: '1985-03-14',
      sex: 'female',
      phone: '+919877700001',
      consents: { treatment: true, communications: true, data_sharing: false },
    },
  },
  'GET /patients': {
    tag: 'Patients',
    summary: 'Search patients the caller may see (reception/billing: all; clinicians: care team; patients: self).',
    roles: 'patient, receptionist, doctor, nurse, lab_technician, billing_officer',
    query: { q: 'MRN, name prefix or phone', limit: '1–100', cursor: 'from page.nextCursor' },
  },
  'GET /patients/{id}': {
    tag: 'Patients',
    summary: 'Demographics, shaped by access basis (the lab sees identification only). 404 without a relationship.',
    roles: 'patient (self), receptionist, doctor/nurse (care team), lab_technician (open order), billing_officer',
  },
  'PATCH /patients/{id}': {
    tag: 'Patients',
    summary: 'Update demographics. Patients may change contact details only.',
    roles: 'receptionist, patient (self)',
    body: updatePatientSchema,
    ifMatch: true,
    errors: ['VERSION_MISMATCH'],
  },
  'GET /patients/{id}/summary': {
    tag: 'Patients',
    summary: 'Clinical summary: allergies, diagnoses, medications, results, appointments, consents, care team.',
    roles: 'patient (self), doctor/nurse (care team or break-glass)',
  },
  'POST /patients/{id}/allergies': {
    tag: 'Patients',
    summary: 'Record an allergy.',
    roles: 'doctor, nurse (care team)',
    status: 201,
    body: z.object({ substance: z.string(), reaction: z.string().optional(), severity: z.enum(['mild', 'moderate', 'severe']) }),
  },
  'POST /patients/{id}/care-team': {
    tag: 'Patients',
    summary: 'Assign a nurse or consulting doctor (attending doctor only, not via break-glass).',
    roles: 'doctor',
    status: 201,
    body: z.object({ userId: z.string().uuid(), relationship: z.enum(['nurse', 'consulting']) }),
    errors: ['INVALID_CARE_TEAM_MEMBER'],
  },
  'DELETE /patients/{id}/care-team/{memberId}': { tag: 'Patients', summary: 'End a care-team membership.', roles: 'doctor' },
  'POST /patients/{id}/break-glass': {
    tag: 'Patients',
    summary: 'Emergency access for 4 hours with a stated reason. Always audited; administrators are alerted.',
    roles: 'doctor, nurse',
    status: 201,
    body: z.object({ reason: z.string().min(20).max(300) }),
  },
  'GET /patients/{id}/access-log': {
    tag: 'Patients',
    summary: 'Who accessed this record, when and on what basis (including refused attempts).',
    roles: 'patient (self), hospital_admin',
    query: { limit: '1–100', cursor: '' },
  },
  'GET /patients/{id}/consents': {
    tag: 'Consents',
    summary: 'Current consent per type and the change history.',
    roles: 'patient (self), receptionist, doctor, nurse',
  },
  'PUT /patients/{id}/consents/{type}': {
    tag: 'Consents',
    summary:
      'Grant or revoke consent (treatment, data_sharing, communications, research). Revoking data sharing blocks queued FHIR exports.',
    roles: 'patient (self, method portal), receptionist (in_person/paper)',
    body: z.object({
      status: z.enum(['granted', 'revoked']),
      method: z.enum(['portal', 'in_person', 'paper']).optional(),
      note: z.string().max(300).optional(),
    }),
  },
  // Directory and schedules
  'GET /departments': {
    tag: 'Providers & schedules',
    summary: 'Departments with their time zone and number of doctors.',
    roles: 'any signed-in user',
  },
  'POST /departments': {
    tag: 'Providers & schedules',
    summary: 'Create a department.',
    roles: 'hospital_admin',
    status: 201,
    body: z.object({ code: z.string().regex(/^[A-Z]{2,10}$/), name: z.string(), timezone: z.string() }),
  },
  'GET /providers': {
    tag: 'Providers & schedules',
    summary: 'Doctor (or nurse) directory.',
    roles: 'any signed-in user',
    query: { departmentId: 'uuid', role: 'doctor | nurse' },
  },
  'GET /providers/{id}/schedule': {
    tag: 'Providers & schedules',
    summary: 'Weekly working hours (wall-clock, provider time zone) and blocked time.',
    roles: 'any signed-in user',
  },
  'PUT /providers/{id}/schedule': {
    tag: 'Providers & schedules',
    summary: 'Replace weekly working hours. Overlapping blocks are refused by the database.',
    roles: 'hospital_admin',
    body: scheduleSchema,
    errors: ['SCHEDULE_OVERLAP'],
  },
  'POST /providers/{id}/blocks': {
    tag: 'Providers & schedules',
    summary: 'Block time (leave). Reports how many existing appointments need rescheduling.',
    roles: 'hospital_admin',
    status: 201,
    body: z.object({ startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }), reason: z.string() }),
  },
  'GET /providers/{id}/availability': {
    tag: 'Providers & schedules',
    summary: 'Free slots on a date in the doctor’s time zone (UTC instants plus local times; DST-aware).',
    roles: 'any signed-in user',
    query: { date: 'YYYY-MM-DD (provider local date)' },
    errors: ['BEYOND_BOOKING_HORIZON'],
  },
  // Appointments
  'GET /appointments': {
    tag: 'Appointments',
    summary: 'Appointments the caller may see (patient: own; doctor: own schedule; nurse: department/care team; reception: all).',
    roles: 'patient, receptionist, doctor, nurse',
    query: {
      from: 'ISO instant',
      to: 'ISO instant',
      status: 'comma list',
      providerId: 'uuid',
      patientId: 'uuid',
      order: 'asc | desc',
      limit: '',
      cursor: '',
    },
  },
  'POST /appointments': {
    tag: 'Appointments',
    summary: 'Book. Must fit the doctor’s working hours and slot grid; overlaps are impossible (database exclusion constraint).',
    roles: 'receptionist, patient (self)',
    body: bookSchema,
    status: 201,
    idempotency: 'optional',
    errors: [
      'APPOINTMENT_CONFLICT',
      'PATIENT_DOUBLE_BOOKED',
      'OUTSIDE_WORKING_HOURS',
      'NOT_ON_SLOT_BOUNDARY',
      'APPOINTMENT_IN_PAST',
      'BEYOND_BOOKING_HORIZON',
      'PROVIDER_BLOCKED',
      'PROVIDER_UNAVAILABLE',
    ],
    example: { patientId: '7d7c…', providerId: '1f0a…', startsAt: '2026-12-08T10:30:00+05:30', type: 'consultation', reason: 'Follow-up' },
  },
  'GET /appointments/{id}': {
    tag: 'Appointments',
    summary: 'One appointment (404 if not visible to the caller).',
    roles: 'patient, receptionist, doctor, nurse',
  },
  'GET /appointments/{id}/history': {
    tag: 'Appointments',
    summary: 'Status history (append-only).',
    roles: 'patient, receptionist, doctor, nurse',
  },
  'POST /appointments/{id}/cancel': {
    tag: 'Appointments',
    summary: 'Cancel. Patients only until the cut-off (default 2 h). Frees the slot for the waiting list.',
    roles: 'patient, receptionist, doctor (own)',
    body: reason,
    errors: ['CANCELLATION_WINDOW_PASSED', 'INVALID_TRANSITION'],
  },
  'POST /appointments/{id}/reschedule': {
    tag: 'Appointments',
    summary: 'Atomic cancel + rebook: if the new time is taken, nothing changes.',
    roles: 'patient, receptionist',
    status: 201,
    idempotency: 'optional',
    body: z.object({
      startsAt: z.string().datetime({ offset: true }),
      endsAt: z.string().datetime({ offset: true }).optional(),
      providerId: z.string().uuid().optional(),
    }),
  },
  'POST /appointments/{id}/check-in': {
    tag: 'Appointments',
    summary: 'Check in (from 2 h before until the end time).',
    roles: 'receptionist, nurse',
    errors: ['CHECK_IN_WINDOW', 'INVALID_TRANSITION'],
  },
  'POST /appointments/{id}/no-show': {
    tag: 'Appointments',
    summary: 'Record a no-show (15 min after the start).',
    roles: 'receptionist, doctor, nurse',
    errors: ['TOO_EARLY_FOR_NO_SHOW'],
  },
  'GET /waitlist': {
    tag: 'Waiting list',
    summary: 'Waiting-list entries (patients: own).',
    roles: 'patient, receptionist',
    query: { status: 'waiting | offered | booked | expired | cancelled' },
  },
  'POST /waitlist': {
    tag: 'Waiting list',
    summary: 'Join the waiting list for a department (optionally a doctor) and date range.',
    roles: 'patient (self), receptionist',
    status: 201,
    body: z.object({
      patientId: z.string().uuid(),
      departmentId: z.string().uuid(),
      providerId: z.string().uuid().optional(),
      earliestDate: z.string(),
      latestDate: z.string(),
      note: z.string().optional(),
    }),
  },
  'POST /waitlist/{id}/accept': {
    tag: 'Waiting list',
    summary: 'Accept an offered slot (books it).',
    roles: 'patient (self), receptionist',
    status: 201,
    errors: ['NO_ACTIVE_OFFER', 'OFFER_EXPIRED', 'OFFER_NO_LONGER_AVAILABLE'],
  },
  'POST /waitlist/{id}/cancel': { tag: 'Waiting list', summary: 'Leave the waiting list.', roles: 'patient (self), receptionist' },
  // Clinical
  'POST /appointments/{id}/encounter': {
    tag: 'Encounters',
    summary: 'Start the visit: appointment must be checked in; treatment consent required.',
    roles: 'doctor (the booked doctor)',
    status: 201,
    body: z.object({ chiefComplaint: z.string().optional() }),
    errors: ['CONSENT_REQUIRED', 'INVALID_TRANSITION'],
  },
  'GET /encounters/{id}': {
    tag: 'Encounters',
    summary: 'Encounter with diagnoses, prescriptions and lab orders.',
    roles: 'patient (self, finished only), doctor/nurse (care team)',
  },
  'PATCH /encounters/{id}': {
    tag: 'Encounters',
    summary: 'Update notes (treating doctor) or vitals (doctor/nurse). Vitals are range-checked.',
    roles: 'doctor, nurse',
    ifMatch: true,
    body: z.object({ chiefComplaint: z.string().optional(), clinicalNotes: z.string().optional(), vitals: vitalsSchema.optional() }),
    errors: ['ENCOUNTER_NOT_ACTIVE', 'VERSION_MISMATCH'],
  },
  'POST /encounters/{id}/finish': {
    tag: 'Encounters',
    summary: 'Finish (no unsigned prescriptions may remain). Completes the appointment.',
    roles: 'doctor (treating)',
    errors: ['UNSIGNED_PRESCRIPTIONS', 'INVALID_TRANSITION'],
  },
  'POST /encounters/{id}/diagnoses': {
    tag: 'Encounters',
    summary: 'Record a diagnosis (ICD-10 shaped code).',
    roles: 'doctor',
    status: 201,
    body: z.object({ code: z.string(), description: z.string(), kind: z.enum(['provisional', 'confirmed', 'ruled_out']).optional() }),
  },
  'GET /patients/{id}/encounters': {
    tag: 'Encounters',
    summary: 'Encounters of a patient.',
    roles: 'patient (self), doctor/nurse (care team)',
  },
  'GET /medications': { tag: 'Prescriptions', summary: 'The synthetic formulary with dose limits.', roles: 'doctor, nurse' },
  'POST /encounters/{id}/prescriptions': {
    tag: 'Prescriptions',
    summary: 'Prescribe (draft). Server checks formulary, unit, route, single/daily dose, allergies, duplicates, consent.',
    roles: 'doctor (treating)',
    body: prescriptionSchema,
    status: 201,
    errors: [
      'UNKNOWN_MEDICATION',
      'UNIT_MISMATCH',
      'INVALID_ROUTE',
      'DOSE_OUT_OF_RANGE',
      'DAILY_DOSE_EXCEEDED',
      'ALLERGY_CONFLICT',
      'DUPLICATE_THERAPY',
      'CONSENT_REQUIRED',
    ],
    example: { medicationCode: 'PARA500', dose: 500, unit: 'mg', route: 'oral', frequencyPerDay: 3, durationDays: 5 },
  },
  'POST /prescriptions/{id}/sign': {
    tag: 'Prescriptions',
    summary: 'Sign a draft (draft → active).',
    roles: 'doctor (prescriber)',
    errors: ['INVALID_TRANSITION'],
  },
  'POST /prescriptions/{id}/complete': { tag: 'Prescriptions', summary: 'Complete an active prescription.', roles: 'doctor (prescriber)' },
  'POST /prescriptions/{id}/cancel': { tag: 'Prescriptions', summary: 'Cancel with a reason.', roles: 'doctor (prescriber)', body: reason },
  'GET /patients/{id}/prescriptions': {
    tag: 'Prescriptions',
    summary: 'Prescriptions of a patient (patients do not see drafts).',
    roles: 'patient (self), doctor/nurse (care team)',
  },
  'GET /lab-tests': {
    tag: 'Labs',
    summary: 'Lab catalogue: units, accepted alternative unit, reference ranges, target turnaround.',
    roles: 'any signed-in user',
  },
  'POST /encounters/{id}/lab-orders': {
    tag: 'Labs',
    summary: 'Order a test; an accession number is assigned.',
    roles: 'doctor',
    status: 201,
    body: z.object({
      testCode: z.string(),
      priority: z.enum(['routine', 'urgent', 'stat']).optional(),
      clinicalNote: z.string().optional(),
    }),
  },
  'GET /lab-orders': {
    tag: 'Labs',
    summary: 'Worklist (lab: all open; nurse: department/care team; doctor: own orders), stat first.',
    roles: 'lab_technician, nurse, doctor',
    query: { status: 'comma list', limit: '1–200' },
  },
  'GET /lab-orders/{id}': {
    tag: 'Labs',
    summary: 'Order with all result versions.',
    roles: 'lab_technician, nurse, doctor, patient (verified only)',
  },
  'POST /lab-orders/{id}/collect': {
    tag: 'Labs',
    summary: 'Specimen collected; the scanned label must match.',
    roles: 'nurse, lab_technician',
    body: z.object({ accessionNumber: accession }),
    errors: ['SPECIMEN_MISMATCH'],
  },
  'POST /lab-orders/{id}/start': { tag: 'Labs', summary: 'Processing started.', roles: 'lab_technician' },
  'POST /lab-orders/{id}/result': {
    tag: 'Labs',
    summary: 'Enter the result. Accession number AND MRN must match the order; unit converted; implausible values refused.',
    roles: 'lab_technician',
    status: 201,
    body: z.object({ accessionNumber: accession, patientMrn: z.string(), value: z.number(), unit: z.string() }),
    errors: ['SPECIMEN_MISMATCH', 'UNIT_NOT_ACCEPTED', 'IMPLAUSIBLE_VALUE', 'INVALID_TRANSITION'],
    example: { accessionNumber: 'ACC500012', patientMrn: 'MRN100004', value: 7.2, unit: 'mmol/L' },
  },
  'POST /lab-orders/{id}/amend': {
    tag: 'Labs',
    summary: 'Correct a result: a new version supersedes the old one; needs re-verification.',
    roles: 'lab_technician',
    status: 201,
    body: z.object({ value: z.number(), unit: z.string(), reason: z.string().min(10) }),
  },
  'POST /lab-orders/{id}/verify': {
    tag: 'Labs',
    summary: 'Doctor verifies; the patient is told a result is available.',
    roles: 'doctor (care team)',
  },
  'POST /lab-orders/{id}/cancel': {
    tag: 'Labs',
    summary: 'Cancel an order (before processing).',
    roles: 'doctor, lab_technician',
    body: reason,
  },
  'GET /patients/{id}/lab-results': {
    tag: 'Labs',
    summary: 'Lab orders and current results of a patient.',
    roles: 'patient (verified only), doctor/nurse (care team), lab_technician',
  },
  // Billing
  'GET /service-catalog': { tag: 'Billing', summary: 'Billable services and prices (simulated).', roles: 'billing_officer' },
  'GET /billable-encounters': {
    tag: 'Billing',
    summary: 'Finished encounters not yet invoiced (date, department, doctor — no clinical content).',
    roles: 'billing_officer',
    query: { patientId: 'uuid' },
  },
  'POST /invoices': {
    tag: 'Billing',
    summary: 'Draft invoice, optionally for a finished encounter (one live invoice per encounter).',
    roles: 'billing_officer',
    body: createInvoiceSchema,
    status: 201,
    idempotency: 'optional',
    errors: ['ENCOUNTER_NOT_FINISHED', 'INVOICE_EXISTS', 'PATIENT_MISMATCH', 'UNKNOWN_SERVICE'],
  },
  'GET /invoices': {
    tag: 'Billing',
    summary: 'Invoices (patients: own, issued only).',
    roles: 'billing_officer, patient',
    query: { status: 'draft | issued | paid | void', patientId: 'uuid' },
  },
  'GET /invoices/{id}': { tag: 'Billing', summary: 'Invoice with lines and payments.', roles: 'billing_officer, patient (own)' },
  'POST /invoices/{id}/issue': { tag: 'Billing', summary: 'Issue (draft → issued); the patient is notified.', roles: 'billing_officer' },
  'POST /invoices/{id}/payments': {
    tag: 'Billing',
    summary: 'Record a simulated payment. Idempotency-Key REQUIRED.',
    roles: 'billing_officer',
    body: paymentSchema,
    status: 201,
    idempotency: 'required',
    errors: ['IDEMPOTENCY_KEY_REQUIRED', 'OVERPAYMENT', 'INVALID_TRANSITION'],
  },
  'POST /invoices/{id}/void': {
    tag: 'Billing',
    summary: 'Void an unpaid invoice.',
    roles: 'billing_officer',
    reauth: true,
    body: reason,
    errors: ['INVOICE_HAS_PAYMENTS'],
  },
  // FHIR
  'GET /fhir/metadata': {
    tag: 'FHIR',
    summary: 'CapabilityStatement of the read-only FHIR facade.',
    roles: 'any signed-in user',
    fhir: true,
  },
  'GET /fhir/Patient/{id}': {
    tag: 'FHIR',
    summary: 'The patient as a FHIR R4 Patient (HTEST security label).',
    roles: 'doctor/nurse (care team), patient (self)',
    fhir: true,
  },
  'GET /fhir/Patient/{id}/$everything': {
    tag: 'FHIR',
    summary: 'Bundle of Patient, Appointment, Encounter and Observation (verified results). Requires data-sharing consent.',
    roles: 'doctor/nurse (care team), patient (self)',
    fhir: true,
    errors: ['CONSENT_REQUIRED'],
  },
  'POST /fhir/exports': {
    tag: 'FHIR',
    summary:
      'Queue an export to the FHIR server (conditional updates; unchanged resources skipped unless force=true). Consent re-checked when the job runs.',
    roles: 'doctor (care team)',
    status: 202,
    body: z.object({ patientId: z.string().uuid(), force: z.boolean().optional() }),
    errors: ['CONSENT_REQUIRED'],
  },
  'POST /fhir/imports': {
    tag: 'FHIR',
    summary: 'Queue import of a Patient from the FHIR server (idempotent by source URL; validated).',
    roles: 'receptionist',
    status: 202,
    body: z.object({ remotePatientId: z.string() }),
  },
  'GET /fhir/exchanges': {
    tag: 'FHIR',
    summary: 'Recent exports/imports with status, counts and errors.',
    roles: 'hospital_admin (all), doctor, receptionist (own)',
  },
  // Reports
  'GET /reports/utilization': {
    tag: 'Reports',
    summary: 'Booked vs scheduled minutes, cancellation and no-show rates per doctor and department.',
    roles: 'hospital_admin',
    query: { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD (≤ 1 year)' },
    errors: ['ANALYTICS_UNAVAILABLE'],
  },
  'GET /reports/wait-times': {
    tag: 'Reports',
    summary: 'Check-in to being seen: median and p90 per department.',
    roles: 'hospital_admin',
    query: { from: '', to: '' },
  },
  'GET /reports/lab-turnaround': {
    tag: 'Reports',
    summary: 'Order-to-result hours per test, share within target, overdue open orders.',
    roles: 'hospital_admin',
    query: { from: '', to: '' },
  },
  'GET /reports/population': {
    tag: 'Reports',
    summary: 'Synthetic population by age band, sex and city with small-cell suppression. No diagnoses.',
    roles: 'hospital_admin',
    query: { minCellSize: '3–20 (default 5)' },
  },
  // Admin
  'GET /admin/permissions': {
    tag: 'Administration',
    summary: 'The role → permission matrix enforced by the API.',
    roles: 'hospital_admin',
  },
  'GET /admin/users': { tag: 'Administration', summary: 'Users and roles.', roles: 'hospital_admin', query: { role: '' } },
  'POST /admin/users': {
    tag: 'Administration',
    summary: 'Create a staff account (MFA on, one-time temporary password).',
    roles: 'hospital_admin',
    reauth: true,
    status: 201,
    body: staffSchema,
  },
  'PATCH /admin/users/{id}': {
    tag: 'Administration',
    summary: 'Change role or disable; sessions and care-team access end at once.',
    roles: 'hospital_admin',
    reauth: true,
    body: z.object({ role: z.string().optional(), disabled: z.boolean().optional() }),
    errors: ['CANNOT_CHANGE_SELF', 'NOT_STAFF'],
  },
  'GET /admin/audit': {
    tag: 'Administration',
    summary: 'Append-only audit trail of changes (filter by action prefix, actor, patient, entity).',
    roles: 'hospital_admin',
    query: { action: '', actorId: '', patientId: '', entityType: '', limit: '', cursor: '' },
  },
  'GET /admin/access-log': {
    tag: 'Administration',
    summary: 'Hospital-wide record access log (allowed and denied).',
    roles: 'hospital_admin',
    query: { outcome: 'allowed | denied', actorId: '', basis: '', limit: '', cursor: '' },
  },
  'GET /admin/security/summary': {
    tag: 'Administration',
    summary: 'Staff with repeated denied access and all break-glass uses in a window.',
    roles: 'hospital_admin',
    query: { hours: '1–720', threshold: '' },
  },
  'GET /admin/jobs/failed': { tag: 'Administration', summary: 'Background jobs that exhausted their retries.', roles: 'hospital_admin' },
  'POST /admin/jobs/failed/{id}/retry': {
    tag: 'Administration',
    summary: 'Retry a failed job (processors are idempotent).',
    roles: 'hospital_admin',
  },
  'GET /admin/notifications': {
    tag: 'Administration',
    summary: 'Notification delivery health: delayed, failed, suppressed; outbox backlog.',
    roles: 'hospital_admin',
  },
};

// ---------------------------------------------------------------- collect routes from the code
const PREFIX: Record<string, string> = {
  auth: '/auth',
  me: '/me',
  patient: '/patients',
  appointment: '/appointments',
  waitlist: '/waitlist',
  fhir: '/fhir',
  report: '/reports',
  admin: '/admin',
  directory: '',
  clinical: '',
  billing: '',
  health: null as never,
};
const routes: string[] = [];
for (const file of globSync('src/modules/*/routes.ts', { cwd: root })) {
  const src = readFileSync(path.join(root, file), 'utf8');
  for (const m of src.matchAll(/(\w+)Routes\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
    if (m[1] === 'health') continue;
    const p = `${PREFIX[m[1]!]}${m[3] === '/' ? '' : m[3]}`.replace(/:(\w+)/g, '{$1}');
    routes.push(`${m[2]!.toUpperCase()} ${p}`);
  }
}
const missing = routes.filter((r) => !DOCS[r]);
const stale = Object.keys(DOCS).filter((d) => !routes.includes(d));
if (missing.length || stale.length) {
  console.error(
    `OpenAPI out of sync.\n  Undocumented routes: ${missing.join(', ') || 'none'}\n  Documented but missing: ${stale.join(', ') || 'none'}`,
  );
  process.exit(1);
}

// ---------------------------------------------------------------- build the document
const ERROR_CODES: Record<string, string> = {
  VALIDATION_ERROR: '400 — input failed validation; `fields` maps field paths to messages',
  INVALID_JSON: '400 — body is not valid JSON',
  UNAUTHENTICATED: '401 — no or invalid access token (also TOKEN_INVALID, SESSION_REVOKED)',
  FORBIDDEN: '403 — the role may never do this',
  REAUTH_REQUIRED: '403 — re-enter the password (POST /auth/reauth) and retry',
  NOT_FOUND: '404 — does not exist OR the caller has no relationship with the record (indistinguishable on purpose)',
  INVALID_TRANSITION: '409 — the record is in a state that does not allow this action; `details.allowed` lists what does',
  CONCURRENT_UPDATE: '409 — changed by another request at the same moment; retry',
  VERSION_MISMATCH: '412 — If-Match version is stale; reload',
  CONSENT_REQUIRED: '422 — the patient has not given the consent this action needs (`details.consentType`)',
  PATIENT_MISMATCH: '422 — the referenced record belongs to another patient',
  IDEMPOTENCY_KEY_REUSED: '422 — the key was used with a different body',
  RATE_LIMITED: '429 — too many attempts',
  INTERNAL_ERROR: '500 — unexpected; details are logged server-side with the requestId, never returned',
  ANALYTICS_UNAVAILABLE: '503 — analytics service down; nothing was changed',
};

const jsonSchema = (s: ZodTypeAny) => {
  const out = zodToJsonSchema(s, { target: 'openApi3', $refStrategy: 'none' }) as Record<string, unknown>;
  delete out.$schema;
  return out;
};

const paths: Record<string, Record<string, unknown>> = {};
for (const route of routes.sort()) {
  const [method, p] = route.split(' ') as [string, string];
  const d = DOCS[route]!;
  const params = [...p.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema:
      m[1] === 'type'
        ? { type: 'string', enum: ['treatment', 'data_sharing', 'communications', 'research'] }
        : { type: 'string', format: 'uuid' },
  }));
  const query = Object.entries(d.query ?? {}).map(([name, description]) => ({
    name,
    in: 'query',
    required: false,
    schema: { type: 'string' },
    ...(description ? { description } : {}),
  }));
  const headers = [
    ...(d.idempotency
      ? [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: d.idempotency === 'required',
            schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,100}$' },
            description: 'Replays return the first response (header Idempotent-Replayed: true).',
          },
        ]
      : []),
    ...(d.ifMatch
      ? [
          {
            name: 'If-Match',
            in: 'header',
            required: false,
            schema: { type: 'string' },
            description: 'Quoted version, e.g. "3". Stale → 412 VERSION_MISMATCH.',
          },
        ]
      : []),
  ];
  const status = String(d.status ?? 200);
  const description = [
    `**Roles:** ${d.roles}.`,
    d.reauth ? '**Sensitive:** needs a password re-entry within the last 5 minutes (REAUTH_REQUIRED otherwise).' : '',
    d.errors?.length ? `**Specific errors:** ${d.errors.map((e) => `\`${e}\``).join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const responses: Record<string, unknown> = {
    [status]:
      status === '204'
        ? { description: 'No content' }
        : {
            description: 'Success',
            content: {
              [d.fhir ? 'application/fhir+json' : 'application/json']: {
                schema: d.fhir ? { type: 'object' } : { $ref: '#/components/schemas/DataEnvelope' },
              },
            },
          },
    '400': { $ref: '#/components/responses/Error' },
    ...(d.noAuth ? {} : { '401': { $ref: '#/components/responses/Error' }, '403': { $ref: '#/components/responses/Error' } }),
    ...(params.length ? { '404': { $ref: '#/components/responses/Error' } } : {}),
    ...(d.errors?.some((e) => /CONFLICT|TRANSITION|DUPLICATE|EXISTS|BOOKED|OVERLAP|BLOCKED|OFFER/.test(e))
      ? { '409': { $ref: '#/components/responses/Error' } }
      : {}),
    ...(d.errors?.length ? { '422': { $ref: '#/components/responses/Error' } } : {}),
    '500': { $ref: '#/components/responses/Error' },
  };
  paths[p] ??= {};
  paths[p]![method.toLowerCase()] = {
    tags: [d.tag],
    summary: d.summary,
    description,
    operationId: `${method.toLowerCase()}${p
      .replace(/\$/g, '')
      .replace(/\{(\w+)\}/g, 'By_$1')
      .split(/[/-]/)
      .map((s) => (s ? s[0]!.toUpperCase() + s.slice(1) : ''))
      .join('')}`,
    ...(d.noAuth ? { security: [] } : {}),
    ...(params.length || query.length || headers.length ? { parameters: [...params, ...query, ...headers] } : {}),
    ...(d.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: jsonSchema(d.body), ...(d.example ? { example: d.example } : {}) } },
          },
        }
      : {}),
    responses,
  };
}

const doc = {
  openapi: '3.0.3',
  info: {
    title: 'MediCore API',
    version: '1.0.0',
    license: { name: 'Educational use only — synthetic data, sandbox integrations', url: 'https://example.com/medicore-license' },
    description: [
      'Hospital and patient-care platform API — **synthetic data only**. Not a medical device; it never diagnoses or recommends treatment.',
      '**Authentication:** `Authorization: Bearer <access token>` from /auth/login (+ /auth/mfa/verify for staff). Access tokens last 15 minutes.',
      '**Authorization:** role permissions (403) plus record-level checks: without a relationship to the patient the answer is 404, so record ids cannot be probed. Every read of a patient record is written to an append-only access log.',
      '**Time:** instants are ISO 8601 with an offset; schedules are wall-clock times in the doctor’s IANA time zone (DST-aware).',
      '**Idempotency:** creates accept `Idempotency-Key`; payments require it.',
      '**Pagination:** keyset — pass `page.nextCursor` back as `cursor`.',
      `**Errors:** always \`{ error: { code, message, requestId, fields?, details? } }\`. Common codes:\n\n${Object.entries(ERROR_CODES)
        .map(([k, v]) => `- \`${k}\` ${v}`)
        .join('\n')}`,
    ].join('\n\n'),
  },
  servers: [{ url: '/api/v1' }],
  tags: [...new Set(Object.values(DOCS).map((d) => d.tag))].map((name) => ({ name, description: `${name} endpoints.` })),
  security: [{ bearerAuth: [] }],
  paths,
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      DataEnvelope: {
        type: 'object',
        properties: { data: {}, page: { type: 'object', properties: { nextCursor: { type: 'string', nullable: true } } } },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'requestId'],
            properties: {
              code: { type: 'string', example: 'APPOINTMENT_CONFLICT' },
              message: { type: 'string', example: 'The doctor already has an appointment at this time. Choose another slot.' },
              requestId: { type: 'string' },
              fields: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
              details: { type: 'object' },
            },
          },
        },
      },
    },
    responses: {
      Error: {
        description: 'Error (see the common error codes above)',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
  },
};

const yaml = `# MediCore API contract — GENERATED by scripts/build-openapi.ts from the route code and Zod schemas. Do not edit by hand.\n${stringify(doc, { lineWidth: 0 })}`;
const target = path.join(root, 'openapi.yaml');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== yaml) {
    console.error('openapi.yaml is out of date: run npm run openapi');
    process.exit(1);
  }
  console.log(`openapi.yaml is up to date (${routes.length} operations)`);
} else {
  writeFileSync(target, yaml);
  console.log(`wrote openapi.yaml (${routes.length} operations)`);
}
