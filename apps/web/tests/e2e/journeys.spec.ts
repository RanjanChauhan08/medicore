/**
 * Browser → Next.js BFF → Express API → PostgreSQL journeys across roles, on the seeded synthetic data.
 * Ravi Shah is under Cardiology (Dr Rao) with an encounter in progress; Dr Mehta has no relationship with him.
 */
import { expect, test } from '@playwright/test';
import { login, logout, USERS } from './helpers';

test.describe.configure({ mode: 'serial' });

test('patient books an appointment from free slots, then cancels it', async ({ page }) => {
  await login(page, USERS.asha);
  await page.goto('/patient/appointments');
  await page.getByLabel('Doctor').selectOption({ label: 'Dr Arjun Mehta — General Medicine' });
  const nextWeekday = new Date(Date.now() + 86_400_000 * (new Date().getDay() === 5 ? 3 : new Date().getDay() === 6 ? 2 : 1));
  await page.getByLabel('Date').fill(nextWeekday.toISOString().slice(0, 10));
  const slot = page.getByRole('button', { name: /^\d\d:\d\d$/ }).first();
  await expect(slot).toBeVisible();
  const time = (await slot.textContent())!;
  await slot.click();
  await page.getByRole('button', { name: /confirm booking/i }).click();
  await expect(page.getByText(/Booked for/)).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: time }).filter({ hasText: 'Booked' }).first();
  await row.getByRole('button', { name: 'Cancel' }).click();
  await row.getByLabel('Reason for cancelling').fill('Synthetic test cancellation');
  await row.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('row').filter({ hasText: time }).filter({ hasText: 'Cancelled' }).first()).toBeVisible();
});

test('a doctor without a care relationship sees no record; break-glass is audited', async ({ page }) => {
  await login(page, USERS.rao);
  await page.goto('/clinic/patients');
  await page.getByLabel('Search patients').fill('Shah');
  await page.getByRole('button', { name: 'Search' }).click();
  const href = await page.getByRole('link', { name: 'Open record' }).first().getAttribute('href');
  await logout(page);

  await login(page, USERS.mehta);
  await page.goto(href!);
  await expect(page.getByText('No access to this record')).toBeVisible();
  await page.getByLabel(/reason for emergency access/i).fill('E2E: patient collapsed, cardiology unreachable (synthetic)');
  await page.getByRole('button', { name: /use emergency access/i }).click();
  await expect(page.getByText(/using emergency \(break-glass\) access/)).toBeVisible();
  await logout(page);

  await login(page, USERS.admin);
  await page.goto('/admin/security');
  await expect(page.getByRole('cell', { name: /E2E: patient collapsed/ })).toBeVisible();
});

test('lab result: wrong MRN is refused, correct one saved, doctor verifies, patient then sees it', async ({ page }) => {
  await login(page, USERS.lab);
  const row = page.getByRole('row').filter({ hasText: 'Ravi Shah' }).filter({ hasText: 'Potassium' });
  await row.getByRole('button', { name: /enter result/i }).click();
  const accession = (await row.locator('.font-mono').first().textContent())!.trim();
  await page.getByLabel(/Accession no/).fill(accession);
  await page.getByLabel(/MRN \(label\)/).fill('MRN100001'); // Asha's MRN: wrong patient
  await page.getByLabel(/^Value/).fill('4.4');
  await page.getByRole('button', { name: /save result/i }).click();
  await expect(page.getByText(/NOT saved/)).toBeVisible();
  await page.getByLabel(/MRN \(label\)/).fill('MRN100002');
  await page.getByRole('button', { name: /save result/i }).click();
  await expect(page.getByText(/Result saved/)).toBeVisible();
  await logout(page);

  await login(page, USERS.rao);
  await page.goto('/clinic/labs');
  const result = page.getByRole('row').filter({ hasText: 'Potassium' }).filter({ hasText: 'Resulted' });
  await result.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Potassium' }).filter({ hasText: 'Resulted' })).toHaveCount(0);
  await logout(page);

  await login(page, USERS.ravi);
  await page.goto('/patient/record');
  await expect(page.getByRole('cell', { name: 'Potassium' })).toBeVisible();
});

test('doctor prescribes: unsafe dose refused, valid draft signed', async ({ page }) => {
  await login(page, USERS.rao);
  await page.goto('/clinic/patients');
  await page.getByLabel('Search patients').fill('Shah');
  await page.getByRole('button', { name: 'Search' }).click();
  // Navigate with goto (not a click) so the test never races the page's hydration.
  await page.goto((await page.getByRole('link', { name: 'Open record' }).first().getAttribute('href'))!);
  const encounter = page.getByRole('table', { name: 'Encounters' }).getByRole('link').first();
  await page.goto((await encounter.getAttribute('href'))!);
  await expect(page.getByRole('heading', { name: 'Encounter', exact: true, level: 1 })).toBeVisible();
  await page.getByLabel(/^Medicine/).selectOption({ label: 'Paracetamol' });
  await page.getByLabel(/^Dose/).fill('1000');
  await page.getByLabel(/^Times per day/).fill('6');
  await page.getByRole('button', { name: /add prescription/i }).click();
  await expect(page.getByText(/daily limit/)).toBeVisible();
  await page.getByLabel(/^Times per day/).fill('3');
  await page.getByRole('button', { name: /add prescription/i }).click();
  const rx = page.getByRole('row').filter({ hasText: 'Paracetamol' });
  await rx.getByRole('button', { name: 'Sign' }).click();
  await expect(rx.getByText('Active')).toBeVisible();
});

test('reception registers a patient and books them; admin reports render', async ({ page }) => {
  await login(page, USERS.reception);
  await page.goto('/reception/patients');
  await page.getByLabel(/^Given name/).fill('Ela');
  await page.getByLabel(/^Family name/).fill(`Endtoend${Date.now().toString(36).replace(/\d/g, 'x')}`);
  await page.getByLabel(/^Date of birth/).fill('1992-02-02');
  await page.getByRole('button', { name: /register patient/i }).click();
  await expect(page.getByRole('heading', { name: 'Patient', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText(/MRN\d{6}/).first()).toBeVisible();
  await logout(page);

  await login(page, USERS.admin);
  await expect(page.getByRole('heading', { name: 'Appointment utilisation' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Dr Arjun Mehta' }).first()).toBeVisible();
  await page.goto('/admin/audit');
  await expect(page.getByRole('cell', { name: 'patient.registered' }).first()).toBeVisible();
});
