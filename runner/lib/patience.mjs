// A website in maintenance or in the middle of an update comes back by itself, so a run waits for it instead of failing on every page.
const WAIT_MS = 15_000

// The most a run waits in total. Its parts share one of these.
export const newPatience = (ms = 180_000, wait = WAIT_MS) => ({ ms, wait })

// Opens the page. After a server error: is the start page fine, only this page is broken and gets a second try. Otherwise wait for the website.
export async function gotoPatiently(page, url, { home, patience, deadline, stop = null, log = () => {} }) {
  const go = () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  const down = async () => ((await page.request.get(home, { timeout: 30_000 }).catch(() => null))?.status() ?? 599) >= 500
  let resp = await go()
  if (!(resp?.status() >= 500)) return resp
  while (await down()) {
    if (stop?.stopped || patience.ms < patience.wait || Date.now() + patience.wait >= deadline) return resp
    log(`the website answers with ${resp.status()}, waiting for it`)
    patience.ms -= patience.wait
    await Promise.race([
      new Promise((resolve) => {
        setTimeout(resolve, patience.wait)
      }),
      ...(stop ? [stop.now] : []),
    ])
  }
  return go()
}
