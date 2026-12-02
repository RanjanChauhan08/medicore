import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Audit, SecurityView } from '@/components/admin/Audit';
import { Operations } from '@/components/admin/Operations';
import { Reports } from '@/components/admin/Reports';
import { Users } from '@/components/admin/Users';
import { InvoiceDetail, InvoiceList } from '@/components/billing/Invoices';
import { Schedule } from '@/components/clinic/Schedule';
import { AppointmentDay } from '@/components/reception/Today';
import { Waitlist } from '@/components/reception/Waitlist';
import { renderWithProviders, routeFetch } from '../utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/' }));
beforeEach(() => vi.unstubAllGlobals());

const appt = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  patientId: 'p1',
  patientName: 'Asha Kapoor',
  mrn: 'MRN100001',
  providerId: 'd1',
  providerName: 'Dr Arjun Mehta',
  departmentName: 'General Medicine',
  startsAt: new Date(Date.now() + 3_600_000).toISOString(),
  endsAt: new Date(Date.now() + 4_500_000).toISOString(),
  timezone: 'Asia/Kolkata',
  localTime: 'Tue 8 Dec 2026, 10:30 (GMT+5:30)',
  type: 'consultation',
  reason: 'Follow-up',
  status: 'booked',
  cancelReason: null,
  ...over,
});

describe('front desk and clinic schedules', () => {
  it('reception checks a patient in; the list refreshes from the API', async () => {
    let status = 'booked';
    const fetchMock = routeFetch({
      'GET /api/bff/appointments': () => ({ status: 200, body: { data: [appt({ status })] } }),
      'POST /api/bff/appointments/a1/check-in': () => ((status = 'checked_in'), { status: 200, body: { data: appt({ status }) } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<AppointmentDay />, { role: 'receptionist' });
    await userEvent.click(await screen.findByRole('button', { name: 'Check in' }));
    expect(await screen.findByText('Checked in')).toBeInTheDocument();
  });

  it('doctors start the visit only for checked-in patients; nurses do not get the button', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({ 'GET /api/bff/appointments': () => ({ status: 200, body: { data: [appt({ status: 'checked_in' })] } }) }),
    );
    const { unmount } = renderWithProviders(<Schedule />, { role: 'doctor' });
    expect(await screen.findByRole('button', { name: 'Start visit' })).toBeInTheDocument();
    unmount();
    renderWithProviders(<Schedule />, { role: 'nurse' });
    await screen.findByText('Asha Kapoor');
    expect(screen.queryByRole('button', { name: 'Start visit' })).not.toBeInTheDocument();
  });

  it('shows offered waiting-list slots with an accept action', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/waitlist': () => ({
          status: 200,
          body: {
            data: [
              {
                id: 'w1',
                patient_name: 'Ravi Shah',
                mrn: 'MRN100002',
                department_name: 'Cardiology',
                earliest_date: '2026-12-08',
                latest_date: '2026-12-20',
                status: 'offered',
                offered_starts_at: '2026-12-09T05:00:00Z',
                offer_expires_at: '2026-12-02T18:00:00Z',
                offered_provider_name: 'Dr Kavya Rao',
              },
            ],
          },
        }),
        'GET /api/bff/departments': () => ({ status: 200, body: { data: [] } }),
        'GET /api/bff/patients': () => ({ status: 200, body: { data: [] } }),
      }),
    );
    renderWithProviders(<Waitlist />, { role: 'receptionist' });
    expect(await screen.findByText(/with Dr Kavya Rao/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept offer' })).toBeInTheDocument();
  });
});

describe('billing', () => {
  const invoice = {
    id: 'i1',
    invoiceNumber: 'INV-001001',
    patientId: 'p1',
    patientName: 'Asha Kapoor',
    mrn: 'MRN100001',
    status: 'issued',
    total: '1500.00',
    paid: '0.00',
    outstanding: '1500.00',
    currency: 'INR',
    issuedAt: '2026-12-01T10:00:00Z',
    dueDate: '2026-12-31',
    lines: [{ id: 1, service_code: 'CONS-GEN', description: 'General consultation', quantity: 1, unitPrice: '800.00', amount: '800.00' }],
    payments: [],
  };

  it('lists invoices and records a payment with an Idempotency-Key, showing overpayment errors', async () => {
    const fetchMock = routeFetch({
      'GET /api/bff/invoices': () => ({ status: 200, body: { data: [invoice] } }),
      'GET /api/bff/invoices/i1': () => ({ status: 200, body: { data: invoice } }),
      'POST /api/bff/invoices/i1/payments': () => ({
        status: 422,
        body: { error: { code: 'OVERPAYMENT', message: 'The amount is more than the 1500.00 outstanding.' } },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = renderWithProviders(<InvoiceList />, { role: 'billing_officer' });
    expect(await screen.findByText('INV-001001')).toBeInTheDocument();
    unmount();
    renderWithProviders(<InvoiceDetail id="i1" />, { role: 'billing_officer' });
    await userEvent.type(await screen.findByLabelText(/Amount/), '2000');
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(await screen.findByText(/more than the 1500.00 outstanding/)).toBeInTheDocument();
    const post = fetchMock.calls.find((c) => c.key === 'POST /api/bff/invoices/i1/payments')!;
    expect(JSON.parse(String(post.init!.body))).toEqual({ amountMinor: 200000, method: 'cash_simulated' });
    expect(new Headers(post.init!.headers).get('Idempotency-Key')).toBeTruthy();
  });
});

describe('administration', () => {
  it('renders reports with accessible bars and suppressed small counts', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/reports/utilization': () => ({
          status: 200,
          body: {
            data: {
              providers: [
                {
                  providerId: 'd1',
                  providerName: 'Dr Arjun Mehta',
                  department: 'GEN',
                  appointments: 10,
                  bookedMinutes: 150,
                  availableMinutes: 600,
                  utilization: 0.25,
                  cancellationRate: 0.1,
                  noShowRate: null,
                },
              ],
              disclaimer: 'x',
            },
          },
        }),
        'GET /api/bff/reports/wait-times': () => ({
          status: 200,
          body: { data: { departments: [], overall: { visits: 0, medianWaitMinutes: null, p90WaitMinutes: null }, excludedVisits: 2 } },
        }),
        'GET /api/bff/reports/lab-turnaround': () => ({
          status: 503,
          body: { error: { code: 'ANALYTICS_UNAVAILABLE', message: 'The analytics service is unavailable.' } },
        }),
        'GET /api/bff/reports/population': () => ({
          status: 200,
          body: { data: { patients: 7, ageSex: [{ ageBand: '65+', male: '<5' }], cities: [], privacy: 'Counts below 5 are suppressed.' } },
        }),
      }),
    );
    renderWithProviders(<Reports />, { role: 'hospital_admin' });
    expect(await screen.findByText('25%')).toBeInTheDocument();
    expect(screen.getByText('<5')).toBeInTheDocument();
    expect(await screen.findByText(/analytics service is unavailable/)).toBeInTheDocument(); // one report failing does not break the page
    expect(screen.getByText(/2 with missing timings excluded/)).toBeInTheDocument();
  });

  it('creates staff (temporary password shown once) and asks for the password before a sensitive change', async () => {
    let reauthed = false;
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/admin/users': () => ({
          status: 200,
          body: {
            data: [
              {
                id: 'u1',
                email: 'nurse.das@medicore.test',
                name: 'Rohan Das',
                role: 'nurse',
                disabled_at: null,
                department_name: 'Cardiology',
              },
            ],
          },
        }),
        'GET /api/bff/departments': () => ({ status: 200, body: { data: [] } }),
        'POST /api/bff/admin/users': () => ({ status: 201, body: { data: { id: 'u2', temporaryPassword: 'Tmp-abc123def9a' } } }),
        'POST /api/bff/auth/reauth': () => ((reauthed = true), { status: 200, body: { data: {} } }),
        'PATCH /api/bff/admin/users/u1': () =>
          reauthed
            ? { status: 200, body: { data: {} } }
            : { status: 403, body: { error: { code: 'REAUTH_REQUIRED', message: 'Please confirm your password to continue.' } } },
      }),
    );
    renderWithProviders(<Users />, { role: 'hospital_admin' });
    await userEvent.type(screen.getByLabelText('Name'), 'New Nurse');
    await userEvent.type(screen.getByLabelText('Email'), 'new.nurse@medicore.test');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Tmp-abc123def9a')).toBeInTheDocument();
    const row = (await screen.findByText('Rohan Das')).closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Disable' }));
    await userEvent.click(within(row).getByRole('button', { name: 'Confirm' }));
    const dialog = await screen.findByRole('dialog', { name: /confirm it/i });
    await userEvent.type(within(dialog).getByLabelText('Password'), 'Password123!');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(reauthed).toBe(true));
  });

  it('shows the audit trail, security signals and job health', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/admin/audit': () => ({
          status: 200,
          body: {
            data: [
              {
                id: 1,
                created_at: '2026-12-02T10:00:00Z',
                action: 'record.break_glass',
                entity_type: 'care_team_member',
                entity_id: 'x',
                actor_name: 'Dr Arjun Mehta',
                actor_role: 'doctor',
                request_id: 'req-12345678',
              },
            ],
            page: { nextCursor: null },
          },
        }),
        'GET /api/bff/admin/security/summary': () => ({
          status: 200,
          body: {
            data: {
              deniedByActor: [
                {
                  actor_id: 'n1',
                  actor_name: 'Anita Thomas',
                  actor_role: 'nurse',
                  denied: 6,
                  distinct_patients: 1,
                  last_at: '2026-12-02T10:00:00Z',
                  suspicious: true,
                },
              ],
              breakGlass: [],
            },
          },
        }),
        'GET /api/bff/admin/access-log': () => ({ status: 200, body: { data: [], page: { nextCursor: null } } }),
        'GET /api/bff/admin/jobs/failed': () => ({
          status: 200,
          body: {
            data: [
              {
                id: 'f1',
                queue: 'notifications',
                job_name: 'send',
                error: 'SMTP timeout',
                attempts: 5,
                failed_at: '2026-12-02T10:00:00Z',
                retried_at: null,
              },
            ],
          },
        }),
        'GET /api/bff/admin/notifications': () => ({
          status: 200,
          body: { data: { delayThresholdSeconds: 300, summary: [], delayed: [], outboxBacklog: 0 } },
        }),
        'GET /api/bff/fhir/exchanges': () => ({
          status: 200,
          body: {
            data: {
              server: 'http://fhir-mock:8090/fhir',
              exchanges: [
                {
                  id: 'x1',
                  direction: 'export',
                  status: 'blocked',
                  summary: {},
                  error: 'Consent to data sharing was revoked',
                  remote_ref: null,
                  mrn: 'MRN100001',
                  created_at: '2026-12-02T10:00:00Z',
                  requested_by_name: 'Dr Arjun Mehta',
                },
              ],
            },
          },
        }),
      }),
    );
    const a = renderWithProviders(<Audit />, { role: 'hospital_admin' });
    expect(await screen.findByText('record.break_glass')).toBeInTheDocument();
    a.unmount();
    const s = renderWithProviders(<SecurityView />, { role: 'hospital_admin' });
    expect(await screen.findByText('Anita Thomas')).toBeInTheDocument();
    s.unmount();
    renderWithProviders(<Operations />, { role: 'hospital_admin' });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('Consent to data sharing was revoked')).toBeInTheDocument();
  });
});
