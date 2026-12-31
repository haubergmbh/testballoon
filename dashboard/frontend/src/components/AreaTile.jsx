import { useLang, fmtDateTime } from '../i18n.js'
import { sectionLabel } from '../labels.js'
import { SECTION_KEYS } from '../sectionlights.js'
import { tileOf } from '../areatile.js'
import AreaMark from './AreaMark.jsx'
import { BigLight, ScaleTrack } from './ResultBlocks.jsx'
import { useRunView } from './RunLight.jsx'

// One section on the overview: light, one number, scale, verdict. The whole tile opens the section. number: see areatile.js.
export function Tile({ name, label, state, number, headline, foot, busy = false, onOpen }) {
  return (
    <li>
      <button type="button" className={'sqa-tile' + (state ? '' : ' sqa-tile--empty')} data-state={state} aria-busy={busy || undefined} onClick={onOpen}>
        <span className="sqa-tile-head">
          <AreaMark name={name} />
          <strong>{label}</strong>
        </span>
        <span className="sqa-tile-main">
          {number ? (
            <span className="flex-grow-1">
              <span className="sqa-tile-value">{number.value}</span> {number.unit && <span className="sqa-muted">{number.unit}</span>}
              <span className="d-block small sqa-muted">{number.label}</span>
            </span>
          ) : (
            <span className={'flex-grow-1' + (state ? '' : ' sqa-muted')}>{headline}</span>
          )}
          {state && <BigLight state={state} />}
        </span>
        {number && number.position != null && <ScaleTrack position={number.position} />}
        {number && <span>{headline}</span>}
        {foot && <span className="sqa-tile-foot small sqa-muted">{foot}</span>}
      </button>
    </li>
  )
}

export function Tiles({ hint, children }) {
  const { t } = useLang()
  return (
    <section className="mb-3">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <h2 className="h6 mb-0">{t('ov.sections')}</h2>
        {hint && <span className="small sqa-muted">{hint}</span>}
      </div>
      <ul className="sqa-tiles">{children}</ul>
    </section>
  )
}

function RunTile({ section, run, onOpen }) {
  const { t, lang } = useLang()
  const view = useRunView(run)
  const base = { name: section, label: sectionLabel(t, section), foot: fmtDateTime(run.created_at, lang), onOpen }
  if (!view) return <Tile {...base} headline="…" busy />
  return <Tile {...base} state={view.state} headline={view.headline} number={tileOf(SECTION_KEYS[section], run, view, t)} />
}

export default function AreaTile({ section, run, onOpen }) {
  const { t } = useLang()
  const open = () => onOpen(section)
  if (run) return <RunTile section={section} run={run} onOpen={open} />
  return <Tile name={section} label={sectionLabel(t, section)} headline={t('ov.noRun')} onOpen={open} />
}
