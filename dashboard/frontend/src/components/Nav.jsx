import { useState, useRef, useEffect, useCallback } from 'react'
import { useLang } from '../i18n.js'
import { LANGS } from '../langs.js'
import { inLanguage } from '../texts.js'
import { AREA_ICONS, areaOf } from '../areas.js'
import logo from '../../brand/logo.svg'
import logoSlogan from '../../brand/logo-slogan.svg'
import logoDark from '../../brand/logo-dark.svg'
import logoSloganDark from '../../brand/logo-slogan-dark.svg'
import { setHighContrast, setTheme, THEMES, useTheme } from '../theme.js'
import AreaMark from './AreaMark.jsx'
import { PluginSlot } from './PluginView.jsx'
import { SECTION_KEYS } from '../sectionlights.js'
import { RESULT_SECTIONS } from '../resultsections.js'

// Everything the user can tab to inside a nav container — used for the account-menu focus trap and the
// sidebar-tree arrow-key roving (nav always keyboard-operable).
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Navigation: the sections with their sub-pages in the sidebar, on the phone in a bar at the bottom with the
// sub-pages as pills (SubNav). Everything else, such as settings and sign out, is in the menu at the top right.

// Icon + i18n label key per view key (sections, children and account items share this map).
const META = {
  '': { icon: 'bi-grid-1x2', tkey: 'sec.overview' },
  smoke: { icon: AREA_ICONS.smoke, tkey: 'sec.qa' },
  load: { icon: AREA_ICONS.load, tkey: 'sec.performance' },
  security: { icon: AREA_ICONS.security, tkey: 'sec.security' },
  accessibility: { icon: AREA_ICONS.accessibility, tkey: 'sec.accessibility' },
  lighthouse: { icon: AREA_ICONS.lighthouse, tkey: 'sec.lighthouse' },
  monitoring: { icon: AREA_ICONS.monitoring, tkey: 'sec.monitoring' },
  runner: { icon: 'bi-cpu', tkey: 'sec.runner' },
  domains: { icon: 'bi-globe2', tkey: 'run.domains' },
  deleted: { icon: 'bi-trash3', tkey: 'del.record' },
  status: { icon: 'bi-activity', tkey: 'sec.status' },
  account: { icon: 'bi-person', tkey: 'sec.account' },
  settings: { icon: 'bi-gear', tkey: 'sec.settings' },
  ...Object.fromEntries(
    ['smoke', 'load', 'security', 'accessibility', 'lighthouse'].map((s) => ['compare-' + s, { icon: 'bi-layout-split', tkey: 'sub.compare' }]),
  ),
  'tests-smoke': { icon: 'bi-card-checklist', tkey: 'sub.tests' },
  'tests-load': { icon: 'bi-card-checklist', tkey: 'sub.tests' },
  ...Object.fromEntries(
    ['smoke', 'load', 'security', 'accessibility', 'lighthouse'].map((s) => ['reports-' + s, { icon: 'bi-file-earmark-arrow-down', tkey: 'sub.reports' }]),
  ),
  'settings-smoke': { icon: 'bi-sliders', tkey: 'sub.settings' },
  'settings-load': { icon: 'bi-sliders', tkey: 'sub.settings' },
  'settings-security': { icon: 'bi-sliders', tkey: 'sub.settings' },
  'settings-accessibility': { icon: 'bi-sliders', tkey: 'sub.settings' },
  'settings-lighthouse': { icon: 'bi-sliders', tkey: 'sub.settings' },
}

function LangSwitch() {
  const { lang, setLang, t } = useLang()
  return (
    <label className="sqa-langswitch d-inline-flex align-items-center gap-1" title={t('nav.lang')}>
      <i className="bi bi-translate" aria-hidden="true"></i>
      <span className="visually-hidden">{t('nav.lang')}</span>
      <select
        className="form-select form-select-sm"
        style={{ width: 'auto' }}
        value={lang}
        onChange={(e) => setLang(e.target.value)}
        aria-label={t('nav.lang')}
      >
        {LANGS.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  )
}

function ThemeSwitch() {
  const { t } = useLang()
  const { choice, high } = useTheme()
  return (
    <div className="sqa-themeswitch">
      <label className="d-flex align-items-center gap-2">
        <i className="bi bi-circle-half" aria-hidden="true"></i>
        <span className="visually-hidden">{t('nav.theme')}</span>
        <select className="form-select form-select-sm" value={choice} onChange={(e) => setTheme(e.target.value)}>
          {THEMES.map((k) => (
            <option key={k} value={k}>
              {t('nav.theme.' + k)}
            </option>
          ))}
        </select>
      </label>
      <label className="form-check form-switch mb-0">
        <input className="form-check-input" type="checkbox" role="switch" checked={high} onChange={(e) => setHighContrast(e.target.checked)} />
        <span className="form-check-label">{t('nav.contrast')}</span>
      </label>
    </div>
  )
}

const label = (t, key, fallback) => (META[key] ? t(META[key].tkey) : fallback)
const sectionIcon = (key) => (Object.hasOwn(AREA_ICONS, key) ? <AreaMark name={key} /> : <i className={'bi ' + icon(key)} aria-hidden="true"></i>)
const icon = (key, own) => (META[key] ? META[key].icon : own || 'bi-dot')
// A section "owns" the active view when it is the active view itself or one of its children is.
const sectionActive = (s, active) => active === s.key || (s.children || []).some((c) => c.key === active)

// Sub-item pills shown on phones at the top of the content column — the mobile counterpart to the desktop
// sidebar tree. Renders only when the active view belongs to a section that has children; otherwise null.
// The first pill ("Overview") returns to the section's own landing view so the sub-pages always have a back path.
export function SubNav({ sections, active, onSelect }) {
  const { t } = useLang()
  const section = sections.find((s) => (s.children || []).length && sectionActive(s, active))
  if (!section) return null
  const items = [{ key: section.key, tkey: 'sub.overview' }, ...section.children]
  return (
    <nav className="sqa-subnav d-lg-none" data-area={areaOf(section.key) || undefined} aria-label={label(t, section.key, section.label)}>
      {items.map((it) => (
        <button
          key={it.key || 'all'}
          type="button"
          className={'sqa-subnav-item' + (active === it.key ? ' active' : '')}
          aria-current={active === it.key ? 'page' : undefined}
          onClick={() => onSelect(it.key)}
        >
          <i className={'bi ' + icon(it.key, it.icon)} aria-hidden="true"></i>
          <span>{it.tkey ? t(it.tkey) : label(t, it.key, it.label)}</span>
        </button>
      ))}
    </nav>
  )
}

// Name of the open page, with its section in front: "QA · Tests".
export function pageName(t, sections, accountItems, active) {
  const section = sections.find((s) => sectionActive(s, active)) || accountItems.find((s) => s.key === active)
  if (!section) return ''
  const child = (section.children || []).find((c) => c.key === active)
  return [section, child]
    .filter(Boolean)
    .map((p) => label(t, p.key, p.label))
    .join(' · ')
}

// Head of every page of an area: mark and name with the sub-page, on the start page the question it answers. children: the choice of the website.
// name: the name of the page (pageName). A page outside the areas shows its own title, there the heading is only read out.
export function AreaHead({ sections, active, name, children }) {
  const { t } = useLang()
  const section = sections.find((s) => Object.hasOwn(AREA_ICONS, s.key) && sectionActive(s, active))
  if (!section)
    return (
      <h1 id="page-title" tabIndex={-1} className="visually-hidden">
        {name || 'TestBalloon'}
      </h1>
    )
  const child = (section.children || []).find((c) => c.key === active)
  return (
    <div className="sqa-area-head" data-area={section.key}>
      <AreaMark name={section.key} large />
      <div className="sqa-area-title">
        <h1 id="page-title" tabIndex={-1} className="h5 mb-0">
          {label(t, section.key, section.label)}
          {child && <span className="fw-normal"> · {label(t, child.key, child.label)}</span>}
        </h1>
        {!child && Object.hasOwn(SECTION_KEYS, section.key) && <div className="small sqa-muted">{t(RESULT_SECTIONS[SECTION_KEYS[section.key]].question)}</div>}
      </div>
      {children}
    </div>
  )
}

export default function TopNav({ sections, accountItems, active, onSelect, passwordUrl, dialogs = [], onDialog, edition }) {
  const { t, lang } = useLang()
  const dark = useTheme().theme === 'dark'
  const [menuOpen, setMenuOpen] = useState(false) // account/global burger (both viewports)
  const [toggled, setToggled] = useState({}) // sidebar groups opened (true) or closed (false) by hand, the others follow the open page
  const burgerRef = useRef(null) // the trigger — focus returns here when the menu closes
  const menuRef = useRef(null) // the dropdown — focus is trapped inside while it is open

  // Close the account menu and (by default) restore focus to the burger that opened it, so keyboard users are
  // never stranded on a removed element (Escape, backdrop, Tab-exit all route through here).
  const closeMenu = useCallback((returnFocus = true) => {
    setMenuOpen(false)
    if (returnFocus && burgerRef.current) burgerRef.current.focus()
  }, [])

  // On open, move focus to the first item in the menu; nothing to do on close (closeMenu handles the restore).
  useEffect(() => {
    if (!menuOpen || !menuRef.current) return
    const first = menuRef.current.querySelector(FOCUSABLE)
    if (first) first.focus()
  }, [menuOpen])

  // Escape closes; Tab/Shift+Tab wrap inside the dropdown (focus trap) so the menu owns keyboard focus while open.
  function onMenuKeyDown(e) {
    if (e.key === 'Escape') {
      e.stopPropagation()
      closeMenu()
      return
    }
    if (e.key !== 'Tab' || !menuRef.current) return
    const items = [...menuRef.current.querySelectorAll(FOCUSABLE)]
    if (!items.length) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  // Sidebar tree: Arrow Up/Down rove focus between the (already tab-reachable) item buttons, so the tree is
  // navigable without a mouse the way a tree widget is expected to behave.
  function onSidenavKeyDown(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = [...e.currentTarget.querySelectorAll('button')]
    const i = items.indexOf(document.activeElement)
    if (i === -1) return
    e.preventDefault()
    const next = e.key === 'ArrowDown' ? items[i + 1] : items[i - 1]
    if (next) next.focus()
  }

  function pick(key) {
    onSelect(key)
    setMenuOpen(false)
  }
  // A closed group opens again when the user comes back to its section from another one.
  const current = sections.find((s) => sectionActive(s, active))?.key
  const [lastSection, setLastSection] = useState(current)
  if (current !== lastSection) {
    setLastSection(current)
    if (toggled[current] === false) setToggled({ ...toggled, [current]: undefined })
  }

  // The account/global menu — identical content on desktop and phone (all targets reachable on mobile).
  const accountMenu = (
    <>
      <PluginSlot name="account-menu" />
      {accountItems.map((it) => (
        <button
          key={it.key}
          type="button"
          className={'sqa-menu-item' + (active === it.key ? ' active' : '')}
          aria-current={active === it.key ? 'page' : undefined}
          onClick={() => pick(it.key)}
        >
          <i className={'bi ' + icon(it.key, it.icon)} aria-hidden="true"></i>
          <span>{label(t, it.key, it.label)}</span>
        </button>
      ))}
      {/* Dialogs of the plugins. */}
      {dialogs.map((d) => (
        <button
          key={d.key}
          type="button"
          className="sqa-menu-item"
          onClick={() => {
            setMenuOpen(false)
            onDialog(d.key)
          }}
        >
          <i className={'bi ' + d.icon} aria-hidden="true"></i>
          <span>{inLanguage(d.label, lang)}</span>
        </button>
      ))}
      {/* Local admin only: server-rendered change-password page. */}
      {passwordUrl && (
        <a className="sqa-menu-item" href={passwordUrl}>
          <i className="bi bi-key" aria-hidden="true"></i>
          <span>{t('nav.password')}</span>
        </a>
      )}
      <div className="sqa-menu-sep" />
      <div className="sqa-menu-item sqa-menu-static">
        <LangSwitch />
      </div>
      <div className="sqa-menu-item sqa-menu-static">
        <ThemeSwitch />
      </div>
      {/* Single-logout: clears the session of this dashboard, then ends the one of the control, if there is one. */}
      <a className="sqa-menu-item" href="/logout">
        <i className="bi bi-box-arrow-right" aria-hidden="true"></i>
        <span>{t('nav.signout')}</span>
      </a>
    </>
  )

  return (
    <>
      <header className="sqa-topnav">
        <div className="sqa-topnav-inner">
          <span className="sqa-brand">
            {/* The slogan needs room to be readable, so a phone gets the logo without it. */}
            <picture>
              <source media="(max-width: 575.98px)" srcSet={dark ? logoDark : logo} />
              <img className="sqa-logo" src={dark ? logoSloganDark : logoSlogan} alt="TestBalloon" />
            </picture>
            <span className="sqa-edition">
              {edition && t(edition)} <small>{import.meta.env.VITE_DASHBOARD_VERSION || 'dev'}</small>
            </span>
          </span>
          {/* One burger for the account/global menu — visible on every viewport. */}
          <button
            ref={burgerRef}
            type="button"
            className="btn btn-sm btn-outline-secondary sqa-burger"
            aria-expanded={menuOpen}
            aria-controls="sqa-account-menu"
            aria-label={t('nav.menu')}
            onClick={() => (menuOpen ? closeMenu(false) : setMenuOpen(true))}
          >
            <i className={'bi ' + (menuOpen ? 'bi-x-lg' : 'bi-list')} aria-hidden="true"></i>
          </button>
        </div>
        <PluginSlot name="banner" />
      </header>

      {/* Account/global dropdown (both viewports). A full-screen backdrop closes it on an outside tap. */}
      {menuOpen && (
        <div className="sqa-menu-backdrop" onClick={() => closeMenu()} role="presentation">
          <nav
            ref={menuRef}
            id="sqa-account-menu"
            className="sqa-menu-dropdown"
            aria-label={t('nav.main')}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={onMenuKeyDown}
          >
            {accountMenu}
          </nav>
        </div>
      )}

      {/* Desktop: left sidebar area nav, rendered as an expandable tree. */}
      <nav className="sqa-sidenav d-none d-lg-flex" aria-label={t('nav.sections')} onKeyDown={onSidenavKeyDown}>
        {sections.map((s) => {
          const kids = s.children || []
          const inside = sectionActive(s, active)
          const open = kids.length > 0 && (toggled[s.key] ?? inside)
          // Closed, the section stands for its open sub-page.
          const marked = active === s.key || (inside && !open)
          return (
            <div key={s.key || 'all'} className="sqa-sidenav-group" data-area={areaOf(s.key) || undefined}>
              <div className={'sqa-sidenav-item' + (marked ? ' active' : '')}>
                <button
                  type="button"
                  className="sqa-sidenav-label"
                  aria-current={active === s.key ? 'page' : marked ? 'true' : undefined}
                  onClick={() => pick(s.key)}
                >
                  {sectionIcon(s.key)}
                  <span>{label(t, s.key, s.label)}</span>
                </button>
                {kids.length > 0 && (
                  <button
                    type="button"
                    className="sqa-sidenav-caret"
                    aria-expanded={open}
                    aria-label={t('nav.toggle', { name: label(t, s.key, s.label) })}
                    onClick={() => setToggled({ ...toggled, [s.key]: !open })}
                  >
                    <i className={'bi ' + (open ? 'bi-chevron-down' : 'bi-chevron-right')} aria-hidden="true"></i>
                  </button>
                )}
              </div>
              {open &&
                kids.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    className={'sqa-sidenav-child' + (active === c.key ? ' active' : '')}
                    aria-current={active === c.key ? 'page' : undefined}
                    onClick={() => pick(c.key)}
                  >
                    <i className={'bi ' + icon(c.key, c.icon)} aria-hidden="true"></i>
                    <span>{label(t, c.key, c.label)}</span>
                  </button>
                ))}
            </div>
          )
        })}
      </nav>

      {/* Phone/tablet: fixed bottom bar with ALL product sections (no overflow). Sub-items surface as pills
          (SubNav) at the top of the content column. */}
      <nav className="sqa-bottomnav d-lg-none" aria-label={t('nav.sections')}>
        {sections.map((s) => (
          <button
            key={s.key || 'all'}
            type="button"
            className={'sqa-bottomnav-item' + (sectionActive(s, active) ? ' active' : '')}
            aria-current={sectionActive(s, active) ? 'page' : undefined}
            onClick={() => pick(s.key)}
          >
            {sectionIcon(s.key)}
            <span>{label(t, s.key, s.label)}</span>
          </button>
        ))}
      </nav>
    </>
  )
}
