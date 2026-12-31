import { useSyncExternalStore } from 'react'

// Appearance of the dashboard: light, dark or as the system, and high contrast as an extra on both. The choice stays in this
// browser. The colours themselves are only in styles.css, switched by data-bs-theme and data-contrast on <html>.
export const THEMES = ['auto', 'light', 'dark']

const read = (key) => {
  try {
    return window.localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}
const store = (key, value) => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* works for this page only */
  }
}

// The login page has no script: the server reads the choice from this cookie (localauth.in_appearance).
function tellLogin() {
  if (!choice && !contrast) return
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `sqa_look=${THEMES.includes(choice) ? choice : 'auto'}.${['high', 'normal'].includes(contrast) ? contrast : 'auto'}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
}

// What is shown, from the choice and the system. Pure. contrast: 'high', 'normal' or '' = as the system.
export function resolve(choice, contrast, system) {
  return {
    theme: THEMES.includes(choice) && choice !== 'auto' ? choice : system.dark ? 'dark' : 'light',
    high: contrast ? contrast === 'high' : system.contrast,
  }
}

const browser = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
const queries = browser ? { dark: window.matchMedia('(prefers-color-scheme: dark)'), contrast: window.matchMedia('(prefers-contrast: more)') } : null
const listeners = new Set()
let choice = browser ? read('sqa.theme') : ''
let contrast = browser ? read('sqa.contrast') : ''
let printing = false
let state = { choice: 'auto', theme: 'light', high: false }

function apply() {
  const shown = resolve(choice, contrast, { dark: queries.dark.matches, contrast: queries.contrast.matches })
  if (printing) shown.theme = 'light' // paper is white
  state = { choice: THEMES.includes(choice) ? choice : 'auto', ...shown }
  const root = document.documentElement
  root.dataset.bsTheme = shown.theme
  if (shown.high) root.dataset.contrast = 'high'
  else delete root.dataset.contrast
  listeners.forEach((f) => f())
}

if (browser) {
  apply()
  tellLogin()
  Object.values(queries).forEach((q) => q.addEventListener('change', apply))
  for (const [event, on] of [
    ['beforeprint', true],
    ['afterprint', false],
  ])
    window.addEventListener(event, () => {
      printing = on
      apply()
    })
}

export function setTheme(value) {
  choice = value
  store('sqa.theme', value)
  tellLogin()
  apply()
}
export function setHighContrast(on) {
  contrast = on ? 'high' : 'normal'
  store('sqa.contrast', contrast)
  tellLogin()
  apply()
}

const subscribe = (f) => {
  listeners.add(f)
  return () => listeners.delete(f)
}
export const useTheme = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  )

// A canvas knows no CSS variables: replaces every 'var(--x)' in a chart option by the colour of the shown appearance.
export function paint(option, colour) {
  if (typeof option === 'string') return option.startsWith('var(') ? colour(option.slice(4, -1)) : option
  if (Array.isArray(option)) return option.map((v) => paint(v, colour))
  if (option && Object.getPrototypeOf(option) === Object.prototype) return Object.fromEntries(Object.entries(option).map(([k, v]) => [k, paint(v, colour)]))
  return option
}
export const colourOf = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
