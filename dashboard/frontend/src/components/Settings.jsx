import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import AiConnection from './AiConnection.jsx'
import { AiPromptForm } from './AiPrompt.jsx'
import CredentialSets from './CredentialSets.jsx'
import PageLoginHelp from './PageLoginHelp.jsx'
import Registration from './Registration.jsx'
import ResultsDownload from './ResultsDownload.jsx'
import { ConnectionLight } from './ResultBlocks.jsx'
import SettingsCard from './SettingsCard.jsx'
import TimeZone from './TimeZone.jsx'
import WeeklyTest from './WeeklyTest.jsx'

// General settings: what applies to every tool: time zone, credentials and the user's
// AI provider. Plugins add theirs below (slot settings).
// The settings of one tool live on its own page (ToolSettings), the domains on theirs.
// local: this dashboard runs the tests itself, so the account also opens the pages for the tests. card: the card a button elsewhere leads to, open at once.
export default function Settings({ card = '', local = false, readOnly = false, onAiReady }) {
  const { t } = useLang()
  const [ai, setAi] = useState(null) // the stored AI provider
  const loadAi = useCallback(
    () =>
      api
        .aiConnection()
        .then((r) => setAi(r.connection))
        .catch(() => {}),
    [],
  )
  useEffect(() => {
    loadAi()
  }, [loadAi])

  return (
    <>
      <TimeZone readOnly={readOnly} />
      <WeeklyTest readOnly={readOnly} />
      <SettingsCard title={t('rs.credentials')} words="credentials">
        {local && <PageLoginHelp />}
        <CredentialSets />
      </SettingsCard>
      <SettingsCard
        title={t('ai.title')}
        words="ai"
        defaultOpen={card === 'ai'}
        status={ai && ai.provider && <ConnectionLight works={ai.works} failed={ai.failed} />}
      >
        <AiConnection readOnly={readOnly} onReady={onAiReady} onChange={loadAi} />
        <hr />
        <AiPromptForm area="site" readOnly={readOnly} />
      </SettingsCard>
      <ResultsDownload />
      <Registration readOnly={readOnly} />
    </>
  )
}
