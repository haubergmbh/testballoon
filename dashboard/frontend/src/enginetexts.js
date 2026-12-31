import { optionalText } from './texts.js'

// Connection of the dashboard to the cloud engine.
// Text for the result of a connection test or a refused save; anything else reads like something went wrong.
export function engineResult(t, code) {
  return optionalText(t, 'engine.result.' + code, t('engine.result.failed'))
}
