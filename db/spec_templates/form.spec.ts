import { test, expect } from '@playwright/test';

// Submit a form: adjust the path, the field labels, the values, the button and the confirmation text.
const PATH = '/contact';
const FIELDS: Record<string, string> = {
  'Name': 'TestBalloon',
  'E-Mail': 'test@example.com',
  'Message': 'Automated test message from TestBalloon.',
};
const SUBMIT = /send|submit|senden|absenden/i;
const CONFIRMATION = /thank|danke|sent|gesendet/i;

test('form can be submitted', async ({ page }) => {
  await page.goto(PATH);
  for (const [label, value] of Object.entries(FIELDS)) {
    await page.getByLabel(label, { exact: false }).first().fill(value);
  }
  await page.getByRole('button', { name: SUBMIT }).first().click();
  await expect(page.getByText(CONFIRMATION).first()).toBeVisible();
});
