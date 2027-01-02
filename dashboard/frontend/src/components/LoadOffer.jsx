import { useState } from 'react'
import { useLang } from '../i18n.js'
import { api } from '../api.js'
import { requestErrText, runErrText } from '../runerror.js'
import { minutesAgreed, missingSources } from '../loadtest.js'
import { zoneName } from '../zones.js'

// Not every source of a load test started: go on with the others for fewer minutes, or stop for free.
// onStop: null = may only look.
export default function LoadOffer({ live, onStop, onAnswered }) {
  const { t } = useLang()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { params, offer } = live
  const missing = missingSources(params, offer).map(({ zone, missing: n, need }) =>
    need > 1 ? t('live.ask.some', { zone: zoneName(t, zone), n, need }) : zoneName(t, zone),
  )
  const goOn = () => {
    setBusy(true)
    setError('')
    api
      .loadContinue(live.run_uuid, offer.sources)
      .then((r) => (r.status === 'queued' ? onAnswered() : setError(runErrText(t, r.reason))))
      .catch((e) => setError(requestErrText(t, e && e.message)))
      .finally(() => setBusy(false))
  }
  return (
    <div className="alert alert-warning mb-3" role="alert" data-part="load-offer">
      <strong className="d-block mb-1">{t('live.ask.title')}</strong>
      <p className="mb-2">
        {t('live.ask.missing', { zones: missing.join(', ') })}{' '}
        {t('live.ask.rest', { users: offer.threads, n: offer.minutes, before: minutesAgreed(params, offer) })}
      </p>
      {onStop && (
        <div className="d-flex flex-wrap gap-2 mb-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || live.cancelling} onClick={goOn}>
            {t('live.ask.goOn')}
          </button>
          <button type="button" className="btn btn-outline-secondary btn-sm" disabled={busy || live.cancelling} onClick={onStop}>
            {t('live.ask.stop')}
          </button>
        </div>
      )}
      {error && <p className="text-danger mb-2">{error}</p>}
      <p className="small mb-0">{t('live.ask.later')}</p>
    </div>
  )
}
