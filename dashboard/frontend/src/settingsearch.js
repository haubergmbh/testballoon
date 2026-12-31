// Search over the cards of the general settings. A closed card shows only its title, so each card also names what is in it:
// the texts words.<card>, in all languages at once. Plugins do the same with the attribute data-search on their card.
import { DICT } from './i18n.js'

export const cardWords = (card) => Object.values(DICT['words.' + card]).join(' ')

// Umlauts, case and signs do not matter. "Mail" counts as "E-Mail", so all spellings find the same.
const plain = (text) =>
  text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[^a-z0-9\s]/g, '')
const haystack = (text) => plain(text).replace(/(e\s?)?mail/g, 'email')

export function matches(query, text) {
  const all = haystack(text)
  return plain(query)
    .split(/\s+/)
    .every((term) => all.includes(term))
}
