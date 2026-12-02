import { expect, test } from '@playwright/test';
import { login, logout, USERS } from './helpers';

test('login page is usable and labelled', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'MediCore' })).toBeVisible();
  await expect(page.getByText('Synthetic data', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByText('Email is required.')).toBeVisible();
});

test('each role lands in its own area and cannot open another', async ({ page }) => {
  for (const [email, other] of [
    [USERS.asha, '/clinic'],
    [USERS.reception, '/patient'],
    [USERS.mehta, '/admin'],
    [USERS.lab, '/billing'],
    [USERS.billing, '/lab'],
    [USERS.admin, '/clinic'],
  ] as const) {
    await login(page, email);
    await page.goto(other);
    await expect(page).toHaveURL(/\/forbidden/);
    await page.goto('/');
    await logout(page);
  }
});

test('protected pages redirect to sign-in', async ({ page }) => {
  await page.goto('/clinic/patients');
  await expect(page).toHaveURL(/\/login/);
});
