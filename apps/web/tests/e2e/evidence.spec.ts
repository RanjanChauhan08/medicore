/** Screenshots of every role's main screens for the submission (run with EVIDENCE=1). */
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { login, logout, USERS } from './helpers';

test.skip(!process.env.EVIDENCE, 'set EVIDENCE=1 to capture screenshots');
const out = (name: string) => path.resolve(__dirname, '../../../../evidence/screenshots', `${name}.png`);

const SHOTS: [string, string, string][] = [
  [USERS.asha, '/patient', '01-patient-overview'],
  [USERS.asha, '/patient/appointments', '02-patient-appointments'],
  [USERS.asha, '/patient/record', '03-patient-record'],
  [USERS.asha, '/patient/consents', '04-patient-consents-access-log'],
  [USERS.reception, '/reception', '05-reception-day'],
  [USERS.reception, '/reception/patients', '06-reception-patients'],
  [USERS.reception, '/reception/waitlist', '07-reception-waitlist'],
  [USERS.mehta, '/clinic', '08-doctor-schedule'],
  [USERS.rao, '/clinic/labs', '10-doctor-lab-review'],
  [USERS.lab, '/lab', '11-lab-worklist'],
  [USERS.billing, '/billing', '12-billing-invoices'],
  [USERS.admin, '/admin', '13-admin-reports'],
  [USERS.admin, '/admin/security', '14-admin-security'],
  [USERS.admin, '/admin/audit', '15-admin-audit'],
  [USERS.admin, '/admin/operations', '16-admin-operations'],
];

test('capture screens', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/login');
  await page.screenshot({ path: out('00-login'), fullPage: true });
  let current = '';
  for (const [user, url, name] of SHOTS) {
    if (user !== current) {
      if (current) await logout(page);
      await login(page, user);
      current = user;
    }
    await page.goto(url);
    // Pages poll for updates, so "network idle" never comes; wait for the loading states to finish instead.
    await expect(page.getByRole('status').filter({ hasText: 'Loading…' })).toHaveCount(0, { timeout: 15_000 });
    await page.waitForTimeout(700);
    await page.screenshot({ path: out(name), fullPage: true });
  }
  await logout(page);
  // A doctor outside the care team: the record is hidden and break-glass is offered.
  await login(page, USERS.mehta);
  await page.goto('/clinic/patients');
  await page.screenshot({ path: out('09-doctor-my-patients'), fullPage: true });
});
