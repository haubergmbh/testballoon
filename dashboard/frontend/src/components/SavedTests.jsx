import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { RunTime } from './RunsTable.jsx'
import { targetHost } from '../errors.js'
import { fitsSite, testSite } from '../site.js'
import { useLang } from '../i18n.js'
import { plansSupported } from '../loadplan.js'
import { fitsTarget } from '../loadtest.js'
import { requestErrText } from '../runerror.js'
import { parseSpecFile, SPEC_MAX_BYTES } from '../specfile.js'
import { FieldLabel } from './Help.jsx'
import PlanUpload from './PlanUpload.jsx'
import { UnprovenMark } from './Proof.jsx'
import { PluginSlot } from './PluginView.jsx'
import { ActionMenu, TableCard } from './tablekit.jsx'

// The saved tests: start, copy, export and import as .json, rename, archive. An export never holds secrets.

// readOnly: list and export only; the server enforces it too.
// manage: may add and change tests (admins); without it, only start and export.
// external: started by the own runner; accounts to choose only where more than one may be stored. onRun(spec): the page starts the run itself. start: with it, plugins may add fixed entries (slot saved-tests).
// site: show only the tests of this website and those without one. addPages: [{ label, icon, onClick }], more ways to add a test.
// pickTemplate: open the templates at once; onTemplates() is called when that has happened.
// load: recorded load tests and uploaded JMeter plans (needs onRun); each runs against its own site (target). With the own runner the
// list stays away until our engine is connected and takes plans. saving: { name, target } of a test a plugin is saving.
export default function SavedTests({
  onRunQueued,
  onChanged,
  reloadKey,
  onNeedDomain = null, // no proven domain yet: says so instead of starting
  readOnly = false,
  manage = true,
  schedules = false,
  external = false,
  onRun,
  start = null,
  canStart = false,
  targetUuid = '',
  load: isLoad = false,
  target = '',
  saving = null,
  site = '',
  addPages = [],
  pickTemplate = false,
  onTemplates,
}) {
  const { t, lang } = useLang()
  const canEdit = manage && !readOnly
  const [specs, setSpecs] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [note, setNoteText] = useState('')
  const [failed, setFailed] = useState(false) // the note names a problem
  const setNote = (text, problem = false) => {
    setNoteText(text)
    setFailed(problem)
  }
  const [confirmRun, setConfirmRun] = useState(null) // spec pending a re-run
  const [renaming, setRenaming] = useState(null) // { spec, name }
  const [deleting, setDeleting] = useState(null) // spec pending archive
  const [archived, setArchived] = useState(false) // show the archive instead of the active tests
  const [editIds, setEditIds] = useState(null) // { spec, selected: string[] } — the identity-set editor
  const [credsets, setCredsets] = useState([]) // available named credential sets (labels)
  const [manyAccounts, setManyAccounts] = useState(!external) // a test may run with several accounts
  const [busy, setBusy] = useState(false)
  const fileRef = useRef(null) // hidden <input type=file> for import
  const [pasting, setPasting] = useState(null) // { name, code } — paste Playwright code
  const [plans, setPlans] = useState(external ? null : false) // null = not known yet; our engine takes uploaded JMeter plans
  const [uploading, setUploading] = useState(false)
  const [templates, setTemplates] = useState(null) // built-in templates while the picker is open

  // Roles a paired website can create a one-time login for, same as OTL_ROLES of the server; credential sets are loaded live and appended as cred:<label> identities.
  const OTL_ROLES = [
    { ref: 'role:student', label: t('lib.roleStudent') },
    { ref: 'role:trainer', label: t('lib.roleTrainer') },
  ]

  // A test being saved shows at once; its row goes when the list that holds it has arrived.
  const [ghost, setGhost] = useState(null)
  const savingRef = useRef(null)
  savingRef.current = saving
  useEffect(() => {
    if (saving) setGhost(saving)
  }, [saving])

  // The rows stay while the list is read again.
  const load = useCallback(() => {
    api
      .specs(archived, isLoad)
      .then((r) => {
        setSpecs(Array.isArray(r.specs) ? r.specs : [])
        setErr('')
      })
      .catch((e) => setErr(requestErrText(t, e.message)))
      .finally(() => {
        setLoading(false)
        setGhost(savingRef.current)
      })
  }, [archived, isLoad])

  useEffect(() => {
    if (isLoad)
      api
        .loadZones()
        .then((r) => setPlans(plansSupported(r.zones)))
        .catch(() => setPlans(false))
  }, [isLoad])
  useEffect(() => {
    if (external && canEdit && !isLoad)
      api
        .sqaCredList()
        .then((r) => setManyAccounts(r.limit === null || r.limit > 1))
        .catch(() => {})
  }, [external, canEdit, isLoad])
  // Re-fetch on mount AND whenever reloadKey changes (e.g. a recording was just saved) — no page reload.
  useEffect(() => {
    load()
  }, [load, reloadKey])

  const showArchive = (on) => {
    setNote('')
    setTemplates(null)
    setLoading(true)
    setArchived(on)
  }

  const doRun = async (spec) => {
    setBusy(true)
    setNote('')
    try {
      const r = await api.specRun(spec.uuid)
      if (r.status === 'queued') {
        setNote(t('lib.started', { name: spec.name }))
        if (onRunQueued) onRunQueued(r.task_uuid)
      } else {
        setNote(t('lib.notStarted', { error: requestErrText(t, r.reason) }), true)
      }
    } catch (e) {
      setNote(t('lib.notStarted', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      setConfirmRun(null)
      load()
    }
  }

  const doRename = async () => {
    if (!renaming || !renaming.name.trim()) return
    setBusy(true)
    try {
      await api.specUpdate(renaming.spec.uuid, renaming.name.trim())
      setNote(t('lib.renamed'))
    } catch (e) {
      setNote(t('lib.renameFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      setRenaming(null)
      load()
    }
  }

  const doShots = async (spec) => {
    const on = spec.screenshots === false
    setBusy(true)
    setNote('')
    try {
      await api.specScreenshots(spec.uuid, on)
      setNote(t(on ? 'lib.shotsOn' : 'lib.shotsOff', { name: spec.name }))
    } catch (e) {
      setNote(t('lib.saveFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      load()
    }
  }

  // M5 — open the identity-set editor for a test: preselect its stored default set + load the credential-set
  // library so the owner can tick OTL roles and/or named credential sets to run the test over.
  const openIds = async (spec) => {
    setEditIds({ spec, selected: Array.isArray(spec.default_identities) ? [...spec.default_identities] : [] })
    try {
      const r = await api.sqaCredList()
      setCredsets(Array.isArray(r.sets) ? r.sets : [])
    } catch {
      setCredsets([])
    }
  }

  // An account signs in only on its own website. One that is chosen already stays visible, so that it can be taken out.
  const credsHere = editIds
    ? credsets.filter((c) => !testSite(editIds.spec) || c.domain == null || c.domain === testSite(editIds.spec) || editIds.selected.includes('cred:' + c.label))
    : []

  // Accounts the runner may not be able to sign in with: it knows the sign-in pages of these apps only, any other test has to do it itself.
  const noLogin =
    editIds && editIds.spec.signs_in === false
      ? credsets.filter((c) => editIds.selected.includes('cred:' + c.label) && !['moodle', 'wordpress'].includes(c.target_app)).map((c) => c.label)
      : []

  const toggleId = (ref) => {
    setEditIds((cur) => {
      if (!cur) return cur
      const has = cur.selected.includes(ref)
      return { ...cur, selected: has ? cur.selected.filter((x) => x !== ref) : [...cur.selected, ref] }
    })
  }

  const doSaveIds = async () => {
    if (!editIds) return
    setBusy(true)
    setNote('')
    try {
      await api.specUpdate(editIds.spec.uuid, editIds.spec.name, undefined, editIds.selected)
      setNote(editIds.selected.length ? t('lib.idsSaved', { n: editIds.selected.length }) : t('lib.idsDefault'))
    } catch (e) {
      setNote(t('lib.saveFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      setEditIds(null)
      load()
    }
  }

  const doArchive = async (spec) => {
    setBusy(true)
    setNote('')
    try {
      await api.specArchive(spec.uuid)
      setNote(t('lib.archivedNote', { name: spec.name }))
    } catch (e) {
      setNote(t('lib.archiveFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      load()
    }
  }

  const doRestore = async (spec) => {
    setBusy(true)
    setNote('')
    try {
      await api.specRestore(spec.uuid)
      setNote(t('lib.restored', { name: spec.name }))
    } catch (e) {
      setNote(t('lib.restoreFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      load()
    }
  }

  const doDelete = async () => {
    if (!deleting) return
    setBusy(true)
    setNote('')
    try {
      await api.specDelete(deleting.uuid)
      setNote(t('lib.deleted', { name: deleting.name }))
    } catch (e) {
      setNote(t('lib.deleteFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      setDeleting(null)
      load()
    }
  }

  // Clone a saved test.
  const doDuplicate = async (spec) => {
    setBusy(true)
    setNote('')
    try {
      const r = await api.specDuplicate(spec.uuid, lang)
      setNote(
        r.status === 'ok' ? t('lib.duplicated', { name: spec.name }) : t('lib.duplicateFailed', { error: requestErrText(t, r.reason) }),
        r.status !== 'ok',
      )
    } catch (e) {
      setNote(t('lib.duplicateFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
      load()
    }
  }

  // Download one test as a portable .json bundle (client-side; no secret values are ever included).
  const doExport = async (spec) => {
    setBusy(true)
    setNote('')
    try {
      const b = await api.specExport(spec.uuid)
      const bundle = {
        format: 'testballoon-spec',
        version: 1,
        name: b.name || spec.name,
        kind: b.kind || spec.kind,
        target: b.target || '',
        spec: b.spec || '',
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = (bundle.name || 'test').replace(/[^\w.-]+/g, '_').slice(0, 80) + '.json'
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      setNote(t('lib.exportFailed', { error: requestErrText(t, e.message) }), true)
    } finally {
      setBusy(false)
    }
  }

  const IMPORT_ERR = {
    bad_json: t('lib.badJson'),
    no_spec: t('lib.noSpec'),
    bad_type: t('lib.badType'),
    too_large: t('lib.tooLarge'),
  }

  // One import path for file upload and pasted code: the dashboard validates the spec (F2) and stores it as
  // data; nothing here ever executes it.
  const importSpec = async (name, spec) => {
    setGhost({ name })
    const r = await api.specImport(name, spec)
    setNote(
      r.status === 'ok' ? `${t('lib.imported', { name })} ${t('lib.codeTrust')}` : t('lib.importFailed', { error: requestErrText(t, r.reason) }),
      r.status !== 'ok',
    )
    if (r.status === 'ok' && onChanged) onChanged()
    return r.status === 'ok'
  }

  // Import a file: a .json bundle from the export, or a Playwright .spec.ts/.js file as-is.
  const onImportFile = async (e) => {
    const file = e.target.files && e.target.files[0]
    e.target.value = '' // let the same file be picked again later
    if (!file) return
    setBusy(true)
    setNote('')
    try {
      if (file.size > SPEC_MAX_BYTES * 4) {
        setNote(IMPORT_ERR.too_large, true)
        return
      }
      const p = parseSpecFile(file.name, await file.text())
      if (p.error) {
        setNote(IMPORT_ERR[p.error], true)
        return
      }
      await importSpec(p.name, p.spec)
    } catch (e2) {
      setNote(t('lib.importFailed', { error: requestErrText(t, e2.message) }), true)
    } finally {
      setBusy(false)
      load()
    }
  }

  // Built-in templates: copied into the paste form, adapted there and saved as an own test.
  const toggleTemplates = async () => {
    if (templates) {
      setTemplates(null)
      return
    }
    setNote('')
    try {
      const r = await api.specTemplates(lang)
      setTemplates(Array.isArray(r.templates) ? r.templates : [])
    } catch (e2) {
      setNote(t('lib.templatesFailed', { error: requestErrText(t, e2.message) }), true)
    }
  }
  useEffect(() => {
    if (!pickTemplate) return
    onTemplates()
    if (canEdit && !templates) {
      setArchived(false)
      toggleTemplates()
    }
  }, [pickTemplate]) // eslint-disable-line react-hooks/exhaustive-deps -- once per request
  const applyTemplate = (tpl) => {
    setTemplates(null)
    setPasting({ name: tpl.name, code: tpl.spec })
  }

  const [every, setEvery] = useState(false) // also the tests of other websites
  const own = site && !every && !archived ? specs.filter((s) => fitsSite(s, site)) : specs
  const others = specs.length - own.length
  const rows = ghost && !archived ? [ghost, ...own] : own
  const fits = (s) => !isLoad || fitsTarget(s, target)
  const runnable = (s) => fits(s) && (s.kind !== 'jmx' || plans)
  if (isLoad && external && plans === null) return null
  if (isLoad && external && !plans)
    return (
      <TableCard title={t('lib.title')}>
        <p className="sqa-table-text">{t('tests.engine')}</p>
      </TableCard>
    )
  const openPaste = () => {
    setNote('')
    setTemplates(null)
    setPasting({ name: '', code: '' })
  }
  const openUpload = () => fileRef.current && fileRef.current.click()

  const savePasted = async () => {
    const code = pasting.code
    if (!code.trim()) {
      setNote(IMPORT_ERR.no_spec, true)
      return
    }
    if (new TextEncoder().encode(code).length > SPEC_MAX_BYTES) {
      setNote(IMPORT_ERR.too_large, true)
      return
    }
    setBusy(true)
    setNote('')
    try {
      if (await importSpec(pasting.name.trim() || t('lib.pastedName'), code)) setPasting(null)
    } catch (e2) {
      setNote(t('lib.importFailed', { error: requestErrText(t, e2.message) }), true)
    } finally {
      setBusy(false)
      load()
    }
  }

  return (
    <TableCard
      title={t(archived ? 'lib.archive' : 'lib.title')}
      count={loading ? null : own.length}
      menu={
        !archived && (
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => showArchive(true)} disabled={busy}>
            <i className="bi bi-archive me-1" aria-hidden="true"></i>
            {t('lib.archive')}
          </button>
        )
      }
      action={
        archived ? (
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => showArchive(false)} disabled={busy}>
            {t('lib.back')}
          </button>
        ) : !readOnly && isLoad ? (
          <ActionMenu
            text={t('lib.add')}
            className="btn btn-sm btn-primary"
            disabled={busy}
            items={[...addPages, canEdit && plans && { icon: 'bi-upload', label: t('plan.title'), onClick: () => setUploading(true) }]}
          />
        ) : (
          !readOnly && (
            <ActionMenu
              text={t('lib.add')}
              className="btn btn-sm btn-primary"
              disabled={busy}
              items={[
                ...addPages,
                canEdit && { icon: 'bi-code-slash', label: t('lib.paste'), disabled: !!pasting, onClick: openPaste },
                canEdit && { icon: 'bi-upload', label: t('lib.import'), onClick: openUpload },
                canEdit && { icon: 'bi-collection', label: t('lib.templates'), disabled: !!pasting, onClick: toggleTemplates },
              ]}
            />
          )
        )
      }
    >
      <input ref={fileRef} type="file" accept=".spec.ts,.ts,.js,.mjs,.json,application/json,text/plain" className="d-none" onChange={onImportFile} />
      <div className="sqa-table-bar">
        {note && (
          <div className={`alert alert-${failed ? 'danger' : 'info'} py-2 px-3 small mb-2`} role={failed ? 'alert' : 'status'}>
            {note}
          </div>
        )}
        {templates && (
          <div className="border rounded p-2 mb-3">
            <p className="small sqa-muted mb-2">{t('lib.templatesHelp')}</p>
            {templates.length === 0 ? (
              <p className="small mb-0">{t('lib.templatesEmpty')}</p>
            ) : (
              <ul className="list-unstyled mb-0">
                {templates.map((tpl) => (
                  <li key={tpl.id} className="d-flex flex-wrap align-items-start justify-content-between gap-2 py-1 border-bottom">
                    <div className="me-2">
                      <div className="fw-semibold small">{tpl.name}</div>
                      <div className="small sqa-muted">{tpl.description}</div>
                    </div>
                    <button className="btn btn-outline-primary btn-sm" onClick={() => applyTemplate(tpl)}>
                      {t('lib.useTemplate')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {pasting && (
          <div className="border rounded p-2 mb-3">
            <FieldLabel htmlFor="st-paste-name" className="small mb-1" help={t('help.tests.name')}>
              {t('lib.name')}
            </FieldLabel>
            <input
              id="st-paste-name"
              className="form-control form-control-sm mb-2"
              maxLength={255}
              value={pasting.name}
              onChange={(e) => setPasting({ ...pasting, name: e.target.value })}
            />
            <FieldLabel htmlFor="st-paste-code" className="small mb-1" help={t('help.tests.code')}>
              {t('lib.code')}
            </FieldLabel>
            <textarea
              id="st-paste-code"
              className="form-control form-control-sm font-monospace mb-2"
              rows={10}
              spellCheck={false}
              placeholder={"import { test, expect } from '@playwright/test'\n\ntest('…', async ({ page }) => {\n  await page.goto('/')\n})"}
              value={pasting.code}
              onChange={(e) => setPasting({ ...pasting, code: e.target.value })}
            />
            <p className="small sqa-muted mb-2">{t('lib.codeTrust')}</p>
            <div className="d-flex gap-2 justify-content-end">
              <button className="btn btn-outline-secondary btn-sm" onClick={() => setPasting(null)} disabled={busy}>
                {t('lib.cancel')}
              </button>
              <button className="btn btn-primary btn-sm" onClick={savePasted} disabled={busy}>
                {t('lib.save')}
              </button>
            </div>
          </div>
        )}
        {!archived && start && <PluginSlot name="saved-tests" targetUuid={targetUuid} canStart={canStart} start={start} />}
        {err && (
          <div className="alert alert-warning py-2 px-3 small mb-2" role="alert">
            {err}
          </div>
        )}
        {loading ? (
          <p className="sqa-muted small mb-0">{t('lib.loading')}</p>
        ) : !rows.length && !others && !templates ? (
          <>
            <p className="sqa-muted small mb-0">
              {t(
                archived
                  ? 'lib.archiveEmpty'
                  : isLoad
                    ? !plans
                      ? 'lib.emptyLoad'
                      : addPages.length
                        ? 'lib.emptyAnyLoad'
                        : 'lib.emptyPlans'
                    : !manage
                      ? 'lib.emptyNoRight'
                      : readOnly
                        ? 'lib.emptyReadOnly'
                        : external
                          ? 'lib.emptyExternal'
                          : 'lib.empty',
              )}
            </p>
            {!archived && canEdit && !isLoad && !pasting && (
              <div className="d-flex flex-wrap gap-2 mt-2">
                <button className="btn btn-primary btn-sm" onClick={toggleTemplates} disabled={busy}>
                  {t('run.pickTemplate')}
                </button>
                <button className="btn btn-outline-primary btn-sm" onClick={openPaste} disabled={busy}>
                  {t('lib.paste')}
                </button>
                <button className="btn btn-outline-primary btn-sm" onClick={openUpload} disabled={busy}>
                  {t('lib.import')}
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
      {!loading && rows.length > 0 && (
        <table className="sqa-table sqa-stack">
          <thead>
            <tr>
              <th scope="col">{t('lib.name')}</th>
              <th scope="col">{t('lib.target')}</th>
              <th scope="col">{t('lib.lastRun')}</th>
              <td></td>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              if (!s.uuid) {
                return (
                  <tr key="saving" aria-busy="true">
                    <td>
                      <strong>{s.name}</strong>
                    </td>
                    <td>{targetHost(s.target) || '—'}</td>
                    <td className="sqa-muted" role="status">
                      <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />
                      {t('lib.saving')}
                    </td>
                    <td></td>
                  </tr>
                )
              }
              const ids = Array.isArray(s.default_identities) ? s.default_identities.length : 0
              const kind = isLoad ? (s.kind === 'jmx' ? t('plan.kind') : '') : t(s.kind === 'imported' ? 'lib.kindImported' : 'lib.kindRecorded')
              return (
                <tr key={s.uuid}>
                  <td>
                    <strong>{s.name}</strong>
                    <span className="small sqa-muted sqa-wide d-block">{[kind, ids > 0 && t('lib.idsCount', { n: ids })].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td>
                    {s.target || targetHost(s.address) || '—'} <UnprovenMark site={testSite(s)} />
                  </td>
                  <td data-label={t('lib.lastRun')} className="sqa-muted">
                    {s.lastrun ? <RunTime value={String(s.lastrun)} /> : t('lib.never')}
                  </td>
                  <td className="sqa-row-actions">
                    {archived ? (
                      manage &&
                      !readOnly && (
                        <>
                          <button type="button" className="sqa-text-btn" onClick={() => doRestore(s)} disabled={busy}>
                            {t('lib.restore')}
                          </button>
                          <ActionMenu
                            label={t('table.more') + ' — ' + s.name}
                            disabled={busy}
                            items={[{ icon: 'bi-trash', label: t('lib.delete'), danger: true, onClick: () => setDeleting(s) }]}
                          />
                        </>
                      )
                    ) : (
                      <>
                        {!readOnly && (onRun || !external) && (
                          <button
                            type="button"
                            className="sqa-text-btn sqa-text-btn--go"
                            onClick={() => (onNeedDomain ? onNeedDomain() : onRun ? onRun(s) : setConfirmRun(s))}
                            aria-disabled={onNeedDomain ? true : undefined}
                            disabled={busy || !runnable(s)}
                            aria-label={t('lib.run') + ' — ' + s.name}
                            title={onNeedDomain ? t('trig.needDomain') : runnable(s) ? undefined : t(fits(s) ? 'run.err.plan_unavailable' : 'lib.otherSite')}
                          >
                            <i className="bi bi-play-fill" aria-hidden="true"></i> <span className="sqa-wide">{t('lib.run')}</span>
                          </button>
                        )}
                        <ActionMenu
                          label={t('table.more') + ' — ' + s.name}
                          disabled={busy}
                          items={[
                            canEdit && { icon: 'bi-copy', label: t('lib.duplicate'), onClick: () => doDuplicate(s) },
                            canEdit && { icon: 'bi-pencil', label: t('lib.rename'), onClick: () => setRenaming({ spec: s, name: s.name }) },
                            canEdit && manyAccounts && !isLoad && { icon: 'bi-people', label: t('lib.ids'), onClick: () => openIds(s) },
                            canEdit && !isLoad && { icon: 'bi-square', label: t('lib.shots'), pressed: s.screenshots !== false, onClick: () => doShots(s) },
                            !isLoad && { icon: 'bi-download', label: t('lib.export'), onClick: () => doExport(s) },
                            canEdit && { icon: 'bi-archive', label: t('lib.toArchive'), onClick: () => doArchive(s) },
                            canEdit && { icon: 'bi-trash', label: t('lib.delete'), danger: true, onClick: () => setDeleting(s) },
                          ]}
                        />
                      </>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {others > 0 && (
        <p className="sqa-table-text pt-3">
          {t('tests.others', { n: others })}{' '}
          <button type="button" className="sqa-text-btn" onClick={() => setEvery(true)}>
            {t('tests.showAll')}
          </button>
        </p>
      )}

      {uploading && <PlanUpload onClose={() => setUploading(false)} onSaved={load} />}
      {confirmRun && (
        <Modal title={t('lib.runTitle')} onClose={() => setConfirmRun(null)}>
          <p className="small mb-2">
            {confirmRun.target
              ? t('lib.runConfirm', { name: confirmRun.name, target: confirmRun.target })
              : t('lib.runConfirmDefault', { name: confirmRun.name })}
          </p>
          {Array.isArray(confirmRun.default_identities) && confirmRun.default_identities.length > 0 && (
            <p className="small sqa-muted mb-3">{t('lib.runIds', { n: confirmRun.default_identities.length })}</p>
          )}
          <div className="d-flex justify-content-end gap-2">
            <button className="btn btn-outline-secondary btn-sm" onClick={() => setConfirmRun(null)} disabled={busy}>
              {t('lib.cancel')}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => doRun(confirmRun)} disabled={busy}>
              {t('lib.run')}
            </button>
          </div>
        </Modal>
      )}

      {editIds && (
        <Modal title={t('lib.idsTitle')} onClose={() => setEditIds(null)}>
          <p className="small sqa-muted mb-2">{t('lib.idsHelp', { name: editIds.spec.name })}</p>
          <div className="mb-2">
            <div className="small text-uppercase sqa-muted mb-1">{t('lib.idsRoles')}</div>
            {OTL_ROLES.map((r) => (
              <div className="form-check" key={r.ref}>
                <input
                  className="form-check-input"
                  type="checkbox"
                  id={'id-' + r.ref}
                  checked={editIds.selected.includes(r.ref)}
                  onChange={() => toggleId(r.ref)}
                />
                <label className="form-check-label small" htmlFor={'id-' + r.ref}>
                  {r.label}
                </label>
              </div>
            ))}
          </div>
          <div className="mb-3">
            <div className="small text-uppercase sqa-muted mb-1">{t('lib.idsCreds')}</div>
            {credsHere.length === 0 ? (
              <p className="small sqa-muted mb-0">{t('lib.idsNoCreds')}</p>
            ) : (
              credsHere.map((c) => (
                <div className="form-check" key={c.label}>
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id={'id-cred-' + c.label}
                    checked={editIds.selected.includes('cred:' + c.label)}
                    onChange={() => toggleId('cred:' + c.label)}
                  />
                  <label className="form-check-label small" htmlFor={'id-cred-' + c.label}>
                    <code>{c.label}</code>
                    <span className="sqa-muted"> — {[c.username, c.domain === '' ? t('cred.noDomain') : c.domain].filter(Boolean).join(' · ')}</span>
                  </label>
                </div>
              ))
            )}
          </div>
          {noLogin.length > 0 && (
            <div className="alert alert-warning small py-2" role="status">
              {t('lib.idsNoLogin', { names: noLogin.join(', ') })}
            </div>
          )}
          <div className="d-flex justify-content-end gap-2">
            <button className="btn btn-outline-secondary btn-sm" onClick={() => setEditIds(null)} disabled={busy}>
              {t('lib.cancel')}
            </button>
            <button className="btn btn-primary btn-sm" onClick={doSaveIds} disabled={busy}>
              {t('lib.save')}
            </button>
          </div>
        </Modal>
      )}

      {renaming && (
        <Modal title={t('lib.renameTitle')} onClose={() => setRenaming(null)}>
          <FieldLabel htmlFor="st-rename" className="small mb-1" help={t('help.tests.name')}>
            {t('lib.name')}
          </FieldLabel>
          <input
            id="st-rename"
            className="form-control form-control-sm mb-3"
            value={renaming.name}
            autoFocus
            onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') doRename()
            }}
          />
          <div className="d-flex justify-content-end gap-2">
            <button className="btn btn-outline-secondary btn-sm" onClick={() => setRenaming(null)} disabled={busy}>
              {t('lib.cancel')}
            </button>
            <button className="btn btn-primary btn-sm" onClick={doRename} disabled={busy || !renaming.name.trim()}>
              {t('lib.save')}
            </button>
          </div>
        </Modal>
      )}

      {deleting && (
        <Modal title={t('lib.deleteTitle')} onClose={() => setDeleting(null)}>
          <p className="small mb-3">
            {t('lib.deleteHelp', { name: deleting.name })}
            {schedules && ' ' + t('lib.deleteSchedule')}
          </p>
          <div className="d-flex justify-content-end gap-2">
            <button className="btn btn-outline-secondary btn-sm" onClick={() => setDeleting(null)} disabled={busy}>
              {t('lib.cancel')}
            </button>
            <button className="btn btn-danger btn-sm" onClick={doDelete} disabled={busy}>
              {t('lib.delete')}
            </button>
          </div>
        </Modal>
      )}
    </TableCard>
  )
}

// Lightweight centered modal (Bootstrap markup, no JS dep) — mirrors the dashboard's inline modal usage.
function Modal({ title, children, onClose }) {
  const { t } = useLang()
  const box = useRef(null)
  // The keyboard goes into the window and back to where it came from.
  const [before] = useState(() => document.activeElement) // read before a field with autoFocus takes it
  useEffect(() => {
    if (!box.current.contains(document.activeElement)) box.current.focus()
    return () => {
      if (before && before.isConnected) before.focus()
    }
  }, [before])
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab') return
    const stops = [...box.current.querySelectorAll('a[href], button, input, select, textarea, [tabindex="0"]')].filter(
      (el) => !el.disabled && el.getClientRects().length,
    )
    const last = stops[stops.length - 1]
    const at = document.activeElement
    if (e.shiftKey && (at === stops[0] || at === box.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && at === last) {
      e.preventDefault()
      stops[0].focus()
    }
  }
  return (
    <div ref={box} className="modal d-block" tabIndex={-1} style={{ background: 'rgba(0,0,0,0.4)' }} onClick={onClose} onKeyDown={onKeyDown}>
      <div className="modal-dialog modal-dialog-centered" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-content">
          <div className="modal-header py-2">
            <h2 className="h6 modal-title">{title}</h2>
            <button type="button" className="btn-close" aria-label={t('lib.close')} onClick={onClose}></button>
          </div>
          <div className="modal-body">{children}</div>
        </div>
      </div>
    </div>
  )
}
