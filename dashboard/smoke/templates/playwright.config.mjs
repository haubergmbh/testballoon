// Runs the built-in test templates (db/spec_templates) against the fixture site (site.py, port 8765).
export default {
  testDir: './specs', // copied from db/spec_templates so @playwright/test resolves here
  testMatch: '**/*.spec.ts',
  timeout: 30000,
  reporter: 'list',
  use: { headless: true, baseURL: 'http://127.0.0.1:8765' },
}
