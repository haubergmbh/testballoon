import { installed, LANGS } from './langs.js'

// The open source project.
export const PROJECT_URL = 'https://github.com/haubergmbh/testballoon'

// Where to get the plugin for Moodle. Released images carry this address, so it must keep working.
export const PAIRING_PLUGIN_URL = 'https://github.com/haubergmbh/testballoon-moodle-plugin'

// Credit the licence of the location data asks for (CC BY 4.0), next to every place found with it.
export const DB_IP_URL = 'https://db-ip.com'

// Landing page in the language of the page (website in pack.json); a language without one gets the English page.
export function landingUrl(lang) {
  const site = (code) => LANGS.find((l) => l.code === code)?.website
  return `https://www.testballoon.com/${site(installed([lang])) || site('en')}/`
}

// Privacy policy of the registration: it opens in this language, or in English where it has none.
export const privacyUrl = (registerUrl, lang) => `${registerUrl}/privacy?lang=${encodeURIComponent(lang)}`

// Where the owner of a dashboard requests a license for our load test zones: the start page of the
// TestBalloon account, behind its sign-in. Released images carry this address, so it must keep working. It names the language and
// nothing about the dashboard.
export const accessLink = (lang) => `https://app.testballoon.com/my/?lang=${encodeURIComponent(lang)}`

// Registration for the beta of Enterprise. The same holds for this address.
export const betaLink = (lang) => `https://app.testballoon.com/login/signup.php?lang=${encodeURIComponent(lang)}`
