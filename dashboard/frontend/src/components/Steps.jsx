import { useEffect, useRef } from 'react'
import { useLang } from '../i18n.js'

// Head of a dialog in steps. names: what each step is about. A step already done is a button back to it.
export function StepsHead({ names, step, onStep }) {
  const { t } = useLang()
  const here = useRef(null)
  const first = useRef(true)
  useEffect(() => {
    // the button just pressed may be gone: the focus goes on with the new step
    if (!first.current) {
      here.current?.focus()
      here.current?.closest('.sqa-modal')?.scrollTo(0, 0)
    }
    first.current = false
  }, [step])
  return (
    <ol className="sqa-steps" aria-label={t('steps.label')}>
      {names.map((name, i) => (
        <li
          key={name}
          className={i === step ? 'active' : i < step ? 'done' : ''}
          aria-current={i === step ? 'step' : undefined}
          ref={i === step ? here : null}
          tabIndex={i === step ? -1 : undefined}
        >
          <span className="sqa-steps-no" aria-hidden="true">
            {i < step ? <i className="bi bi-check" aria-hidden="true" /> : i + 1}
          </span>
          {i < step ? (
            <button type="button" className="btn btn-link btn-sm p-0" onClick={() => onStep(i)}>
              {name}
            </button>
          ) : (
            <span>{name}</span>
          )}
        </li>
      ))}
    </ol>
  )
}

// Buttons below: the form is submitted on every step, the last one starts. blocked: this step has a mistake.
export function StepsFoot({ step, last, blocked, startLabel, onBack, onCancel }) {
  const { t } = useLang()
  return (
    <div className="sqa-steps-foot d-flex gap-2 p-3">
      <button type="button" className="btn btn-outline-secondary btn-sm me-auto" onClick={onCancel}>
        {t('trig.cancel')}
      </button>
      {step > 0 && (
        <button type="button" className="btn btn-outline-secondary btn-sm" onClick={onBack}>
          {t('steps.back')}
        </button>
      )}
      <button key={last ? 'start' : 'next'} type="submit" className="btn btn-primary btn-sm" disabled={blocked}>
        {last ? startLabel : t('steps.next')}
      </button>
    </div>
  )
}
