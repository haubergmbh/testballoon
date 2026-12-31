import { areaOf } from '../areas.js'

// Drawn mark of an area in its colour (icons.css), always beside its name. name: suite, test kind or view; nothing for
// names outside the areas.
export default function AreaMark({ name, large = false }) {
  const area = areaOf(name)
  if (!area) return null
  return <span className={'sqa-area' + (large ? ' sqa-area--large' : '')} data-area={area} aria-hidden="true"></span>
}
