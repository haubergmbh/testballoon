import { useLang } from '../i18n.js'
import { StepsFoot, StepsHead } from './Steps.jsx'

// The start dialog of a load test: its steps on top, the step itself, and next to it what is about to start (side). On a narrow
// screen that stands below, in the last step above.
export default function LoadFrame({ title, names, step, blocked, onStep, onSubmit, onCancel, side, children }) {
  const { t } = useLang()
  const last = step >= names.length - 1
  return (
    <div className="sqa-modal-backdrop" onClick={onCancel} role="presentation">
      <div
        className={'sqa-card sqa-modal sqa-modal--steps sqa-loadstart' + (last ? ' sqa-loadstart--last' : '')}
        onClick={(e) => e.stopPropagation()}

        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <form onSubmit={onSubmit} noValidate>
          <div className="sqa-loadstart-head">
            <h2 className="h5 mb-0">{title}</h2>
            <StepsHead names={names} step={step} onStep={onStep} />
            <button type="button" className="btn-close" aria-label={t('nav.close')} onClick={onCancel} />
          </div>
          <div className="sqa-loadstart-grid">
            <div className="sqa-loadstart-main">{children}</div>
            <aside className="sqa-loadstart-side" aria-label={t('trig.sumTitle')}>
              <div>{side}</div>
            </aside>
          </div>
          <StepsFoot step={step} last={last} blocked={blocked} startLabel={t('trig.loadStart')} onBack={() => onStep(step - 1)} onCancel={onCancel} />
        </form>
      </div>
    </div>
  )
}
