import { useState, useEffect } from 'react'
import { api } from '../api.js'
import { isAway, loadWhenBack } from '../whenback.js'
import { useLang } from '../i18n.js'
import { LOAD_BOUNDS, USERS_PER_SOURCE } from '../loadtest.js'
import { LoadSettingDuration } from './LoadDuration.jsx'
import { LH_SCORES, applySettings, defaultsFor, hasDefaults, resetConfig, settingsOf, withDefaults } from '../settingsdefaults.js'
import { PluginSlot } from './PluginView.jsx'
import { FieldLabel } from './Help.jsx'
import SettingsCard from './SettingsCard.jsx'
import PageExcludes from './PageExcludes.jsx'
import { DEPTHS, runTime, validCount } from '../pagecount.js'

// the per-test-kind configs (qa/performance/security/accessibility/lighthouse) are per-target.

// RunSettings — the run settings: one card per entry of `kinds`, open at once. Each loads
// its config + meta (zones / crawler cap) and writes over api.sqaConfig*. The sealed target-login
// password is never shown. `local`: only the fields the local runner uses.
const ERR = {
  required: 'rs.errRequired',
  invalid: 'rs.errInvalid',
  toomany: 'rs.errToomany',
  range: 'rs.errRange',
  locked: 'rs.errLocked',
  taken: 'rs.errTaken',
}

// Map a QA target preset (sourced from the app-type registry via meta.qa_presets) to a localised label.
// Unknown values (a future target type added server-side) fall back to a capitalised value so the offer
// never breaks on a new preset the client doesn't know yet.
function presetLabel(t, value) {
  const key = { generic: 'rs.presetGeneric', moodle: 'rs.presetMoodle', wordpress: 'rs.presetWordpress' }[value]
  return key ? t(key) : value.charAt(0).toUpperCase() + value.slice(1)
}

const WCAG = { wcag2a: 'WCAG 2.0 A', wcag21a: 'WCAG 2.1 A', wcag21aa: 'WCAG 2.1 AA', wcag22aa: 'WCAG 2.2 AA' }

export default function RunSettings({ kinds, local = false, targetUuid, readOnly = false }) {
  const { t, lang } = useLang()
  const [state, setState] = useState({}) // kind -> {loading, waiting, config, meta, errors, saving, saved, formError}
  // switching the active target invalidates the loaded per-kind config — re-read the
  // chosen target's settings.
  useEffect(() => {
    setState({})
    const stops = kinds.map(load)
    return () => stops.forEach((stop) => stop())
  }, [targetUuid, kinds.join()]) // eslint-disable-line react-hooks/exhaustive-deps -- load() only closes over these

  const patch = (kind, upd) => setState((s) => ({ ...s, [kind]: { ...(s[kind] || {}), ...upd } }))
  const setField = (kind, field, value) =>
    setState((s) => {
      const cur = s[kind] || {}
      return {
        ...s,
        [kind]: {
          ...cur,
          config: { ...(cur.config || {}), [field]: value },
          errors: { ...(cur.errors || {}), [field]: undefined },
          saved: false,
          reset: false,
        },
      }
    })

  const load = (kind) => {
    patch(kind, { loading: true, loadError: false })
    return loadWhenBack(() => api.sqaConfigRead(kind, targetUuid), {
      onData: (r) => {
        const config = withDefaults(kind, r.config, r.meta || {})
        patch(kind, {
          loading: false,
          waiting: !!r.offline,
          loadError: false,
          config,
          stored: config,
          meta: r.meta || {},
          errors: {},
          reset: false,
          formError: '',
        })
      },
      onWait: () => patch(kind, { waiting: true }),
      // No form without the stored values: saving it would overwrite them.
      onFail: () => patch(kind, { loading: false, waiting: false, loadError: true }),
    })
  }

  // Only fills the form; nothing changes until it is saved.
  const reset = (kind) =>
    setState((s) => {
      const cur = s[kind] || {}
      return { ...s, [kind]: { ...cur, config: resetConfig(kind, cur.config, cur.meta), errors: {}, saved: false, reset: true, formError: '' } }
    })

  const save = (kind, config = (state[kind] || {}).config || {}) => {
    patch(kind, { config, saving: true, saved: false, reset: false, formError: '' })
    api
      .sqaConfigWrite(kind, config, targetUuid)
      .then((r) => {
        if (r.status === 'ok') {
          patch(kind, { saving: false, saved: true, errors: {}, stored: config })
        } else if (r.status === 'invalid') patch(kind, { saving: false, errors: r.errors || {} })
        else patch(kind, { saving: false, formError: t('rs.saveFailed') })
      })
      .catch((e) => patch(kind, { saving: false, formError: t(isAway(e) ? 'rs.saveAway' : 'rs.saveFailed') }))
  }

  const fieldErr = (kind, field) => {
    const code = (state[kind]?.errors || {})[field]
    return code ? t(ERR[code] || 'rs.errInvalid') : ''
  }
  const errLine = (kind, field) => {
    const msg = fieldErr(kind, field)
    return msg ? <div className="text-danger small mt-1">{msg}</div> : null
  }

  return (
    <div>
      {kinds.map((kind) => {
        const s = state[kind] || {}
        return (
          <SettingsCard key={kind} title={t('rs.' + kind)} defaultOpen>
            {s.loadError ? (
              <p className="text-danger mb-0" role="alert">
                {t('rs.loadFailed')}
              </p>
            ) : s.waiting ? ( // to look at until the control answers, never to change
              <>
                <p className="sqa-muted" role="status">
                  {t('rs.away')}
                </p>
                {s.config && <fieldset disabled>{renderKindSection(kind, s)}</fieldset>}
              </>
            ) : s.loading || !s.config ? ( // never editable before the stored values are there
              <p className="sqa-muted mb-0">{t('runs.loading')}</p>
            ) : (
              renderKindSection(kind, s)
            )}
          </SettingsCard>
        )
      })}
    </div>
  )

  // --- section renderers (closures over t / state helpers) ---

  function savedBadge(s) {
    if (s.formError) return <span className="text-danger small ms-2">{s.formError}</span>
    if (s.saved) return <span className="text-success small ms-2">{t('rs.saved')} ✓</span>
    return null
  }

  function saveButton(kind, s) {
    // What a reset leaves alone, where the form has it.
    const kept = !local && kind === 'qa' ? 'rs.resetKeepsLogin' : ''
    return (
      <>
        <div className="d-flex flex-wrap align-items-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={!!s.saving} onClick={() => save(kind)}>
            {s.saving ? t('rs.saving') : t('rs.save')}
          </button>
          {hasDefaults(kind) && (
            <button type="button" className="btn btn-outline-secondary btn-sm" disabled={!!s.saving} onClick={() => reset(kind)}>
              {t('rs.reset')}
            </button>
          )}
          {savedBadge(s)}
        </div>
        <div className="small sqa-muted mt-2" role="status">
          {s.reset && [t('rs.resetDone'), kept && t(kept)].filter(Boolean).join(' ')}
        </div>
      </>
    )
  }

  function zoneField(kind, s) {
    const zones = s.meta?.zones || []
    if (kind === 'performance' || !zones.length) return null // a load test: chosen at the start
    const cfg = s.config || {}
    return (
      <div className="mb-3">
        <FieldLabel htmlFor={kind + '-zone'} help={t('help.zone')}>
          {t('rs.zone')}
        </FieldLabel>
        <select id={kind + '-zone'} className="form-select" value={cfg.zone || ''} onChange={(e) => setField(kind, 'zone', e.target.value)}>
          <option value="">{t('rs.zoneDefault')}</option>
          {zones.map((z) => (
            <option key={z.uuid} value={z.uuid}>
              {z.name}
            </option>
          ))}
        </select>
        {errLine(kind, 'zone')}
      </div>
    )
  }

  function credsFields(kind, s) {
    const cfg = s.config || {}
    return (
      <>
        <div className="mb-3">
          <FieldLabel htmlFor="qa-username" help={t('help.qa.username')}>
            {t('rs.username')}
          </FieldLabel>
          <input
            id="qa-username"
            type="text"
            className="form-control"
            value={cfg.username || ''}
            onChange={(e) => setField(kind, 'username', e.target.value)}
          />
        </div>
        <div className="mb-3">
          <FieldLabel htmlFor="qa-password" help={t('help.qa.password')}>
            {t('rs.password')}
          </FieldLabel>
          <input
            id="qa-password"
            type="password"
            className="form-control"
            autoComplete="new-password"
            value={cfg.password || ''}
            onChange={(e) => setField(kind, 'password', e.target.value)}
          />
          {cfg.has_password && <div className="form-text">{t('rs.passwordSet')}</div>}
        </div>
      </>
    )
  }

  function renderKindSection(kind, s) {
    const cfg = s.config || {}
    const urls = Array.isArray(cfg.crawler_urls) ? cfg.crawler_urls.join('\n') : cfg.crawler_urls || ''
    const settings = settingsOf(kind, cfg)
    return (
      <>
        <PluginSlot
          name="tool-settings"
          kind={kind}
          settings={settings}
          defaults={settingsOf(kind, defaultsFor(kind, s.meta))}
          dirty={JSON.stringify(cfg) !== JSON.stringify(s.stored)}
          busy={!!s.saving}
          readOnly={readOnly}
          onApply={(next) => save(kind, applySettings(kind, cfg, next, s.meta))}
        />
        {local ? (
          <p className="sqa-muted small">{t('rs.localHint')}</p>
        ) : (
          <div className="mb-3">
            <FieldLabel htmlFor={kind + '-path'} help={t('help.path')}>
              {t('rs.targetPath')}
            </FieldLabel>
            <input
              id={kind + '-path'}
              type="text"
              className="form-control"
              value={cfg.target_path || '/'}
              placeholder="/"
              onChange={(e) => setField(kind, 'target_path', e.target.value)}
            />
            {errLine(kind, 'target_path')}
          </div>
        )}

        {kind === 'qa' && (
          <>
            {credsFields(kind, s)}
            <div className="mb-3">
              <FieldLabel htmlFor="qa-preset" help={t('help.qa.preset')}>
                {t('rs.preset')}
              </FieldLabel>
              <select id="qa-preset" className="form-select" value={cfg.preset || 'generic'} onChange={(e) => setField(kind, 'preset', e.target.value)}>
                {(s.meta?.qa_presets || ['generic', 'moodle', 'wordpress']).map((p) => (
                  <option key={p} value={p}>
                    {presetLabel(t, p)}
                  </option>
                ))}
              </select>
              {errLine(kind, 'preset')}
            </div>
            {cfg.preset === 'moodle' && (
              <div className="mb-3">
                <FieldLabel htmlFor="qa-role" help={t('help.qa.role')}>
                  {t('rs.role')}
                </FieldLabel>
                <select id="qa-role" className="form-select" value={cfg.role || ''} onChange={(e) => setField(kind, 'role', e.target.value)}>
                  <option value="">{t('rs.roleNone')}</option>
                  <option value="student">{t('rs.roleStudent')}</option>
                  <option value="trainer">{t('rs.roleTrainer')}</option>
                  <option value="admin">{t('rs.roleAdmin')}</option>
                </select>
              </div>
            )}
            <div className="mb-3">
              <FieldLabel htmlFor="qa-urls" help={t('help.qa.crawlerUrls', { n: s.meta?.max_crawler_urls || 0 })}>
                {t('rs.crawlerUrls')}
              </FieldLabel>
              <textarea id="qa-urls" className="form-control" rows={5} value={urls} onChange={(e) => setField(kind, 'crawler_urls', e.target.value)} />
              {errLine(kind, 'crawler_urls')}
            </div>
          </>
        )}

        {kind === 'performance' && (
          <div className="row g-2 mb-3">
            {['threads', 'rampup'].map((f) => (
              <div className="col-sm-4" key={f}>
                <FieldLabel htmlFor={'load-set-' + f} help={t('help.load.' + f)}>
                  {t('rs.' + f, { min: LOAD_BOUNDS[f][0], max: f === 'threads' ? USERS_PER_SOURCE : LOAD_BOUNDS[f][1] })}
                </FieldLabel>
                <input
                  id={'load-set-' + f}
                  type="number"
                  className="form-control"
                  value={cfg[f] ?? ''}
                  onChange={(e) => setField(kind, f, e.target.value === '' ? '' : Number(e.target.value))}
                />
                {errLine(kind, f)}
              </div>
            ))}
            <LoadSettingDuration value={cfg.duration} onChange={(v) => setField(kind, 'duration', v)} error={errLine(kind, 'duration')} />
          </div>
        )}

        {s.meta?.max_pages > 1 && (
          <div className="mb-3">
            <FieldLabel htmlFor={kind + '-max-pages'} help={t('help.maxPages')}>
              {t('rs.maxPages')}
            </FieldLabel>
            <input
              id={kind + '-max-pages'}
              type="number"
              className="form-control"
              min={1}
              max={s.meta.max_pages}
              value={cfg.max_pages}
              aria-describedby={kind + '-max-pages-hint'}
              onChange={(e) => setField(kind, 'max_pages', e.target.value === '' ? '' : Number(e.target.value))}
            />
            <div id={kind + '-max-pages-hint'} className="form-text">
              {!validCount(cfg.max_pages, s.meta.max_pages)
                ? t('rs.maxPagesRange', { most: s.meta.max_pages })
                : cfg.max_pages === 1
                  ? t('rs.maxPages1')
                  : t('rs.maxPagesTime', { time: runTime(kind, cfg.max_pages, (v) => v.toLocaleString(lang)) })}
            </div>
            {errLine(kind, 'max_pages')}
            {cfg.max_pages !== 1 && (
              <div className="mt-3">
                <FieldLabel htmlFor={kind + '-max-depth'} help={t('help.maxDepth')}>
                  {t('rs.maxDepth')}
                </FieldLabel>
                <select
                  id={kind + '-max-depth'}
                  className="form-select"
                  value={cfg.max_depth}
                  onChange={(e) => setField(kind, 'max_depth', Number(e.target.value))}
                >
                  {DEPTHS.map((n) => (
                    <option key={n} value={n}>
                      {t(n === 0 ? 'rs.maxDepth0' : n === 1 ? 'rs.maxDepth1' : 'rs.maxDepthN', { n })}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {kind === 'accessibility' && (
          <div className="mb-3">
            <FieldLabel htmlFor="acc-preset" help={t('help.acc.preset')}>
              {t('rs.accPreset')}
            </FieldLabel>
            <select id="acc-preset" className="form-select" value={cfg.preset || 'wcag21aa'} onChange={(e) => setField(kind, 'preset', e.target.value)}>
              {Object.keys(WCAG).map((p) => (
                <option key={p} value={p}>
                  {WCAG[p]}
                </option>
              ))}
            </select>
            {errLine(kind, 'preset')}
          </div>
        )}

        {kind === 'lighthouse' &&
          (() => {
            // One budgets object carries BOTH the score minimums and the CWV maximums; an empty
            // field = null = record-only for that key. Keys match the runner/validator exactly (best-practices
            // with a hyphen; cwv keys lcp_ms/cls/tbt_ms/fcp_ms/si_ms).
            const budgets = cfg.budgets && typeof cfg.budgets === 'object' ? cfg.budgets : {}
            const setBudget = (key, raw) => setField(kind, 'budgets', { ...budgets, [key]: raw === '' ? null : Number(raw) })
            const scoreKeys = LH_SCORES
            const cwvKeys = [
              ['lcp_ms', 'rs.lh.lcp'],
              ['cls', 'rs.lh.cls'],
              ['tbt_ms', 'rs.lh.tbt'],
              ['fcp_ms', 'rs.lh.fcp'],
              ['si_ms', 'rs.lh.si'],
            ]
            return (
              <>
                <div className="mb-3">
                  <FieldLabel htmlFor="lh-device" help={t('help.lh.formFactor')}>
                    {t('rs.lh.formFactor')}
                  </FieldLabel>
                  <select
                    id="lh-device"
                    className="form-select"
                    value={cfg.form_factor || 'mobile'}
                    onChange={(e) => setField(kind, 'form_factor', e.target.value)}
                  >
                    <option value="mobile">{t('rs.lh.mobile')}</option>
                    <option value="desktop">{t('rs.lh.desktop')}</option>
                  </select>
                  {errLine(kind, 'form_factor')}
                </div>
                <div className="mb-3" role="group" aria-labelledby="lh-categories">
                  <FieldLabel id="lh-categories" help={t('help.lh.categories')}>
                    {t('rs.lh.categories')}
                  </FieldLabel>
                  {scoreKeys.map((cat) => (
                    <div className="form-check" key={cat}>
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id={'lhcat-' + cat}
                        checked={(cfg.categories || []).includes(cat)}
                        onChange={(e) => {
                          const cur = Array.isArray(cfg.categories) ? cfg.categories : []
                          setField(kind, 'categories', e.target.checked ? [...cur, cat] : cur.filter((c) => c !== cat))
                        }}
                      />
                      <label className="form-check-label" htmlFor={'lhcat-' + cat}>
                        {t('rs.lh.cat.' + cat)}
                      </label>
                    </div>
                  ))}
                  {errLine(kind, 'categories')}
                </div>
                <div className="mb-3" role="group" aria-labelledby="lh-score-budget">
                  <FieldLabel id="lh-score-budget" help={t('help.lh.scoreBudget')}>
                    {t('rs.lh.scoreBudget')}
                  </FieldLabel>
                  <div className="row g-2">
                    {scoreKeys.map((k) => (
                      <div className="col-6 col-sm-3" key={k}>
                        <label className="form-label small" htmlFor={'lh-min-' + k}>
                          {t('rs.lh.cat.' + k)}
                        </label>
                        <input
                          id={'lh-min-' + k}
                          type="number"
                          className="form-control form-control-sm"
                          min="0"
                          max="100"
                          value={budgets[k] ?? ''}
                          onChange={(e) => setBudget(k, e.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mb-3" role="group" aria-labelledby="lh-cwv-budget">
                  <FieldLabel id="lh-cwv-budget" help={t('help.lh.cwvBudget')}>
                    {t('rs.lh.cwvBudget')}
                  </FieldLabel>
                  <div className="row g-2">
                    {cwvKeys.map(([k, lk]) => (
                      <div className="col-6 col-sm-4" key={k}>
                        <FieldLabel htmlFor={'lh-max-' + k} className="small" help={t(lk.replace('rs.', 'help.'))}>
                          {t(lk)}
                        </FieldLabel>
                        <input
                          id={'lh-max-' + k}
                          type="number"
                          className="form-control form-control-sm"
                          min="0"
                          step={k === 'cls' ? '0.01' : '1'}
                          value={budgets[k] ?? ''}
                          onChange={(e) => setBudget(k, e.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                  {errLine(kind, 'budgets')}
                </div>
              </>
            )
          })()}

        {(kind === 'security' || kind === 'accessibility') && <p className="sqa-muted small">{t('rs.publicOnly')}</p>}

        {zoneField(kind, s)}
        {saveButton(kind, s)}
        {cfg.max_pages !== 1 && s.meta?.max_pages > 1 && (
          <div className="border-top mt-3 pt-3">
            <PageExcludes domain={cfg.target_domain} readOnly={readOnly} />
          </div>
        )}
      </>
    )
  }
}
