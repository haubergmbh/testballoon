// Colours of severity and status. The branding of a report never changes them, so "critical" cannot look harmless.
export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info']

export const SEVERITY_COLOR = {
  critical: 'var(--tb-sev-critical)',
  high: 'var(--tb-scale-down)',
  medium: 'var(--tb-scale-warn)',
  low: 'var(--tb-sev-low)',
  info: 'var(--tb-sev-info)',
}

// Pass/fail/skip tones (mirror the status colours used in styles.css).
export const STATUS_COLOR = {
  passed: 'var(--tb-passed-text)',
  failed: 'var(--tb-failed-text)',
  skipped: 'var(--tb-sev-low)',
}
