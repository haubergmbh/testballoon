import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useLang } from '../../i18n.js'
import { fmtDateTime } from '../../time.js'
import { findingTitle } from '../../resultsections.js'
import { Block } from '../../components/ResultBlocks.jsx'

// Everything hidden in this section, to be shown again: permanent rules, then the findings hidden only in
// the run on display.
export default function HiddenFindingsWidget({ ctx }) {
  const { t } = useLang()
  const run = ctx.selected || (ctx.runs && ctx.runs[0])
  const runUuid = run && !run.hidden ? run.run_uuid : ''
  const [data, setData] = useState({ rules: [], once: [], run: '' })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    Promise.all([api.ignoreList(ctx.suite), runUuid ? api.findings(runUuid, true) : []])
      .then(([rules, findings]) => {
        if (!alive) return
        setData({ rules, once: (findings || []).filter((f) => f.hidden && !f.ignore_uuid), run: runUuid })
        setFailed(false)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [ctx.suite, runUuid, ctx.findingsRev])

  const rules = data.rules.filter((r) => !ctx.site || ctx.site === r.site)
  // The same finding on many pages is one entry, like on the result page.
  const once = new Map()
  for (const f of data.run === runUuid ? data.once : []) {
    const title = findingTitle(ctx.suite, f, t)
    once.set(title, [...(once.get(title) || []), f])
  }
  const row = (key, title, details, onUndo) => (
    <li key={key} className="d-flex flex-wrap align-items-center justify-content-between gap-2 border-top py-2">
      <div style={{ flex: '1 1 14rem', minWidth: 0 }} className="text-break">
        <div className="fw-semibold">{title}</div>
        {details && <div className="small sqa-muted">{details}</div>}
      </div>
      {onUndo && (
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onUndo} aria-label={t('ign.undo') + ' — ' + title}>
          <i className="bi bi-eye" aria-hidden="true"></i> {t('ign.undo')}
        </button>
      )}
    </li>
  )
  const where = (r) => (!r.pages ? t('ign.onSite') : r.pages.length > 1 ? t('ign.onPages', { n: r.pages.length }) : r.pages[0])

  return (
    <div id="hidden-findings" className={rules.length || once.size ? undefined : 'd-print-none'}>
      <Block title={t('ign.title')} hint={rules.length + once.size || ''}>
        {failed && (
          <div className="alert alert-warning" role="alert">
            {t('ign.loadFailed')}
          </div>
        )}
        {!failed && !rules.length && !once.size && <p className="sqa-muted small mb-0">{t('ign.empty')}</p>}
        {rules.length > 0 && (
          <>
            <h3 className="h6 small">{t('ign.always')}</h3>
            <ul className="list-unstyled mb-0">
              {rules.map((r) =>
                row(
                  r.uuid,
                  findingTitle(ctx.suite, r, t),
                  [r.site, where(r), t('ign.since', { date: fmtDateTime(r.created_at) }), r.reason].filter(Boolean).join(' · '),
                  ctx.onIgnoreFindings && (() => ctx.onRestoreFindings([{ ignore_uuid: r.uuid }])),
                ),
              )}
            </ul>
          </>
        )}
        {once.size > 0 && (
          <>
            <h3 className="h6 small mt-3">{t('ign.once', { date: fmtDateTime(run.created_at) })}</h3>
            <ul className="list-unstyled mb-0">
              {[...once].map(([title, rows]) => row(title, title, '', ctx.onRestoreFindings && (() => ctx.onRestoreFindings(rows))))}
            </ul>
          </>
        )}
      </Block>
    </div>
  )
}
