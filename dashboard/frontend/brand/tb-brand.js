// TestBalloon QA rebrand overlay for the embedded Playwright trace viewer.
//
// The trace viewer is Playwright's open-source viewer (Apache-2.0), baked into the image at build.
// Its license and notices stay with it (see brand/NOTICE). This is an OVERLAY (no minified-bundle patching): the logo
// <img> already resolves to playwright-logo.svg, which the image build replaced with the TestBalloon
// mark; here we only rewrite the visible "Playwright" wordmark/landing strings to "TestBalloon QA".
//
// Rewrites are WHITELISTED to header/landing phrases so trace *content* (metadata, action logs,
// user-agent, tool versions) is never touched.
;(function () {
  const BRAND = 'TestBalloon QA'
  const RULES = [
    [/^\s*Playwright\s*$/, BRAND], // the .product header wordmark
    [/Loading Playwright Trace/g, 'Loading TestBalloon QA Trace'],
    [/Drop Playwright Trace to load/g, 'Drop TestBalloon QA Trace to load'],
    [/Playwright Trace Viewer/g, 'TestBalloon QA Trace Viewer'],
    [/Release to analyse the Playwright Trace/g, 'Release to analyse the TestBalloon QA Trace'],
  ]

  function rewrite() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n
    while ((n = walker.nextNode())) {
      const v = n.nodeValue
      if (!v || v.indexOf('Playwright') === -1) continue
      let out = v
      for (const [re, to] of RULES) out = out.replace(re, to)
      if (out !== v) n.nodeValue = out
    }
    document.querySelectorAll('img[alt*="Playwright"]').forEach((img) => {
      img.alt = img.alt.replace(/Playwright/g, BRAND)
    })
  }

  function run() {
    if (document.body) rewrite()
  }
  run()
  document.addEventListener('DOMContentLoaded', run)
  // The workbench mounts asynchronously (React) and re-renders (loading → loaded); keep rewriting.
  const mo = new MutationObserver(run)
  mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
})()
