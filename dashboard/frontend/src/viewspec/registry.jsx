// The widgets products.json can name. Each takes ({ opts, ctx }); ctx comes from App.jsx.
import NoteWidget from './widgets/NoteWidget.jsx'
import BreakdownWidget from './widgets/BreakdownWidget.jsx'
import RunsWidget from './widgets/RunsWidget.jsx'
import RunDetailWidget from './widgets/RunDetailWidget.jsx'
import ResultWidget from './widgets/ResultWidget.jsx'
import HiddenFindingsWidget from './widgets/HiddenFindingsWidget.jsx'
import InfoWidget from './widgets/InfoWidget.jsx'

export const WIDGETS = {
  note: NoteWidget,
  breakdown: BreakdownWidget,
  runs: RunsWidget,
  run_detail: RunDetailWidget,
  result: ResultWidget,
  hidden_findings: HiddenFindingsWidget,
  info: InfoWidget,
}
