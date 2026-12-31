import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { monitorTile } from '../areatile.js'
import { useLang } from '../i18n.js'
import { isSelf, verdictOf } from '../monitorstate.js'
import { Tile, Tiles } from './AreaTile.jsx'
import { percent } from './MonitorDetail.jsx'

const POLL_MS = 60000

// The monitoring on the overview: one tile, only when the user has checks or the dashboard itself has a problem. alone: no other section has a result yet.
export default function MonitorTile({ onOpen, alone = false }) {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .monitor()
        .then((r) => {
          if (alive) setData(r)
        })
        .catch(() => {
          if (alive) setData(null)
        })
    load()
    const id = setInterval(load, POLL_MS)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])
  if (!data || !data.checks || !data.checks.length) return null
  const v = verdictOf(data.checks, data.now)
  const own = data.checks.filter((c) => !isSelf(c))
  if (!own.length && !v.total) return null
  // Only the dashboard's own check is left: that says nothing about a website, so no share of reachable time either.
  const low = own.length ? monitorTile(own, v.state) : null
  const tile = (
    <Tile
      name="monitoring"
      label={t('sec.monitoring')}
      state={v.state}
      headline={t('mon.v.' + v.key)}
      onOpen={() => onOpen('monitoring')}
      number={low && { value: percent(low.up, lang), label: t(low.several ? 'tile.lowest' : 'tile.day'), position: low.position }}
      foot={own.length > 0 && t('tile.active', { n: own.filter((c) => !c.paused).length, max: own.length })}
    />
  )
  return alone ? <Tiles>{tile}</Tiles> : tile
}
