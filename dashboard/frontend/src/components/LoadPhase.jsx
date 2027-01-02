import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { clock } from '../loadlive.js'
import { fmtParts } from '../time.js'

const JUST_S = 60 // so long a test says that it has just begun

// Does stopping cost whole blocks of five minutes? Only accounts with a minimum duration count that way.
function useBlocks(ask) {
  const [blocks, setBlocks] = useState(false)
  useEffect(() => {
    if (!ask) return undefined
    let alive = true
    api
      .loadZones()
      .then((r) => alive && setBlocks((r.rates || []).some((x) => x.least)))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [ask])
  return blocks
}

// Where an open load test stands, in one box: dashed and light while no load runs, filled from the first load on. The browser tab says it
// too, because people wait elsewhere. at: seconds of load so far. pays: the test uses minutes. children: the stop button.
export default function LoadPhase({ live, phase, own, at, pays, children }) {
  const { t } = useLang()
  const began = phase !== 'waiting' && phase !== 'starting'
  const running = phase === 'running'
  const blocks = useBlocks(pays && !!children)
  const { duration } = live.params
  const shown = Math.min(at, duration)
  const tab = live.cancelling ? '' : t(began ? 'live.tab.running' : 'live.tab.waiting', { target: live.target })
  useEffect(() => {
    if (!tab) return undefined
    const before = document.title
    document.title = tab
    return () => {
      document.title = before
    }
  }, [tab])
  return (
    <div className={'sqa-phase mb-3' + (began ? ' sqa-phase--on' : '')} data-part="live-phase">
      <i className={'bi sqa-phase-icon ' + (began ? 'bi-play-circle-fill' : 'bi-hourglass-split')} aria-hidden="true"></i>
      <div className="sqa-phase-text">
        {/* Only the heading is read out when it changes, not the time that runs. */}
        <h3 className="h5 fw-bold mb-1" role="status">
          {t(running && at < JUST_S ? 'live.phase.begins' : 'live.phase.' + phase)}
        </h3>
        {!began && !own && !live.offer && <div>{t('live.startHint')}</div>}
        {at > 0 && (
          <div>
            {live.started && t('live.since', { time: fmtParts(live.started).time }) + ' · '}
            {t('live.time', { at: clock(shown), of: clock(duration) })}
          </div>
        )}
      </div>
      {began && (
        <div
          className="progress sqa-live-progress"
          role="progressbar"
          aria-label={t('load.duration')}
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={Math.round((100 * shown) / duration)}
        >
          <div className="progress-bar" style={{ width: (100 * shown) / duration + '%' }}></div>
        </div>
      )}
      <div className="sqa-phase-foot">
        {!own && !began && <span>{t('live.freeUntil')}</span>}
        {running && blocks && <span>{t('live.stopCosts')}</span>}
        {children}
      </div>
    </div>
  )
}
