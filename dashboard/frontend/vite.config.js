import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// src/early.js as a file of its own that blocks the first paint: a script of the bundle runs too late. Not inline, so it fits a strict
// Content-Security-Policy.
function early() {
  const source = readFileSync(new URL('./src/early.js', import.meta.url), 'utf8')
  const fileName = `assets/early-${createHash('sha256').update(source).digest('hex').slice(0, 8)}.js`
  let src = '/src/early.js'
  return {
    name: 'early-script',
    configResolved(config) {
      if (config.command === 'build') src = '/' + fileName
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source })
    },
    transformIndexHtml: () => [{ tag: 'script', attrs: { src }, injectTo: 'head-prepend' }],
  }
}

// Served at the domain root. Absolute asset URLs (/assets/…) resolve on every page path (routes.js).
export default defineConfig({
  base: '/',
  plugins: [react(), early()],
  build: { outDir: 'dist', assetsDir: 'assets', sourcemap: false },
})
