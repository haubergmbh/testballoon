import { useLang } from '../i18n.js'
import { useProof } from '../proof.js'
import NoDomain from './NoDomain.jsx'

// A website in a <select>, marked while its proof is missing. locked: it cannot be chosen then, for lists that start a test.
// missing: for a list that has read the proofs itself.
export function SiteOption({ site, label = site, value = site, locked = false, missing }) {
  const { t } = useLang()
  const proof = useProof()
  const lost = missing ?? proof.missing(site)
  return (
    <option value={value} disabled={locked && lost} className={lost ? 'sqa-unproven' : undefined}>
      {lost ? `${label} (${t('run.unverified')})` : label}
    </option>
  )
}

// The mark beside the name of a website.
export function UnprovenMark({ site }) {
  const { t } = useLang()
  const { missing } = useProof()
  return missing(site) ? <span className="sqa-unproven-mark">{t('run.unverified')}</span> : null
}

// Why something does not start or is missing, with the way to the domains page. Nothing while the website is proven.
// In a dialog: the link opens the page anew and so leaves the dialog.
export function ProofNote({ site, dialog = false }) {
  const { t } = useLang()
  const { missing, open } = useProof()
  if (!missing(site)) return null
  return <NoDomain text={t('trig.proofMissing', { domain: site })} onOpen={open && (dialog ? () => window.location.assign('/domains') : open)} />
}
