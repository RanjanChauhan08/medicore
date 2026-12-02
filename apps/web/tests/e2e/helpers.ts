import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'Password123!';
export const USERS = {
  asha: 'asha.patient@medicore.test',
  ravi: 'ravi.patient@medicore.test',
  reception: 'reception@medicore.test',
  mehta: 'dr.mehta@medicore.test',
  rao: 'dr.rao@medicore.test',
  nurse: 'nurse.thomas@medicore.test',
  lab: 'lab@medicore.test',
  billing: 'billing@medicore.test',
  admin: 'admin@medicore.test',
};
const AREA: Record<string, RegExp> = {
  [USERS.asha]: /\/patient$/,
  [USERS.ravi]: /\/patient$/,
  [USERS.reception]: /\/reception$/,
  [USERS.mehta]: /\/clinic$/,
  [USERS.rao]: /\/clinic$/,
  [USERS.nurse]: /\/clinic$/,
  [USERS.lab]: /\/lab$/,
  [USERS.billing]: /\/billing$/,
  [USERS.admin]: /\/admin$/,
};

/** Signs in; for staff, reads the demo one-time code from the screen and completes MFA. */
export async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  if (!email.includes('.patient@')) {
    const code = page.getByTestId('dev-code');
    await expect(code).toBeVisible();
    await page.getByRole('textbox', { name: /verification code/i }).fill((await code.textContent())!.trim());
    await page.getByRole('button', { name: /verify/i }).click();
  }
  await expect(page).toHaveURL(AREA[email]!);
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Answers the "Confirm it's you" dialog if it appears. */
export async function confirmPasswordIfAsked(page: Page) {
  const dialog = page.getByRole('dialog', { name: /confirm it/i });
  if (await dialog.isVisible({ timeout: 1_500 }).catch(() => false)) {
    await dialog.getByLabel(/password/i).fill(PASSWORD);
    await dialog.getByRole('button', { name: /confirm/i }).click();
  }
}
