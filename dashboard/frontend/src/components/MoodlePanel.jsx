import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { fmtDateTime } from '../time.js'
import { byUrgency, namesOf, verdictOf, verdictText, versionText } from '../versionstate.js'
import { PluginSlot } from './PluginView.jsx'
import { Block, Light, Verdict } from './ResultBlocks.jsx'

const POLL_MS = 60000

// The system itself or one plugin: what is installed, what is new. A plugin may add something to every new version.
function Item({ item, component, name, domain, names, slot }) {
  const { t } = useLang()
  return (
    <li className="sqa-version-row">
      <Light state={item.state} compact />
      <div className="sqa-monitor-name">
        <strong className="text-break">
          {item.url ? (
            <a href={item.url} target="_blank" rel="noopener noreferrer">
              {name}
            </a>
          ) : (
            name
          )}
        </strong>
        {component !== 'core' && <span className="small sqa-muted text-break"> {component}</span>}
        <span className="d-block small sqa-muted text-break">
          {t('ver.installed', { v: versionText(item) })}
          {!item.updates.length && ` · ${t(item.why ? 'ver.why.' + item.why : 'ver.is.' + item.state, names)}`}
        </span>
        {item.updates.map((u) => (
          <div key={u.version} className="mt-1">
            <span className="text-break">{t('ver.new', { v: versionText(u) })}</span>
            {u.kind && <span className="badge text-bg-light ms-2">{t('ver.' + u.kind)}</span>}
            <PluginSlot name="version-update" domain={domain} component={component} version={u.version} installed={item.version} {...slot} />
          </div>
        ))}
      </div>
    </li>
  )
}

function Site({ site, slot }) {
  const { t } = useLang()
  const names = namesOf(site.app, t)
  const wordpress = site.app === 'wordpress'
  const verdict = verdictOf(site)
  const time = (at) => fmtDateTime(String(at))
  return (
    <section aria-label={site.domain}>
      <Verdict state={verdict.state} title={t('ver.v.' + verdict.key, names)}>
        {t(verdictText(site, verdict.key), { ...names, n: verdict.n, time: site.reported_at ? time(site.reported_at) : '' })}
      </Verdict>
      {site.problem === 'failed' && site.checked_at && (
        <div className="alert alert-warning py-2" role="status">
          {t('ver.old', { ...names, time: time(site.checked_at) })}
        </div>
      )}
      {site.core && (
        <>
          <p className="small sqa-muted">
            {t('ver.reported', { time: time(site.reported_at) })}
            {site.checked_at && ` · ${t('ver.checked', { time: time(site.checked_at) })}`}
          </p>
          <Block title={names.app}>
            <ul className="list-unstyled mb-0">
              <Item item={site.core} component="core" name={names.app} domain={site.domain} names={names} slot={slot} />
            </ul>
          </Block>
          <Block title={`${t(wordpress ? 'ver.plugins.wordpress' : 'ver.plugins')} · ${site.plugins.length}`}>
            {site.plugins.length ? (
              <ul className="list-unstyled mb-0">
                {byUrgency(site.plugins).map((p) => (
                  <Item key={p.component} item={p} component={p.component} name={p.name} domain={site.domain} names={names} slot={slot} />
                ))}
              </ul>
            ) : (
              <p className="mb-0">{t('ver.noPlugins', names)}</p>
            )}
          </Block>
        </>
      )}
    </section>
  )
}

// Tab "Moodle & WordPress" of the monitoring: versions of the paired websites.
export default function MoodlePanel({ readOnly = false, aiReady = false, onOpenSettings }) {
  const { t } = useLang()
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState('')
  useEffect(() => {
    const load = () =>
      api
        .versions()
        .then((r) => {
          setData(r)
          setFailed(false)
        })
        .catch(() => setFailed(true))
    load()
    const id = setInterval(load, POLL_MS)
    return () => clearInterval(id)
  }, [])

  const sites = data ? data.sites : []
  const site = sites.find((s) => s.domain === picked) || sites[0]
  return (
    <div>
      <h2 className="h6">{t('ver.title')}</h2>
      <p className="small sqa-muted">{t('ver.intro')}</p>
      {failed && (
        <div className="alert alert-warning py-2" role="status">
          {t('ver.loadFailed')}
        </div>
      )}
      {data && !site && (
        <Verdict state="unknown" title={t('ver.unpaired')}>
          {t('ver.unpairedHint')}{' '}
          {!readOnly && onOpenSettings && (
            <button type="button" className="btn btn-link p-0 align-baseline" onClick={onOpenSettings}>
              {t('ver.toPairing')}
            </button>
          )}
        </Verdict>
      )}
      {sites.length > 1 && (
        <Block title={t('ver.sites')}>
          <ul className="list-unstyled mb-0">
            {sites.map((s) => (
              <li key={s.domain}>
                <button
                  type="button"
                  className={'sqa-monitor-row' + (s === site ? ' active' : '')}
                  aria-pressed={s === site}
                  onClick={() => setPicked(s.domain)}
                >
                  <Light state={s.state} compact />
                  <span className="sqa-monitor-name">
                    <strong className="text-break">{s.domain}</strong>
                    <span className="d-block small sqa-muted">{t('ver.v.' + verdictOf(s).key, namesOf(s.app, t))}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Block>
      )}
      {site && <Site key={site.domain} site={site} slot={{ readOnly, aiReady, onOpenSettings }} />}
    </div>
  )
}
