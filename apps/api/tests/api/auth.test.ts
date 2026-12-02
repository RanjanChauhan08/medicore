/** Secure sessions: MFA for staff, lockout, refresh-token rotation with reuse detection, logout. */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { api, ASHA, bearer, MEERA, PASSWORD, RECEPTION, userId } from '../helpers.js';

const login = (email: string, password = PASSWORD) => api().post('/api/v1/auth/login').send({ email, password });

describe('sign-in', () => {
  it('staff must complete MFA; patients sign in with a password', async () => {
    const staff = await login(RECEPTION);
    expect(staff.body.data).toMatchObject({ mfaRequired: true, channel: 'sms' });
    expect(staff.body.data.accessToken).toBeUndefined();
    const wrong = await api()
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeId: staff.body.data.challengeId, code: '000000' === staff.body.data.devCode ? '111111' : '000000' });
    expect(wrong.status).toBe(401);
    const ok = await api()
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeId: staff.body.data.challengeId, code: staff.body.data.devCode });
    expect(ok.status).toBe(200);
    expect(ok.body.data.user.role).toBe('receptionist');
    const replay = await api()
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeId: staff.body.data.challengeId, code: staff.body.data.devCode });
    expect(replay.body.error.code).toBe('MFA_ALREADY_USED');
    const patient = await login(ASHA);
    expect(patient.body.data.accessToken).toBeTruthy();
    expect(patient.body.data.user.role).toBe('patient');
  });

  it('gives the same answer for unknown emails and wrong passwords, and locks after 5 failures', async () => {
    const unknown = await login('nobody@medicore.test');
    const wrong = await login(MEERA, 'wrong-password');
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    for (let i = 0; i < 4; i++) await login(MEERA, 'wrong-password');
    const locked = await login(MEERA);
    expect(locked.status).toBe(423);
    await pool.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [await userId(MEERA)]);
  });

  it('validates the request body', async () => {
    const res = await api().post('/api/v1/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields)).toEqual(expect.arrayContaining(['email', 'password']));
  });
});

describe('sessions', () => {
  it('rotates refresh tokens and revokes the session when an old one is reused', async () => {
    const first = await login(ASHA);
    const r1 = await api().post('/api/v1/auth/refresh').send({ refreshToken: first.body.data.refreshToken });
    expect(r1.status).toBe(200);
    await pool.query(`UPDATE refresh_tokens SET rotated_at = now() - interval '1 minute' WHERE rotated_at IS NOT NULL`);
    const reuse = await api().post('/api/v1/auth/refresh').send({ refreshToken: first.body.data.refreshToken });
    expect(reuse.body.error.code).toBe('TOKEN_REUSED');
    const after = await api().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.data.refreshToken });
    expect(after.body.error.code).toBe('SESSION_REVOKED');
    const audit = await pool.query(`SELECT 1 FROM audit_events WHERE action = 'auth.refresh_token_reuse_detected'`);
    expect(audit.rowCount).toBeGreaterThan(0);
  });

  it('logout ends the session immediately and requests without a token are refused', async () => {
    const s = await login(ASHA);
    const auth = { Authorization: `Bearer ${s.body.data.accessToken}` };
    expect((await api().get('/api/v1/me/profile').set(auth)).status).toBe(200);
    await api().post('/api/v1/auth/logout').set(auth).send({});
    expect((await api().get('/api/v1/me/profile').set(auth)).body.error.code).toBe('SESSION_REVOKED');
    expect((await api().get('/api/v1/me/profile')).status).toBe(401);
    expect((await api().get('/api/v1/me/profile').set({ Authorization: 'Bearer forged.token.value' })).body.error.code).toBe(
      'TOKEN_INVALID',
    );
  });

  it('the profile says who the user is and, for patients, which record is theirs', async () => {
    const res = await api()
      .get('/api/v1/me/profile')
      .set(await bearer(ASHA));
    expect(res.body.data).toMatchObject({ role: 'patient', mrn: expect.stringMatching(/^MRN/) });
    expect(res.body.data.password_hash).toBeUndefined();
  });
});
