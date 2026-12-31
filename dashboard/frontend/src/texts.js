// Turns language files { de: { key: text }, en: … } into the entries of DICT: { key: { de: text, en: … } }.
export function fromPacks(packs) {
  const out = {}
  for (const [lang, texts] of Object.entries(packs)) {
    for (const [key, text] of Object.entries(texts)) out[key] = { ...out[key], [lang]: text }
  }
  return out
}

// Text of a key in one language, else in English. A text missing everywhere shows as [[key]], as in Moodle.
export function textOf(dict, lang, key) {
  const entry = Object.hasOwn(dict, key) ? dict[key] : {}
  return entry[lang] ?? entry.en ?? `[[${key}]]`
}

// A text given as { language: text }, such as the label of a plugin; English where the language is missing.
export const inLanguage = (texts, lang) => (texts && (texts[lang] || texts.en)) || ''

// The three texts of a known finding: [title, why it matters, what to do].
export const explain = (t, key) => ['title', 'why', 'todo'].map((part) => t(`${key}.${part}`))

// Text of a key built from a code that may be unknown; `other` when there is none.
export function optionalText(t, key, other = '') {
  const text = t(key)
  return text === `[[${key}]]` || text === key ? other : text
}
