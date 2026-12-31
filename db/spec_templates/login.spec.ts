import { test, expect } from '@playwright/test';

// Login: '{{username}}' and '{{password}}' are placeholders that the run fills from the stored access data.
// Until then replace them by hand. Adjust the path, the labels and what shows a successful login.
const PATH = '/login';
const USER_LABEL = /user|e-mail|email|benutzer/i;
const PASSWORD_LABEL = /password|passwort|kennwort/i;
const SUBMIT = /log ?in|sign in|anmelden/i;
const LOGGED_IN = /log ?out|sign out|abmelden|my account|mein konto/i;

test('user can log in', async ({ page }) => {
  await page.goto(PATH);
  await page.getByLabel(USER_LABEL).first().fill('{{username}}');
  await page.getByLabel(PASSWORD_LABEL).first().fill('{{password}}');
  await page.getByRole('button', { name: SUBMIT }).first().click();
  await expect(page.getByText(LOGGED_IN).first()).toBeVisible();
});
