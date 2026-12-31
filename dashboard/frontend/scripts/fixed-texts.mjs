// Finds texts fixed in the code instead of the language pack. Usage: node scripts/fixed-texts.mjs <folder> …
// Checked: text between tags, attributes and properties people read, and objects with a text per language.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseAst } from 'vite'

const READ = new Set([
  'title',
  'placeholder',
  'alt',
  'label',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'data-search',
  'text',
  'hint',
  'caption',
  'message',
])
// The same in every language: names, units, file types, technical terms.
const SAME = [
  'TestBalloon',
  'Enterprise',
  'Dashboard',
  'Microsoft',
  'Keycloak',
  'Acme Corp',
  'CSV',
  'PDF',
  'URL',
  'CWE',
  'OWASP',
  'CVSS',
  'ms',
  'dev',
  'db',
  'rec',
  'hz',
  'client',
  'recorder',
]
// Texts a license asks for in these words.
const EXACT = new Set(['IP Geolocation by DB-IP'])
const CODE = /https?:\/\/|^\/|\.example\.com|^(docker|\.\/testballoon\.sh) |^import \{|\/healthz/
const SKIP = /node_modules|\.gen\.js$|\.test\.|(^|[\\/])(smoke|test)[\\/]/

const isText = (s) =>
  !EXACT.has(s.trim()) && !CODE.test(s.trim()) && /\p{L}{2,}/u.test(SAME.reduce((rest, word) => rest.replaceAll(new RegExp(`\\b${word}\\b`, 'g'), ''), s))

// Every string an expression can become; values that are only computed do not count.
function strings(n) {
  if (!n) return []
  if (n.type === 'Literal') return typeof n.value === 'string' ? [n.value] : []
  if (n.type === 'TemplateLiteral') return n.quasis.map((q) => q.value.cooked)
  if (n.type === 'ConditionalExpression') return [...strings(n.consequent), ...strings(n.alternate)]
  if (n.type === 'LogicalExpression' || (n.type === 'BinaryExpression' && n.operator === '+')) return [...strings(n.left), ...strings(n.right)]
  return []
}

export function fixedTexts(code) {
  const found = []
  const add = (node, texts) => texts.filter(isText).forEach((text) => found.push({ line: code.slice(0, node.start).split('\n').length, text: text.trim() }))
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object') return undefined
    if (n.type === 'JSXText') add(n, [n.value])
    if (n.type === 'JSXElement' || n.type === 'JSXFragment')
      n.children.filter((c) => c.type === 'JSXExpressionContainer').forEach((c) => add(c, strings(c.expression)))
    if (n.type === 'JSXAttribute' && READ.has(n.name.name)) add(n, strings(n.value?.type === 'JSXExpressionContainer' ? n.value.expression : n.value))
    if (n.type === 'Property') {
      const key = n.key.name ?? n.key.value
      // Lower case values are keys of the pack or columns of a file.
      if (READ.has(key))
        add(
          n,
          strings(n.value).filter((s) => /^\p{Lu}/u.test(s)),
        )
      if (key === 'de' && ['Literal', 'TemplateLiteral', 'ArrayExpression'].includes(n.value.type))
        found.push({ line: code.slice(0, n.start).split('\n').length, text: '{ de: … }' })
    }
    if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator) && [n.left, n.right].some((x) => x.value === 'de'))
      found.push({ line: code.slice(0, n.start).split('\n').length, text: "compared with 'de'" })
    return Object.values(n).forEach(walk)
  }
  walk(parseAst(code, { lang: 'jsx', sourceType: 'module' }))
  return found
}

export function scan(folder) {
  return readdirSync(folder, { recursive: true })
    .filter((f) => /\.jsx?$/.test(f) && !SKIP.test(f))
    .flatMap((f) => fixedTexts(readFileSync(join(folder, f), 'utf8')).map(({ line, text }) => ({ file: f, line, text })))
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const found = process.argv.slice(2).flatMap(scan)
  found.forEach((x) => console.log(`${x.file}:${x.line}: ${x.text}`))
  if (found.length) console.log(`${found.length} fixed texts: move them into the language pack.`)
  process.exitCode = found.length ? 1 : 0
}
