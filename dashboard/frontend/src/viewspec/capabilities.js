// What a run can show. Its suite decides, not the page it was opened from.

// Suites whose runs carry a findings[] drill-down: the scanners (security/accessibility/lighthouse) and QA,
// whose runner attaches client-side console/network findings (record-only — they never flip the run verdict).
// Lighthouse findings = budget violations + failing audits/opportunities.
export const FINDING_SUITES = new Set(['security', 'basecheck', 'accessibility', 'lighthouse', 'smoke', 'e2e', 'custom', 'scope'])

// Suites that capture page screenshots — gallery + visual compare are shown for these.
export const VISUAL_SUITES = new Set(['smoke', 'e2e', 'custom', 'accessibility', 'security', 'scope'])

// Max runs selectable for side-by-side compare.
export const MAX_COMPARE = 5
