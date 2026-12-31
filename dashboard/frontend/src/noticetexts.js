// Texts of the notices by e-mail.
import { optionalText } from './texts.js'

export function noticeErr(t, code) {
  return optionalText(t, 'note.err.' + code, t('note.err.other'))
}
