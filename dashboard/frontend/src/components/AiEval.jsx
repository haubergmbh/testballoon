import { fmtTime } from './RunsTable.jsx'
import { AiText, AiVerdict } from './AiText.jsx'
import { PluginSlot } from './PluginView.jsx'
import { useLang } from '../i18n.js'

// AI evaluation of a run: read-only, clearly marked AI-generated, respects the
// soft-hide flag (the caller decides whether hidden rows are fetched via include_hidden). Rendered inside the
// run-detail drill-down — one card per eval (there is normally one per run; a re-run/retry can add more).
// The summary is model text; AiText shows its few formats as React text nodes, so there is no HTML-injection surface.
export default function AiEval({ evals, suite, readOnly = false }) {
  const { t } = useLang()
  const rows = Array.isArray(evals) ? evals : []
  if (rows.length === 0) return null
  return (
    <div className="mb-3">
      <div className="sqa-card">
        <div className="sqa-card-header d-flex align-items-center justify-content-between flex-wrap gap-2">
          <h2 className="h6 sqa-muted text-uppercase small mb-0">
            <i className="bi bi-stars me-1" aria-hidden="true"></i>
            {t('ai.evalTitle')}
          </h2>
          <span className="badge text-bg-light" title={t('ai.generatedTitle')}>
            {t('ai.generated')}
          </span>
        </div>
        <div className="sqa-card-body">
          {rows.map((e) => (
            <AiEvalEntry key={e.id} entry={e} suite={suite} readOnly={readOnly} />
          ))}
        </div>
      </div>
    </div>
  )
}

// One evaluation: verdict, model, tokens, time and the text. Also used by the comparison of runs.
export function AiEvalEntry({ entry: e, suite, readOnly = false }) {
  const { t } = useLang()
  return (
    <div className={'mb-3' + (e.hidden ? ' opacity-50' : '')}>
      <div className="d-flex align-items-center flex-wrap gap-2 mb-2">
        <AiVerdict verdict={e.verdict} />
        {e.hidden && (
          <span className="badge text-bg-secondary" title={t('ai.hiddenTitle')}>
            {t('ai.hidden')}
          </span>
        )}
        <span className="sqa-muted small">
          {e.model || t('ai.unknownModel')}
          {(e.tokens_in != null || e.tokens_out != null) && <> · {t('ai.tokens', { i: Number(e.tokens_in || 0), o: Number(e.tokens_out || 0) })}</>}
          {e.created_at && <> · {fmtTime(e.created_at)}</>}
        </span>
      </div>
      {e.summary_md ? (
        <>
          <AiText text={e.summary_md} />
          {!readOnly && <PluginSlot name="ai-answer" entry={e} suite={suite} />}
        </>
      ) : (
        <div className="sqa-muted small fst-italic">{t('ai.noText')}</div>
      )}
    </div>
  )
}
