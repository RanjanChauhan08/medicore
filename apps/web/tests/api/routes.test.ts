// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST, PUT } from '@/app/api/bff/[...path]/route';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as mfa } from '@/app/api/auth/mfa/route';
import { middleware } from '@/middleware';
import { accessToken } from '../tokens';

const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split('/') }) });
const cookieHeader = (c: Record<string, string>) =>
  Object.entries(c)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
const bffReq = (method: string, path: string, cookies: Record<string, string>, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost:3000/api/bff/${path}`, {
    method,
    headers: { host: 'localhost:3000', cookie: cookieHeader(cookies), ...headers },
    body: method === 'GET' ? undefined : JSON.stringify({ status: 'revoked' }),
  });
const jsonReq = (url: string, body: unknown) =>
  new NextRequest(`http://localhost:3000${url}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => vi.unstubAllGlobals());

describe('sign-in routes', () => {
  it('patient: sets httpOnly cookies and goes to the patient portal', async () => {
    const token = await accessToken({ role: 'patient' });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: { accessToken: token, refreshToken: 'r'.repeat(64), expiresIn: 900 } }), { status: 200 }),
      ),
    );
    const res = await login(jsonReq('/api/auth/login', { email: 'asha.patient@medicore.test', password: 'x' }));
    expect((await res.json()).data.redirectTo).toBe('/patient');
    const cookies = res.headers.getSetCookie().join('\n');
    expect(cookies).toContain('mc_at=');
    expect(cookies).toContain('HttpOnly');
  });

  it('staff: MFA challenge first (no cookie), then the role-specific area', async () => {
    const challenge = {
      mfaRequired: true,
      challengeId: '11111111-1111-4111-8111-111111111111',
      channel: 'sms',
      expiresInSeconds: 300,
      devCode: '123456',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ data: challenge }), { status: 200 })),
    );
    const step1 = await login(jsonReq('/api/auth/login', { email: 'dr.mehta@medicore.test', password: 'x' }));
    expect((await step1.json()).data).toMatchObject({ mfaRequired: true });
    expect(step1.headers.getSetCookie()).toEqual([]);
    for (const [role, area] of [
      ['doctor', '/clinic'],
      ['lab_technician', '/lab'],
      ['hospital_admin', '/admin'],
      ['receptionist', '/reception'],
      ['billing_officer', '/billing'],
    ]) {
      const token = await accessToken({ role });
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ data: { accessToken: token, refreshToken: 'r'.repeat(64), expiresIn: 900 } }), { status: 200 }),
        ),
      );
      const step2 = await mfa(jsonReq('/api/auth/mfa', { challengeId: challenge.challengeId, code: '123456' }));
      expect((await step2.json()).data.redirectTo).toBe(area);
    }
  });

  it('validates input before calling the API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await login(jsonReq('/api/auth/login', { email: 'nope' }))).status).toBe(400);
    expect((await mfa(jsonReq('/api/auth/mfa', { challengeId: 'x', code: '12' }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('BFF proxy', () => {
  it('forwards the bearer token, Idempotency-Key and If-Match; supports PUT', async () => {
    const token = await accessToken();
    const fetchMock = vi.fn(async () => new Response('{"data":{}}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await PUT(
      bffReq(
        'PUT',
        'patients/p1/consents/data_sharing',
        { mc_at: token },
        { origin: 'http://localhost:3000', 'idempotency-key': 'abcdefgh-123', 'if-match': '"2"' },
      ),
      ctx('patients/p1/consents/data_sharing'),
    );
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.test/api/v1/patients/p1/consents/data_sharing');
    expect((init.headers as Headers).get('authorization')).toBe(`Bearer ${token}`);
    expect((init.headers as Headers).get('idempotency-key')).toBe('abcdefgh-123');
    expect((init.headers as Headers).get('if-match')).toBe('"2"');
  });

  it('blocks cross-site writes and API areas the browser never needs', async () => {
    const token = await accessToken();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(
      (await POST(bffReq('POST', 'appointments', { mc_at: token }, { origin: 'https://evil.test' }), ctx('appointments'))).status,
    ).toBe(403);
    expect((await POST(bffReq('POST', 'appointments', { mc_at: token }), ctx('appointments'))).status).toBe(403); // no Origin at all
    expect((await GET(bffReq('GET', 'auth/login', { mc_at: token }), ctx('auth/login'))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 401 when there is no session and 503 when the API is down', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 })),
    );
    expect((await GET(bffReq('GET', 'appointments', {}), ctx('appointments'))).status).toBe(401);
    const token = await accessToken();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('fetch failed'))),
    );
    const down = await GET(bffReq('GET', 'appointments', { mc_at: token }), ctx('appointments'));
    expect(down.status).toBe(503);
    expect((await down.json()).error.code).toBe('API_UNAVAILABLE');
  });
});

describe('middleware routes each role to its own area', () => {
  const at = async (path: string, role?: string) =>
    middleware(
      new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: role ? `mc_at=${await accessToken({ role })}` : '' } }),
    );
  it.each([
    ['/patient', undefined, 'http://localhost:3000/login'],
    ['/clinic', 'patient', 'http://localhost:3000/forbidden'],
    ['/patient/record', 'doctor', 'http://localhost:3000/forbidden'],
    ['/admin', 'receptionist', 'http://localhost:3000/forbidden'],
    ['/lab', 'nurse', 'http://localhost:3000/forbidden'],
    ['/billing', 'hospital_admin', 'http://localhost:3000/forbidden'],
    ['/login', 'lab_technician', 'http://localhost:3000/lab'],
    ['/clinic/patients', 'nurse', null],
    ['/reception/waitlist', 'receptionist', null],
  ])('%s as %s', async (path, role, location) => {
    expect((await at(path, role)).headers.get('location')).toBe(location);
  });
});
