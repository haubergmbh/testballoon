// Upload of a JMeter plan. No React, unit-tested in test/loadplan.test.mjs.
export const PLAN_MAX_BYTES = 1024 * 1024
const ERRORS = ['not_a_plan', 'too_large', 'no_requests', 'unsupported', 'other_site', 'data_missing', 'no_domain', 'cred_key_missing']

// The first .jmx file is the plan, everything else belongs to it as data.
export function sortPlanFiles(files) {
  const plan = files.find((f) => /\.jmx$/i.test(f.name)) || null
  return { plan, data: files.filter((f) => f !== plan) }
}

export const planErrorKey = (reason) => 'plan.err.' + (ERRORS.includes(reason) ? reason : 'not_a_plan')

// Can our engine run uploaded plans, in any zone?
export const plansSupported = (zones) => zones.some((z) => z.plans)
