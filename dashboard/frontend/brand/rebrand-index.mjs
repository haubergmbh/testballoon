// Patches the baked trace-viewer index.html for the TestBalloon QA rebrand (run at image build).
// Uses node (present in the build stage) instead of sed — the Alpine BusyBox sed choked on the
// newline/quotes in the injected <script> tag. Idempotent: skips if already patched.
import { readFileSync, writeFileSync } from 'node:fs'

const file = process.argv[2] || 'index.html'
let html = readFileSync(file, 'utf8')

html = html.replace('<title>Playwright Trace Viewer</title>', '<title>TestBalloon QA</title>')
if (!html.includes('./tb-brand.js')) {
  html = html.replace('</head>', '    <script type="module" src="./tb-brand.js"></script>\n  </head>')
}

writeFileSync(file, html)
console.log('rebranded', file)
