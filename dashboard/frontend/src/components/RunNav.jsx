import { useLang } from '../i18n.js'
import { neighbours } from '../neighbours.js'
import { fmtDateTime } from '../time.js'

// Above an open run: the run before it, all runs, the run after it. runs: every run of the list that can be opened.
export default function RunNav({ runs, open, onOpen, onAll }) {
  const { t } = useLang()
  const { before, after } = neighbours(runs, open)
  const step = (run, text, short, icon, left) => (
    <button
      type="button"
      className="btn btn-outline-secondary"
      disabled={!run}
      aria-label={t(text)}
      title={run ? fmtDateTime(run.created_at) : undefined}
      onClick={() => onOpen(run)}
    >
      {left && <i className={'bi ' + icon} aria-hidden="true"></i>}
      <span className="sqa-wide">{t(text)}</span>
      <span className="sqa-narrow">{t(short)}</span>
      {!left && <i className={'bi ' + icon} aria-hidden="true"></i>}
    </button>
  )
  return (
    <nav className="sqa-run-nav d-print-none" aria-label={t('runs.title')}>
      {step(before, 'last.previous', 'last.previousShort', 'bi-chevron-left', true)}
      <button type="button" className="btn btn-outline-secondary" onClick={onAll}>
        {t('last.runs')}
      </button>
      {step(after, 'last.next', 'last.nextShort', 'bi-chevron-right')}
    </nav>
  )
}
