import { useLang } from '../i18n.js'
import { useProof } from '../proof.js'
import NoDomain from './NoDomain.jsx'

// A website in a <select>, marked while its proof is missing. locked: it cannot be chosen then, for lists that start a test.
// missing, silent: for a list that has read the proofs itself. silent = proven, but without an answer at the moment.
export function SiteOption({ site, label = site, value = site, locked = false, missing, silent = false }) {
  const { t } = useLang()
  const proof = useProof()
  const lost = missing ?? proof.missing(site)
  const state = lost ? t('run.unverified') : silent ? t('run.silentShort') : ''
  return (
    <option value={value} disabled={locked && lost} className={state ? 'sqa-unproven' : undefined}>
      {state ? `${label} (${state})` : label}
    </option>
  )
}

const leave = () => window.location.assign('/domains')

// The mark beside the name of a website.
export function UnprovenMark({ site }) {
  const { t } = useLang()
  const { missing } = useProof()
  return missing(site) ? <span className="sqa-unproven-mark">{t('run.unverified')}</span> : null
}

// Why something does not start or is missing, with the way to the domains page. Nothing while the website is proven.
// In a dialog: the link opens the page anew and so leaves the dialog. missing: see SiteOption.
export function ProofNote({ site, dialog = false, missing }) {
  const { t } = useLang()
  const proof = useProof()
  if (!(missing ?? proof.missing(site))) return null
  return <NoDomain text={t('trig.proofMissing', { domain: site })} onOpen={proof.open && (dialog ? leave : proof.open)} />
}

// Below a choice with locked websites: how they can be chosen.
export function LockedHint() {
  const { t } = useLang()
  const { open } = useProof()
  return (
    <p className="small sqa-muted mt-2 mb-0">
      {t('trig.proofLocked')}{' '}
      {open ? (
        <button type="button" className="btn btn-link btn-sm p-0 align-baseline" onClick={leave}>
          {t('qs.openDomains')}
        </button>
      ) : (
        t('qs.askAdmin')
      )}
    </p>
  )
}
