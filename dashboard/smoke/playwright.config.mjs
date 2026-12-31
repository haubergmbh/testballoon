// Minimal Playwright config for the dashboard frontend smoke (chromium, headless). The static+API-stub
// server (serve.py) is started by the CI step / locally before `npx playwright test`.
export default {
  testDir: '.',
  testMatch: '**/*.spec.mjs',
  // The stub server keeps no state between tests, so they run side by side.
  fullyParallel: true,
  workers: 2,
  timeout: 30000,
  expect: { timeout: 5000 },
  reporter: 'list',
  use: {
    headless: true,
    baseURL: 'http://127.0.0.1:8099',
  },
}
