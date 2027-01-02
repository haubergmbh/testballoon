import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { systemState } from '../servicelights.js'
import { Light } from './ResultBlocks.jsx'

const POLL_MS = 60000

// One number of the overview. onOpen: the whole box leads there.
export function Stat({ label, value, note, onOpen }) {
  const Box = onOpen ? 'button' : 'div'
  return (
    <div className="col-6 col-lg-3">
      <Box className={'sqa-card p-3 h-100' + (onOpen ? ' sqa-stat-link' : '')} {...(onOpen ? { type: 'button', onClick: onOpen } : {})}>
        <span className="d-block sqa-muted text-uppercase small">{label}</span>
        <span className="d-block fs-4 fw-semibold">{value}</span>
        {note && <span className="d-block small sqa-muted">{note}</span>}
      </Box>
    </div>
  )
}

export function SystemStat({ onOpen }) {
  const { t } = useLang()
  const [sys, setSys] = useState(null)
  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .status()
        .then((r) => {
          if (alive) setSys(systemState(r.services))
        })
        .catch(() => {
          if (alive) setSys(systemState([]))
        })
    load()
    const id = setInterval(load, POLL_MS)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])
  return (
    <Stat
      label={t('ov.system')}
      onOpen={onOpen}
      value={sys ? <Light state={sys.state} label={t('ov.system.' + sys.state)} /> : '…'}
      note={sys && sys.total > 0 && t('ov.systemNote', { n: sys.running, total: sys.total })}
    />
  )
}

// TestBalloon Turbine, our cloud engine: minutes left, or the way to its card in the settings. Only for administrators, like its settings.
export function EngineStat({ onSetup, onLoad }) {
  const { t } = useLang()
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    api
      .engine()
      .then((r) => {
        if (alive) setData(r)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  if (!data || !data.available) return null
  const label = (
    <>
      <i className="bi bi-fan" aria-hidden="true"></i> {t('ov.engine')}
    </>
  )
  const box = (value, note, go) => <Stat label={label} value={value} note={note} {...go} />
  if (!data.connected && !data.unreadable) return box(t('ov.engineRequest'), t('ov.engineNote'), { onOpen: onSetup })
  if (data.result !== 'ok') return box(t('conn.failed'), t('ov.engineCheck'), { onOpen: onSetup })
  return data.minutes == null
    ? box(t('conn.ok'), t('ov.engineNote'), { onOpen: onLoad })
    : box(`${data.minutes} ${t('ov.min')}`, t('ov.engineLeft'), { onOpen: onLoad })
}
