import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import AiConnection from './AiConnection.jsx'
import { AiPromptForm } from './AiPrompt.jsx'
import CredentialSets from './CredentialSets.jsx'
import EngineCard from './EngineCard.jsx'
import Notices from './Notices.jsx'
import PageLoginHelp from './PageLoginHelp.jsx'
import Pairing from './Pairing.jsx'
import Registration from './Registration.jsx'
import ResultsDownload from './ResultsDownload.jsx'
import { ConnectionLight } from './ResultBlocks.jsx'
import { PluginSlot } from './PluginView.jsx'
import SettingsCard, { SettingsGroup } from './SettingsCard.jsx'
import TimeZone from './TimeZone.jsx'
import WeeklyTest from './WeeklyTest.jsx'

// General settings: what applies to every tool, in four groups. Plugins add their cards to a group (slot settings).
// The settings of one tool live on its own page (ToolSettings), the domains on theirs.
// local: this dashboard runs the tests itself, so the account also opens the pages for the tests. card: the card a button elsewhere leads to, open at once.
export default function Settings({ card = '', local = false, readOnly = false, accountEmail = '', onAiReady }) {
  const { t } = useLang()
  const [ai, setAi] = useState(null) // the stored AI provider
  const [accounts, setAccounts] = useState(null) // how many are stored
  const counted = useCallback((list) => setAccounts(list.length), [])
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
    api
      .sqaCredList()
      .then((r) => Array.isArray(r.sets) && !r.offline && counted(r.sets))
      .catch(() => {})
  }, [loadAi, counted])

  return (
    <>
      <SettingsGroup title={t('set.website')}>
        <Pairing open={card === 'pairing'} readOnly={readOnly} />
        <SettingsCard
          title={t('rs.credentials')}
          words="credentials"
          hint={t('set.hint.credentials')}
          status={accounts === null ? '' : accounts === 0 ? 'none' : t(accounts === 1 ? 'set.account' : 'set.accounts', { n: accounts })}
        >
          {local && <PageLoginHelp />}
          <CredentialSets onSets={counted} />
        </SettingsCard>
        <WeeklyTest readOnly={readOnly} />
        <EngineCard open={card === 'engine'} readOnly={readOnly} />
        <PluginSlot name="settings" only="website" readOnly={readOnly} />
      </SettingsGroup>
      <SettingsGroup title={t('set.notices')}>
        <Notices open={card === 'notices'} readOnly={readOnly} accountEmail={accountEmail} />
        <SettingsCard
          title={t('ai.title')}
          words="ai"
          hint={t('set.hint.ai')}
          defaultOpen={card === 'ai'}
          status={ai?.provider ? <ConnectionLight works={ai.works} failed={ai.failed} /> : ai && 'none'}
        >
          <AiConnection readOnly={readOnly} onReady={onAiReady} onChange={loadAi} />
          <hr />
          <AiPromptForm area="site" readOnly={readOnly} />
        </SettingsCard>
        <PluginSlot name="settings" only="notices" readOnly={readOnly} />
      </SettingsGroup>
      <SettingsGroup title={t('set.reports')}>
        <TimeZone readOnly={readOnly} />
        <PluginSlot name="settings" only="reports" readOnly={readOnly} />
      </SettingsGroup>
      <SettingsGroup title={t('set.access')}>
        <PluginSlot name="settings" only="access" readOnly={readOnly} />
        <Registration readOnly={readOnly} />
        <ResultsDownload />
      </SettingsGroup>
    </>
  )
}
