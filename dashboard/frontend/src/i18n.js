import PACKS from './locales.gen.js'
import { fromPacks, textOf } from './texts.js'
import { browserLanguages, installed, localeFor, storedLanguage, storeLanguage } from './langs.js'
import { profileTz } from './time.js'
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState } from 'react'

// Texts of the dashboard. All of them come from the language packs in locales/; t(key, vars) fills in {name}. The
// language is the one chosen in the menu (localStorage), else that of the browser, else English.

// Format an ISO timestamp in the user's locale without seconds. Returns the raw string if it can't be parsed. Pure.
export function fmtDateTime(iso, lang) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString(localeFor(lang), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: profileTz(),
    })
  } catch (e) {
    return iso
  }
}

export const DICT = fromPacks(PACKS)

const LangContext = createContext({ lang: 'en', setLang: () => {}, t: (k) => k })

function detectLang() {
  // ?lang=<code> (same as on the login page) switches and is kept like a choice in the menu.
  const asked = installed([new URLSearchParams(window.location.search).get('lang')])
  if (asked) storeLanguage(asked)
  return asked || installed([storedLanguage(), ...browserLanguages()]) || 'en'
}

export function LangProvider({ children }) {
  const [lang, setLangState] = useState(detectLang)
  const setLang = useCallback((l) => {
    setLangState(l)
    storeLanguage(l)
  }, [])
  useEffect(() => {
    try {
      document.documentElement.lang = lang
    } catch {
      /* ignore */
    }
  }, [lang])
  const t = useCallback(
    (key, vars) => {
      let s = textOf(DICT, lang, key)
      if (vars) for (const k of Object.keys(vars)) s = s.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]))
      return s
    },
    [lang],
  )
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t])
  return createElement(LangContext.Provider, { value }, children)
}

export function useLang() {
  return useContext(LangContext)
}
