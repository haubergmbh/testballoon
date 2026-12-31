import { useLang } from '../i18n.js'
import { sourceStates, waitingPlaces } from '../loadtest.js'
import { zoneColors, zoneName } from '../zones.js'
import { Light } from './ResultBlocks.jsx'

const LIGHTS = { ready: 'ok', start: 'warn', ordered: 'warn', created: 'warn', preparing: 'warn', busy: 'warn', away: 'down', unknown: 'unknown' }

// Before the first values: what is ready and what the load test still waits for, one traffic light per source and no
// countdown. starting: every server is there and the test begins.
export default function LoadWaiting({ live, starting }) {
  const { t } = useLang()
  const colors = zoneColors(live.params.zones)
  return (
    <ul className="sqa-waiting mb-3" aria-label={t('live.wait.title')} aria-live="polite">
      <li>
        <span>{t('live.wait.order')}</span>
        <Light state="ok" label={t('live.wait.accepted')} />
      </li>
      {waitingPlaces(live, starting).map(({ zone, state, need, ready, sources }) => (
        <li key={zone}>
          <span>
            <span className="sqa-zone-key" style={{ background: colors[zone] }} aria-hidden="true"></span>
            {zoneName(t, zone)}
            {need > 1 && state !== 'unknown' && <span className="small sqa-muted"> {t('live.wait.of', { ready, need })}</span>}
          </span>
          {need > 1 && state !== 'unknown' ? (
            <ol className="list-unstyled d-grid gap-1 mb-0">
              {sourceStates({ need, ready, state, sources }).map((s, i) => (
                <li key={i} className="d-flex justify-content-end align-items-center gap-2">
                  <span className="small sqa-muted">{t('live.wait.source', { n: i + 1 })}</span>
                  <Light state={LIGHTS[s]} label={t('live.wait.' + s)} />
                </li>
              ))}
            </ol>
          ) : (
            <Light state={LIGHTS[(sources || [])[0] || state]} label={t('live.wait.' + ((sources || [])[0] || state))} />
          )}
        </li>
      ))}
      <li>
        <span>{t('live.wait.test')}</span>
        <Light state={starting ? 'ok' : 'unknown'} label={t(starting ? 'live.wait.begins' : 'live.wait.later')} />
      </li>
    </ul>
  )
}
