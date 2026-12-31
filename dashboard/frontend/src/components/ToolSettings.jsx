import { useState } from 'react'
import { LOCAL_RUN_SETTINGS } from '../features.js'
import { useLang } from '../i18n.js'
import AiPrompt from './AiPrompt.jsx'
import ParamDimensions from './ParamDimensions.jsx'
import RunSettings from './RunSettings.jsx'
import SettingsCard from './SettingsCard.jsx'
import TargetField from './TargetField.jsx'

// Settings page of one tool, e.g. /security/settings. QA also owns the gallery parameters, because the
// gallery groups its screenshots. With the own runner, a saved test of QA brings its own settings; security and load have none.
// With several domains set by a control plugin, each has its own settings; those of the main one are stored without a uuid.
export default function ToolSettings({ kind, local, targetUuid, targets = [], domain = '', readOnly = false }) {
  const { t } = useLang()
  const [chosen, setChosen] = useState(targetUuid || '')
  const several = !local && targets.length > 1
  const main = targets.find((x) => x.primary) || targets.find((x) => x.domain === domain) || { domain }
  return (
    <div style={{ maxWidth: 720 }}>
      <h2 className="h6 sqa-muted text-uppercase small mb-2">{t('sub.settings')}</h2>
      {several && (
        <TargetField id="settings" targets={targets} domain={main.domain} value={chosen} onChange={(uuid) => setChosen(uuid === main.uuid ? '' : uuid)} />
      )}
      {(!local || LOCAL_RUN_SETTINGS.has(kind)) && <RunSettings kinds={[kind]} key={chosen} local={local} targetUuid={chosen} readOnly={readOnly} />}
      {kind === 'qa' && (
        <SettingsCard title={t('pd.section')} defaultOpen>
          <ParamDimensions key={chosen} targetUuid={chosen} />
        </SettingsCard>
      )}
      <AiPrompt area={kind} readOnly={readOnly} />
    </div>
  )
}
