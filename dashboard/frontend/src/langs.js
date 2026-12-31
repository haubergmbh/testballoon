// The installed languages come from the packs in locales/: code = folder, name and locale from its pack.json.
import { LANGUAGES } from './locales.gen.js'

export const LANGS = LANGUAGES

// First installed language of a list such as navigator.languages ("de-AT" and "de_du" fit de), else ''.
export function installed(wanted) {
  for (const w of wanted) {
    const code = String(w || '')
      .toLowerCase()
      .replace(/_/g, '-')
    const hit = LANGS.find((l) => l.code === code) || LANGS.find((l) => l.code === code.split('-')[0])
    if (hit) return hit.code
  }
  return ''
}

// BCP-47 locale for dates and numbers, English for a language that is not installed.
export const localeFor = (lang) => LANGS.find((l) => l.code === (installed([lang]) || 'en')).locale

const read = (get) => {
  try {
    return get() || ''
  } catch {
    return ''
  }
}
export const browserLanguages = () => read(() => (navigator.languages?.length ? navigator.languages : [navigator.language])) || []
export const storedLanguage = () => read(() => window.localStorage.getItem('sqa.lang'))
export const storeLanguage = (lang) => read(() => window.localStorage.setItem('sqa.lang', lang))
