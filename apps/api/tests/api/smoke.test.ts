import { describe, expect, it } from 'vitest';
import { api, bearer, ASHA, DR_MEHTA, RECEPTION, LAB, ADMIN, BILLING, NURSE } from '../helpers.js';

describe('smoke', () => {
  it('every demo role can sign in', async () => {
    for (const e of [ASHA, DR_MEHTA, RECEPTION, LAB, ADMIN, BILLING, NURSE]) {
      const r = await api()
        .get('/api/v1/me/profile')
        .set(await bearer(e));
      expect(r.status).toBe(200);
    }
  });
});
