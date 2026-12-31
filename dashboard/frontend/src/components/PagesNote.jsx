import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { findsPages, runTime } from '../pagecount.js'
import { withDefaults } from '../settingsdefaults.js'

// Start dialog: how many pages the run checks and how long that takes. Nothing while unknown or when it finds none by itself.
export default function PagesNote({ kind, targetUuid = '', entered = 0 }) {
  const { t, lang } = useLang()
  const [plan, setPlan] = useState({ most: 0, depth: 0 })
  const [exclude, setExclude] = useState([])
  useEffect(() => {
    if (!findsPages(kind)) return undefined
    let alive = true
    setPlan({ most: 0, depth: 0 })
    setExclude([])
    api
      .sqaConfigRead(kind, targetUuid)
      .then(async (r) => {
        const config = withDefaults(kind, r.config, r.meta || {})
        const most = Math.min(config.max_pages, r.meta?.max_pages || 1)
        if (alive) setPlan({ most, depth: config.max_depth })
        if (most < 2) return
        const { exclude: lists = {} } = await api.pages()
        const own = lists[config.target_domain] || (Object.keys(lists).length === 1 ? Object.values(lists)[0] : [])
        if (alive) setExclude(own)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [kind, targetUuid])
  if (plan.most < 2) return null
  const n = Math.max(plan.most, entered + 1)
  const time = runTime(kind, n, (v) => v.toLocaleString(lang))
  return (
    <p className="small sqa-muted mt-2 mb-0 text-break">
      {[
        t('pages.find', { n, time }),
        plan.depth > 0 && t(plan.depth === 1 ? 'pages.depth1' : 'pages.depth', { n: plan.depth }),
        exclude.length > 0 && t('pages.leftOut', { list: exclude.length > 3 ? exclude.slice(0, 3).join(', ') + ' …' : exclude.join(', ') }),
        t('pages.findWhere'),
      ]
        .filter(Boolean)
        .join(' ')}
    </p>
  )
}
