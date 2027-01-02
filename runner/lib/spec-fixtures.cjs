// What a saved test imports instead of @playwright/test (qa.mjs): the same, but it also notes which pages the test opened and
// the session it ended with. The run photographs those pages afterwards, so taking pictures cannot disturb the test.
const { randomUUID } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const pw = require('@playwright/test');

const MAX_NOTED = 500;

const test = pw.test.extend({
  context: async ({ context }, use, testInfo) => {
    const urls = new Set();
    context.on('page', (page) => page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && /^https?:/.test(frame.url()) && urls.size < MAX_NOTED) urls.add(frame.url());
    }));
    await use(context);
    // Where a failed test ended, one address per open page, in the order of its failure pictures.
    const open = context.pages().map((p) => p.url());
    if (testInfo.status !== testInfo.expectedStatus && open.length) {
      await testInfo.attach('failure-pages', { contentType: 'application/json', body: JSON.stringify(open) }).catch(() => {});
    }
    if (!urls.size || !process.env.TB_VISITED_DIR) return;
    const state = await context.storageState().catch(() => null); // the test closed its browser itself
    try {
      writeFileSync(join(process.env.TB_VISITED_DIR, `${randomUUID()}.json`),
        JSON.stringify({ device: testInfo.project.name.split('·')[0], urls: [...urls], state }), { mode: 0o600 });
    } catch { /* disk full: the test counts without its pictures */ }
  },
});

module.exports = { ...pw, test, default: test };
Object.defineProperty(module.exports, '__esModule', { value: true });
