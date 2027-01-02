import * as React from 'react'
import { createRoot } from 'react-dom/client'
import 'bootstrap/dist/css/bootstrap.min.css'
import 'bootstrap-icons/font/bootstrap-icons.css'
import './icons.css'
import './styles.css'
import './theme.js'
import App from './App.jsx'
import { LangProvider, useLang } from './i18n.js'
import { checkSession, request } from './api.js'
import { downloadCsv, toCsv } from './csv.js'
import { fmtDateTime, profileTz, setTimezone, timezones } from './time.js'
import { loadPlugins } from './plugins.js'
import AddressField from './components/AddressField.jsx'
import TargetField from './components/TargetField.jsx'
import { ActionMenu } from './components/tablekit.jsx'
import Clock from './components/Clock.jsx'
import CredentialSets from './components/CredentialSets.jsx'
import { ProofNote, SiteOption, UnprovenMark } from './components/Proof.jsx'
import ProofText from './components/ProofText.jsx'
import { useProof } from './proof.js'
import RunLight from './components/RunLight.jsx'
import { Light, Scale } from './components/ResultBlocks.jsx'
import { SECTION_KEYS } from './sectionlights.js'
import { sectionLabel } from './labels.js'
import { runAddress } from './site.js'
import { areaOf } from './areas.js'
import { sectionOf } from './routes.js'
import { aiErrText } from './runerror.js'
import { testLabel } from './runtests.js'
import { learnZones, placeRows } from './zones.js'
import AiProgress, { aiRunning } from './components/AiProgress.jsx'
import Help, { FieldLabel } from './components/Help.jsx'
import { AiSetup, AiText, AiVerdict } from './components/AiText.jsx'

// Plugin pages must be known before the first render, else their address would fall back to the overview. A failing
// request is not handled here: the app asks again and reacts to an expired session.
async function bootPlugins() {
  const res = await fetch('/api/config', { credentials: 'same-origin' })
  if (!res.ok) return
  const config = await res.json()
  setTimezone(config.timezone)
  learnZones(placeRows(config.places))
  await loadPlugins(config.plugins, {
    React,
    api: request,
    checkSession,
    useLang,
    fmtDateTime,
    Clock,
    timezone: profileTz,
    timezones,
    Light,
    RunLight,
    Scale,
    sections: Object.keys(SECTION_KEYS),
    sectionOf,
    sectionLabel,
    runAddress,
    areaOf,
    testLabel,
    ai: { Text: AiText, Verdict: AiVerdict, Setup: AiSetup, Progress: AiProgress, running: aiRunning, errText: aiErrText },
    features: config.features || [],
    managed: config.managed === true,
    controlOn: config.control === true,
    ProofText,
    ProofNote,
    SiteOption,
    UnprovenMark,
    useProof,
    CredentialSets,
    ActionMenu,
    AddressField,
    TargetField,
    Help,
    FieldLabel,
    csv: { toCsv, downloadCsv },
  })
}

const render = () =>
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <LangProvider>
        <App />
      </LangProvider>
    </React.StrictMode>,
  )
bootPlugins()
  .catch(() => {})
  .finally(render)
