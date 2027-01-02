import { useLang } from '../i18n.js'
import { tileOf } from '../areatile.js'
import { comparableRuns } from '../comparable.js'
import { originLabel } from '../labels.js'
import { testLabel } from '../runtests.js'
import { SECTION_KEYS } from '../sectionlights.js'
import { fmtDay } from '../time.js'
import { canAgain } from '../again.js'
import AreaMark from './AreaMark.jsx'
import { BigLight, ScaleTrack } from './ResultBlocks.jsx'
import { useRunView } from './RunLight.jsx'

// Start page of a section: how the last run went, by the rules of its result page. It stays above an opened
// result and then describes that run. older: not the last one, open: the result of this run is open, onAgain: start the open run again, onCompare([older, newer]): compare it with the one before, rev: see useRunView, children: more actions.
export default function LastRun({ section, run, runs, rev, older, open, onOpen, onAgain, onCompare, children }) {
  const { t } = useLang()
  const view = useRunView(run, rev)
  const before = comparableRuns(runs, run, 2)[1]
  const past = useRunView(before, rev)
  const title = t(older ? 'last.older' : 'last.title')
  if (!view) return <section className="sqa-card sqa-last mb-3" aria-label={title} aria-busy="true"></section>
  const number = tileOf(SECTION_KEYS[section], run, view, t)
  const first = (view.items || []).find((i) => ['down', 'warn'].includes(i.state))
  const why = first
    ? section === 'smoke' && first.state === 'down'
      ? t('last.failed', { what: first.title })
      : first.title
    : view.state === 'ok'
      ? ''
      : view.count || view.detail
  // By its light, not by its status: a finished check with findings is stored as failed.
  const pastWord = past && t(past.state === 'unknown' ? 'st.' + before.status : 'light.' + past.state)
  return (
    <section className={'sqa-card sqa-last lit mb-3' + (open ? ' open d-print-none' : '')} aria-label={title} data-part="last">
      <BigLight state={view.state} />
      <div>
        <div className="sqa-muted mb-1">
          {title} · {fmtDay(run.created_at, t)}
        </div>
        <h2 className="h5 mb-1">{view.headline}</h2>
        {why && <div className="text-break">{why}</div>}
        <div className="small sqa-muted mt-1">
          {[
            run.test_name || testLabel(run, t),
            originLabel(t, run.origin),
            pastWord && t('last.before', { status: pastWord, time: fmtDay(before.created_at, t) }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      {number && (
        <div className="sqa-last-number">
          <div>
            <span className="sqa-tile-value">{number.value}</span> {number.unit && <span className="sqa-muted">{number.unit}</span>}
          </div>
          <div className="small sqa-muted">{number.label}</div>
          {number.position != null && <ScaleTrack position={number.position} />}
        </div>
      )}
      <div className="sqa-last-actions">
        {!open && (
          <button type="button" className="btn btn-outline-secondary" onClick={() => onOpen(run)}>
            {t('last.open')}
          </button>
        )}
        {open && onAgain && canAgain(run) && (
          <button type="button" className="btn btn-outline-secondary" onClick={() => onAgain(run)}>
            <i className="bi bi-arrow-repeat" aria-hidden="true"></i> {t('again.start')}
          </button>
        )}
        {open && onCompare && before && (
          <button
            type="button"
            className="btn btn-outline-secondary"
            aria-label={t('cmp.previous')}
            title={t('cmp.previous')}
            onClick={() => onCompare([before.run_uuid, run.run_uuid])}
          >
            <i className="bi bi-layout-split" aria-hidden="true"></i> {t('cmp.go')}
          </button>
        )}
        {children}
      </div>
    </section>
  )
}

// The same place while there is no run. hidden: number of hidden runs, shown with onHidden.
export function NoRun({ section, site, hidden, onHidden }) {
  const { t } = useLang()
  return (
    <section className="sqa-card sqa-norun mb-3">
      <AreaMark name={section} large />
      <h2 className="h5 mb-1">{site ? t('last.noneOn', { site }) : t('last.none')}</h2>
      <p className="sqa-muted">{t('last.why.' + section)}</p>
      {hidden > 0 && (
        <button type="button" className="sqa-text-btn mt-2" onClick={onHidden}>
          {t('last.hidden', { n: hidden })}
        </button>
      )}
    </section>
  )
}
