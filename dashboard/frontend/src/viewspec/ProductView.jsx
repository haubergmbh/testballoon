// Renders the pages of a section from products.json: a list of widgets, looked up in registry.jsx.
// A widget without anything to show returns null.
import products from './products.json'
import { WIDGETS } from './registry.jsx'

// page: 'home' = last run and all runs, 'run' = the open run, 'section' = the report about a section: its latest result and all runs.
export default function ProductView({ suite, ctx, page = 'home' }) {
  const { kind, run } = products[suite] || products._default
  const runs = { type: 'runs', kind, list: page === 'section' }
  const spec = page === 'home' ? [runs] : page === 'run' ? run : [...run.filter((e) => e !== 'run_detail'), runs]
  // The suite in the key: a section never starts with the waiting tests, filter or page of another one.
  return (
    <>
      {spec.map((entry, i) => {
        const type = typeof entry === 'string' ? entry : entry.type
        const opts = typeof entry === 'string' ? {} : entry
        const W = WIDGETS[type]
        // data-part names the part for print styles; the wrapper itself has no box.
        return W ? (
          <div key={`${suite}-${type}-${i}`} style={{ display: 'contents' }} data-part={type}>
            <W opts={opts} ctx={ctx} />
          </div>
        ) : null
      })}
    </>
  )
}
