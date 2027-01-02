import { createContext, useContext } from 'react'

// Which websites have no proof of ownership: missing(site) → boolean, unknown counts as proven. open() leads to the domains page,
// null = the account may not open it. Filled once in App.jsx, used wherever a website is named or chosen.
export const ProofContext = createContext({ missing: () => false, open: null })
export const useProof = () => useContext(ProofContext)

// local: the dashboard keeps the domains itself and proven lists them (not an array = not known). Else a control answers for
// its main domain only: ownership { has_domain, verified } or null.
export function missingProof({ local, proven, ownership, main }) {
  if (local) return Array.isArray(proven) ? (site) => Boolean(site) && !proven.includes(site) : () => false
  const lost = Boolean(ownership && ownership.has_domain && !ownership.verified && main)
  return (site) => lost && site === main
}
