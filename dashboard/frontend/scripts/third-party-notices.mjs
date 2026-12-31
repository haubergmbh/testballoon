// The bundler drops all license comments, but MIT, BSD, ISC and Apache-2.0 want them passed on with the bundle. Writes
// the license texts of every package in it to dist/THIRD-PARTY-NOTICES.txt.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEXTS = /^(licen[sc]e|copying|notice)/i

export function notices(root = ROOT) {
  const { packages } = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  return Object.entries(packages)
    .filter(([dir, p]) => dir && !p.dev && !p.optional)
    .map(([dir, p]) => {
      const pkg = JSON.parse(readFileSync(path.join(root, dir, 'package.json'), 'utf8'))
      const texts = readdirSync(path.join(root, dir), { withFileTypes: true })
        .filter((f) => f.isFile() && TEXTS.test(f.name))
        .map((f) => readFileSync(path.join(root, dir, f.name), 'utf8').trim())
      const author = typeof pkg.author === 'object' ? pkg.author?.name : pkg.author
      return `${pkg.name} ${pkg.version}\nLicense: ${p.license || pkg.license}\n\n${
        texts.join('\n\n') || `The package has no license file. Author: ${author || 'not named'}`
      }`
    })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const all = notices()
  writeFileSync(
    path.join(ROOT, 'dist', 'THIRD-PARTY-NOTICES.txt'),
    `The dashboard in this folder contains the following packages.\n\n${all.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`,
  )
  console.log(`THIRD-PARTY-NOTICES.txt: ${all.length} packages`)
}
