import { useEffect, useRef, useState } from 'react'
import { useLang } from '../i18n.js'
import { useProof } from '../proof.js'
import { fmtDay } from '../time.js'

function info(row, t) {
  if (!row.runs) return t('site.noRun')
  return t(row.runs === 1 ? 'site.run' : 'site.runs', { n: row.runs, time: fmtDay(row.last, t) })
}

// Which website the page shows, in the head of a section: one or all. sites: siteList(), value '' = all. One without a proof is
// grey but can be chosen, its earlier results stay readable.
export default function SiteMenu({ sites, value, onChange }) {
  const { t } = useLang()
  const { missing } = useProof()
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  const button = useRef(null)
  const list = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const own = list.current.querySelector('[aria-selected="true"]') || list.current.querySelector('[role="option"]')
    if (own) own.focus()
    const outside = (e) => {
      if (!box.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  if (!sites.length) return null
  const close = () => {
    setOpen(false)
    button.current.focus()
  }
  const pick = (site) => {
    close()
    if (site !== value) onChange(site)
  }
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      close()
      return
    }
    const items = [...list.current.querySelectorAll('[role="option"]')]
    const at = items.indexOf(document.activeElement)
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    items[Math.max(0, Math.min(to, items.length - 1))].focus()
  }
  const option = (site, name, text) => (
    <button
      key={site || 'all'}
      type="button"
      role="option"
      aria-selected={value === site}
      className={'sqa-site-item' + (missing(site) ? ' sqa-unproven' : '')}
      onClick={() => pick(site)}
    >
      <i className={'bi ' + (value === site ? 'bi-check-circle-fill' : 'bi-circle')} aria-hidden="true"></i>
      <span>
        <strong>{name}</strong>
        {text && <small>{text}</small>}
        {missing(site) && <small className="sqa-unproven-text">{t('run.unverified')}</small>}
      </span>
    </button>
  )
  const single = sites.length === 1 && value === sites[0].site
  const text = (
    <span className={missing(value) ? 'sqa-unproven' : undefined}>
      <small>{missing(value) ? `${t('site.label')} · ${t('run.unverified')}` : t('site.label')}</small>
      <strong>{value || t('site.all')}</strong>
    </span>
  )
  // One website: nothing to choose, only its name.
  if (single)
    return (
      <div className="sqa-site">
        <div className="sqa-site-button">
          <i className="bi bi-globe2" aria-hidden="true"></i>
          {text}
        </div>
      </div>
    )
  return (
    <div className="sqa-site" ref={box}>
      <button ref={button} type="button" className="sqa-site-button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <i className={'bi ' + (value ? 'bi-globe2' : 'bi-collection')} aria-hidden="true"></i>
        {text}
        <i className="bi bi-chevron-down" aria-hidden="true"></i>
      </button>
      {open && (
        <div ref={list} className="sqa-site-menu" role="listbox" aria-label={t('site.label')} onKeyDown={onKeyDown}>
          {sites.map((r) => option(r.site, r.site, [r.label, info(r, t)].filter(Boolean).join(' · ')))}
          {option('', t('site.all'), '')}
        </div>
      )}
    </div>
  )
}
