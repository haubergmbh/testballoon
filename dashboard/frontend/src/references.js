import { AUDITS } from './audits.js'
import { findText } from './findingsresult.js'
import { A11Y_FINDINGS, SECURITY_FINDINGS } from './knownfindings.js'
import { auditId } from './seoresult.js'
import { explain } from './texts.js'

// What the reference of a finding stands for: its short name, the explanation in the language of the page and the official rule.

// The WCAG criteria axe checks, with the name of their page at the W3C. Every criterion axe reports has to be here (see the test).
export const CRITERIA = {
  '1.1.1': 'non-text-content',
  '1.2.1': 'audio-only-and-video-only-prerecorded',
  '1.2.2': 'captions-prerecorded',
  '1.3.1': 'info-and-relationships',
  '1.3.4': 'orientation',
  '1.3.5': 'identify-input-purpose',
  '1.4.1': 'use-of-color',
  '1.4.2': 'audio-control',
  '1.4.3': 'contrast-minimum',
  '1.4.4': 'resize-text',
  '1.4.6': 'contrast-enhanced',
  '1.4.12': 'text-spacing',
  '2.1.1': 'keyboard',
  '2.1.3': 'keyboard-no-exception',
  '2.2.1': 'timing-adjustable',
  '2.2.2': 'pause-stop-hide',
  '2.2.4': 'interruptions',
  '2.4.1': 'bypass-blocks',
  '2.4.2': 'page-titled',
  '2.4.4': 'link-purpose-in-context',
  '2.4.9': 'link-purpose-link-only',
  '2.5.3': 'label-in-name',
  '2.5.8': 'target-size-minimum',
  '3.1.1': 'language-of-page',
  '3.1.2': 'language-of-parts',
  '3.2.5': 'change-on-request',
  '3.3.2': 'labels-or-instructions',
  '4.1.1': 'parsing',
  '4.1.2': 'name-role-value',
}

// "wcag2aa, wcag143, wcag1412" → ['1.4.3', '1.4.12']
export const criteriaOf = (reference) => [...String(reference || '').matchAll(/\bwcag(\d)(\d)(\d{1,2})\b/g)].map((m) => m.slice(1).join('.'))

function textsOf(f, t) {
  if (f.tool === 'axe') {
    const known = findText(A11Y_FINDINGS, f)
    return known ? explain(t, `finding.${known.id}`) : []
  }
  const audit = auditId(f)
  if (audit) return Object.hasOwn(AUDITS, audit) ? explain(t, `audit.${audit}`) : []
  const known = f.tool === 'playwright' || f.tool === 'network' || f.tool === 'console' ? null : findText(SECURITY_FINDINGS, f)
  return known ? explain(t, `finding.${known.id}`) : []
}

// null: there is nothing to say beyond the reference itself.
export function referenceOf(f, t) {
  const reference = String(f.reference || '')
  if (!reference) return null
  const criteria = f.tool === 'axe' ? criteriaOf(reference) : []
  const cwe = /^CWE-(\d+)$/.exec(reference)
  const links = [
    ...criteria
      .filter((c) => Object.hasOwn(CRITERIA, c))
      .map((c) => ({ href: `https://www.w3.org/WAI/WCAG22/Understanding/${CRITERIA[c]}.html`, text: t('ref.wcag', { n: c }) })),
    ...(cwe ? [{ href: `https://cwe.mitre.org/data/definitions/${cwe[1]}.html`, text: t('ref.cwe', { n: cwe[1] }) }] : []),
  ]
  const [title = '', why = '', todo = ''] = textsOf(f, t)
  if (!title && !links.length) return null
  return { label: criteria.length ? t('ref.label', { n: criteria.join(', ') }) : reference, title, why, todo, links }
}
