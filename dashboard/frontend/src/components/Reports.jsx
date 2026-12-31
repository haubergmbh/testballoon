import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { landingUrl } from '../links.js'
import { registry } from '../plugins.js'
import { testLabel } from '../runtests.js'
import { siteOf } from '../site.js'
import { fmtDay } from '../time.js'
import { PluginSlot } from './PluginView.jsx'
import { IconButton, TableCard } from './tablekit.jsx'

function Row({ icon, title, text, children, actions }) {
  return (
    <li>
      <i className={'bi sqa-muted ' + icon} aria-hidden="true"></i>
      <span className="sqa-line-text">
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
      {children}
      <span className="sqa-line-actions">{actions}</span>
    </li>
  )
}

// Everything of a section to pass on: one run, one comparison or the whole section, and the AI evaluations. The list
// "Runs" is for looking, "Comparisons" for putting side by side. PDF comes from a plugin (slot report-actions).
// onPrint(type, id): opens the page the report is made of and prints it. runs: null while loading.
export default function Reports({ section, site, runs, onExportRun, onExportRuns, onPrint, onOpenRun, openSource }) {
  const { t, lang } = useLang()
  const [run, setRun] = useState('')
  const [compare, setCompare] = useState('')
  const [compares, setCompares] = useState([])
  const [evals, setEvals] = useState(null) // null = loading
  const pdf = registry.slots['report-actions'].length > 0

  useEffect(() => {
    let alive = true
    setEvals(null)
    api
      .runs({ suite: section, target: site, evaluated: 1, limit: 100 })
      .then((r) => {
        if (alive) setEvals(Array.isArray(r) ? r : [])
      })
      .catch(() => {
        if (alive) setEvals([])
      })
    return () => {
      alive = false
    }
  }, [section, site])
  useEffect(() => {
    if (!pdf) return undefined
    let alive = true
    api
      .compareList(section)
      .then((r) => {
        if (alive) setCompares(r.compares.map((c) => ({ ...c, sites: c.run_uuids.map((u) => siteOf(r.runs[u]?.target)) })))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [section, pdf])

  const nameOf = (r) => r.test_name || testLabel(r, t)
  const list = runs || []
  const chosen = list.find((r) => r.run_uuid === run) || list[0]
  const shown = compares.filter((c) => !site || c.sites.includes(site))
  const pair = shown.find((c) => c.uuid === compare) || shown[0]
  const csv = (disabled, onClick, label) => (
    <button type="button" className="btn btn-sm btn-outline-secondary" disabled={disabled} onClick={onClick} aria-label={`CSV — ${label}`}>
      <i className="bi bi-filetype-csv" aria-hidden="true"></i> CSV
    </button>
  )
  const actions = (type, open, disabled) => <PluginSlot name="report-actions" type={type} section={section} runs={list} disabled={disabled} open={open} />

  return (
    <>
      <TableCard title={t('rep.create')}>
        <ul className="sqa-lines">
          <Row
            icon="bi-file-earmark-text"
            title={t('rep.run')}
            text={t('rep.runText')}
            actions={
              <>
                {actions('run', () => onPrint('run', chosen.run_uuid), !chosen)}
                {csv(!chosen, () => onExportRun(chosen), t('rep.run'))}
              </>
            }
          >
            <select
              className="form-select form-select-sm"
              aria-label={t('rep.run')}
              disabled={!chosen}
              value={chosen ? chosen.run_uuid : ''}
              onChange={(e) => setRun(e.target.value)}
            >
              {!chosen && <option value="">{t(runs ? 'rep.noRuns' : 'runs.loading')}</option>}
              {list.map((r) => (
                <option key={r.run_uuid} value={r.run_uuid}>
                  {[fmtDay(r.created_at, t), nameOf(r), !site && siteOf(r.target)].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </Row>
          {pdf && (
            <Row
              icon="bi-layout-split"
              title={t('rep.compare')}
              text={t('rep.compareText')}
              actions={actions('compare', () => onPrint('compare', pair.uuid), !pair)}
            >
              <select
                className="form-select form-select-sm"
                aria-label={t('rep.compare')}
                disabled={!pair}
                value={pair ? pair.uuid : ''}
                onChange={(e) => setCompare(e.target.value)}
              >
                {!pair && <option value="">{t('rep.noCompare')}</option>}
                {shown.map((c) => (
                  <option key={c.uuid} value={c.uuid}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Row>
          )}
          <Row
            icon="bi-list-ul"
            title={t(pdf ? 'rep.section' : 'rep.list')}
            text={t(pdf ? 'rep.sectionText' : 'rep.listText')}
            actions={pdf ? actions('section', () => onPrint('section'), !list.length) : csv(!list.length, onExportRuns, t('rep.list'))}
          />
        </ul>
      </TableCard>
      <TableCard title={t('rep.ai')} count={evals && evals.length}>
        {evals && !evals.length ? (
          <p className="sqa-table-text">{t('rep.aiNone')}</p>
        ) : (
          <ul className="sqa-lines">
            {(evals || []).map((r) => (
              <Row
                key={r.run_uuid}
                icon="bi-stars"
                title={nameOf(r)}
                text={[t('rep.runOf', { time: fmtDay(r.created_at, t) }), !site && siteOf(r.target)].filter(Boolean).join(' · ')}
                actions={<IconButton icon="bi-search" label={`${t('last.open')} — ${fmtDay(r.created_at, t)}`} onClick={() => onOpenRun(r)} />}
              />
            ))}
          </ul>
        )}
      </TableCard>
      {openSource && (
        <p className="small sqa-muted mt-3">
          {t('rep.enterprise')}{' '}
          <a href={landingUrl(lang)} target="_blank" rel="noopener noreferrer">
            TestBalloon Enterprise
          </a>
          .
        </p>
      )}
    </>
  )
}
