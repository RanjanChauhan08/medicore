import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PatientChart } from '@/components/clinic/PatientChart';
import { Encounter } from '@/components/clinic/Encounter';
import { Worklist } from '@/components/lab/Worklist';
import { PatientAppointments } from '@/components/patient/PatientAppointments';
import { PatientConsents } from '@/components/patient/PatientConsents';
import { RegisterPatient } from '@/components/reception/RegisterPatient';
import { ReceptionPatientDetail } from '@/components/reception/PatientDetail';
import { renderWithProviders, routeFetch } from '../utils';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push, refresh: vi.fn() }), usePathname: () => '/' }));

const P = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

const summary = {
  patient: { mrn: 'MRN100001', givenName: 'Asha', familyName: 'Kapoor', dateOfBirth: '1988-04-12', sex: 'female' },
  accessBasis: 'care_team',
  allergies: [{ id: 'a1', substance: 'penicillin', reaction: 'Rash', severity: 'moderate' }],
  diagnoses: [{ id: 'd1', code: 'R73.03', description: 'Prediabetes (synthetic)', kind: 'confirmed', created_at: '2026-10-01' }],
  medications: [
    {
      id: 'm1',
      medication_name: 'Metformin',
      dose: '500.000',
      unit: 'mg',
      route: 'oral',
      frequency_per_day: 2,
      duration_days: 90,
      status: 'active',
    },
  ],
  labResults: [
    {
      id: 'l1',
      test_name: 'Glucose (fasting)',
      status: 'verified',
      value: '112.000',
      unit: 'mg/dL',
      flag: 'high',
      ref_low: '70',
      ref_high: '99',
      resulted_at: '2026-10-01T10:00:00Z',
    },
  ],
  upcomingAppointments: [],
  consents: [],
  careTeam: [{ id: 'c1', user_id: DOC, name: 'Dr Arjun Mehta', role: 'doctor', relationship: 'attending', ends_at: null }],
};

beforeEach(() => {
  vi.unstubAllGlobals();
  push.mockReset();
});

describe('patient portal', () => {
  it('books a free slot shown in the doctor’s time zone and shows API errors clearly', async () => {
    let booked = 0;
    const fetchMock = routeFetch({
      'GET /api/bff/me/profile': () => ({ status: 200, body: { data: { patient_id: P } } }),
      'GET /api/bff/appointments': () => ({ status: 200, body: { data: [] } }),
      'GET /api/bff/providers': () => ({
        status: 200,
        body: { data: [{ id: DOC, name: 'Dr Arjun Mehta', department_name: 'General Medicine', timezone: 'Asia/Kolkata' }] },
      }),
      [`GET /api/bff/providers/${DOC}/availability`]: () => ({
        status: 200,
        body: {
          data: {
            timezone: 'Asia/Kolkata',
            slots: [{ startsAt: `${tomorrow}T03:30:00.000Z`, endsAt: `${tomorrow}T03:45:00.000Z`, localStart: '09:00', localEnd: '09:15' }],
          },
        },
      }),
      'POST /api/bff/appointments': () =>
        ++booked === 1
          ? {
              status: 409,
              body: {
                error: {
                  code: 'APPOINTMENT_CONFLICT',
                  message: 'The doctor already has an appointment at this time. Choose another slot.',
                },
              },
            }
          : { status: 201, body: { data: { id: 'x', localTime: 'Tue 8 Dec 2026, 09:00 (GMT+5:30)' } } },
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<PatientAppointments />);
    await screen.findByRole('option', { name: /Arjun Mehta/ });
    await userEvent.selectOptions(screen.getByLabelText('Doctor'), DOC);
    await userEvent.click(await screen.findByRole('button', { name: '09:00' }));
    expect(screen.getByText('Free times (Asia/Kolkata)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /confirm booking/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already has an appointment/);
    await userEvent.click(screen.getByRole('button', { name: /confirm booking/i }));
    expect(await screen.findByText(/Booked for Tue 8 Dec 2026/)).toBeInTheDocument();
    const post = fetchMock.calls.filter((c) => c.key === 'POST /api/bff/appointments');
    expect(JSON.parse(String(post[1]!.init!.body))).toMatchObject({ patientId: P, providerId: DOC, startsAt: `${tomorrow}T03:30:00.000Z` });
    expect(new Headers(post[1]!.init!.headers).get('Idempotency-Key')).toBeTruthy();
  });

  it('lets the patient withdraw consent and shows who accessed the record', async () => {
    let status = 'granted';
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/me/profile': () => ({ status: 200, body: { data: { patient_id: P } } }),
        [`GET /api/bff/patients/${P}/consents`]: () => ({
          status: 200,
          body: { data: { current: [{ type: 'data_sharing', status, method: 'portal', updated_at: null }], history: [] } },
        }),
        [`PUT /api/bff/patients/${P}/consents/data_sharing`]: (init) => {
          status = JSON.parse(String(init!.body)).status;
          return { status: 200, body: { data: { status } } };
        },
        [`GET /api/bff/patients/${P}/access-log`]: () => ({
          status: 200,
          body: {
            data: [
              {
                id: 1,
                created_at: '2026-12-01T10:00:00Z',
                actor_name: 'Dr Arjun Mehta',
                actor_role: 'doctor',
                resource: 'patient.summary',
                basis: 'care_team',
                outcome: 'allowed',
              },
            ],
            page: { nextCursor: null },
          },
        }),
      }),
    );
    renderWithProviders(<PatientConsents />);
    expect(await screen.findByText('Dr Arjun Mehta')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Give consent' })).toBeInTheDocument());
  });
});

describe('reception', () => {
  it('validates registration on the client and offers to override a suspected duplicate', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'POST /api/bff/patients': (init) => {
          calls++;
          return JSON.parse(String(init!.body)).confirmNotDuplicate
            ? { status: 201, body: { data: { id: P } } }
            : {
                status: 409,
                body: {
                  error: {
                    code: 'POSSIBLE_DUPLICATE',
                    message: 'A patient with the same name and date of birth already exists.',
                    details: { existingMrn: 'MRN100001' },
                  },
                },
              };
        },
      }),
    );
    renderWithProviders(<RegisterPatient />, { role: 'receptionist' });
    await userEvent.click(screen.getByRole('button', { name: /register patient/i }));
    expect(await screen.findAllByText('Required.')).toHaveLength(2);
    expect(calls).toBe(0);
    await userEvent.type(screen.getByLabelText(/^Given name/), 'Asha');
    await userEvent.type(screen.getByLabelText(/^Family name/), 'Kapoor');
    await userEvent.type(screen.getByLabelText(/^Date of birth/), '1988-04-12');
    await userEvent.click(screen.getByRole('button', { name: /register patient/i }));
    expect(await screen.findByText('MRN100001')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /different person/i }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/reception/patients/${P}`));
  });

  it('shows demographics but never clinical sections to reception', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        [`GET /api/bff/patients/${P}`]: () => ({
          status: 200,
          body: {
            data: {
              id: P,
              mrn: 'MRN100001',
              givenName: 'Asha',
              familyName: 'Kapoor',
              dateOfBirth: '1988-04-12',
              sex: 'female',
              phone: '+919811000001',
              version: 1,
            },
          },
        }),
        'GET /api/bff/appointments': () => ({ status: 200, body: { data: [] } }),
        [`GET /api/bff/patients/${P}/consents`]: () => ({ status: 200, body: { data: { current: [], history: [] } } }),
        'GET /api/bff/providers': () => ({ status: 200, body: { data: [] } }),
      }),
    );
    renderWithProviders(<ReceptionPatientDetail id={P} />, { role: 'receptionist' });
    expect(await screen.findByText('Demographics')).toBeInTheDocument();
    expect(screen.queryByText(/Diagnoses|Medications|Test results/)).not.toBeInTheDocument();
  });
});

describe('clinician', () => {
  it('shows the clinical record to the care team', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        [`GET /api/bff/patients/${P}/summary`]: () => ({ status: 200, body: { data: summary } }),
        [`GET /api/bff/patients/${P}/encounters`]: () => ({ status: 200, body: { data: [] } }),
        'GET /api/bff/me/colleagues': () => ({ status: 200, body: { data: [] } }),
      }),
    );
    renderWithProviders(<PatientChart id={P} />, { role: 'doctor' });
    expect(await screen.findByText('Prediabetes (synthetic)')).toBeInTheDocument();
    expect(screen.getByText('penicillin')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export record/i })).toBeInTheDocument();
  });

  it('a record outside the care team is hidden and offers audited break-glass access with a reason', async () => {
    let unlocked = false;
    vi.stubGlobal(
      'fetch',
      routeFetch({
        [`GET /api/bff/patients/${P}/summary`]: () =>
          unlocked
            ? { status: 200, body: { data: { ...summary, accessBasis: 'break_glass' } } }
            : { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Patient not found.' } } },
        [`GET /api/bff/patients/${P}/encounters`]: () => ({ status: 200, body: { data: [] } }),
        [`POST /api/bff/patients/${P}/break-glass`]: () => (
          (unlocked = true),
          { status: 201, body: { data: { grantId: 'g', expiresAt: '2026-12-02T20:00:00Z' } } }
        ),
        'GET /api/bff/me/colleagues': () => ({ status: 200, body: { data: [] } }),
      }),
    );
    renderWithProviders(<PatientChart id={P} />, { role: 'nurse' });
    expect(await screen.findByText('No access to this record')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/reason for emergency access/i), 'short');
    await userEvent.click(screen.getByRole('button', { name: /use emergency access/i }));
    expect(await screen.findByText(/at least 20 characters/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/reason for emergency access/i), ' — patient collapsed in waiting area');
    await userEvent.click(screen.getByRole('button', { name: /use emergency access/i }));
    expect(await screen.findByText(/using emergency \(break-glass\) access/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export record/i })).not.toBeInTheDocument(); // nurses cannot export
  });

  it('shows server-side prescription safety errors next to the form', async () => {
    const E = '33333333-3333-4333-8333-333333333333';
    vi.stubGlobal(
      'fetch',
      routeFetch({
        [`GET /api/bff/encounters/${E}`]: () => ({
          status: 200,
          body: {
            data: {
              id: E,
              patientId: P,
              status: 'in_progress',
              startedAt: '2026-12-02T09:00:00Z',
              providerName: 'Dr Arjun Mehta',
              chiefComplaint: null,
              clinicalNotes: null,
              vitals: {},
              version: 1,
              diagnoses: [],
              prescriptions: [],
              labOrders: [],
            },
          },
        }),
        'GET /api/bff/medications': () => ({
          status: 200,
          body: {
            data: [
              {
                code: 'PARA500',
                name: 'Paracetamol',
                unit: 'mg',
                routes: ['oral'],
                min_single_dose: '250',
                max_single_dose: '1000',
                max_daily_dose: '4000',
              },
            ],
          },
        }),
        'GET /api/bff/lab-tests': () => ({ status: 200, body: { data: [] } }),
        [`POST /api/bff/encounters/${E}/prescriptions`]: () => ({
          status: 422,
          body: { error: { code: 'DAILY_DOSE_EXCEEDED', message: '6000 mg a day exceeds the 4000 mg daily limit for Paracetamol.' } },
        }),
      }),
    );
    renderWithProviders(<Encounter id={E} />, { role: 'doctor' });
    await screen.findByRole('option', { name: 'Paracetamol' });
    await userEvent.selectOptions(screen.getByLabelText(/^Medicine/), 'PARA500');
    expect(screen.getByText(/250–1000 mg; max 4000\/day/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Dose/), '1000');
    await userEvent.clear(screen.getByLabelText(/^Times per day/));
    await userEvent.type(screen.getByLabelText(/^Times per day/), '6');
    await userEvent.click(screen.getByRole('button', { name: /add prescription/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/exceeds the 4000 mg daily limit/);
  });
});

describe('laboratory', () => {
  it('requires the label identifiers and surfaces a specimen mismatch from the server', async () => {
    const O = '44444444-4444-4444-8444-444444444444';
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/lab-orders': () => ({
          status: 200,
          body: {
            data: [
              {
                id: O,
                test_code: 'K',
                test_name: 'Potassium',
                priority: 'urgent',
                status: 'in_progress',
                accession_number: 'ACC500001',
                mrn: 'MRN100002',
                patient_name: 'Ravi Shah',
                patient_id: P,
                date_of_birth: '1975-09-30',
                test_unit: 'mmol/L',
                value: null,
                result_unit: null,
                flag: null,
                ref_low: null,
                ref_high: null,
                ordered_by_name: 'Dr Kavya Rao',
                created_at: '2026-12-02T08:00:00Z',
                resulted_at: null,
              },
            ],
          },
        }),
        'GET /api/bff/lab-tests': () => ({ status: 200, body: { data: [{ code: 'K', unit: 'mmol/L', alt_unit: null }] } }),
        [`POST /api/bff/lab-orders/${O}/result`]: () => ({
          status: 422,
          body: {
            error: {
              code: 'SPECIMEN_MISMATCH',
              message: 'The accession number or MRN does not match this order. The result was NOT saved.',
            },
          },
        }),
      }),
    );
    renderWithProviders(<Worklist />, { role: 'lab_technician' });
    const row = (await screen.findByText('Ravi Shah')).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /enter result/i }));
    await userEvent.click(screen.getByRole('button', { name: /save result/i }));
    expect(await screen.findByText(/Scan or type the accession number/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Accession no/), 'ACC500001');
    await userEvent.type(screen.getByLabelText(/MRN \(label\)/), 'MRN100099');
    await userEvent.type(screen.getByLabelText(/^Value/), '4.2');
    await userEvent.click(screen.getByRole('button', { name: /save result/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/NOT saved/);
  });
});
