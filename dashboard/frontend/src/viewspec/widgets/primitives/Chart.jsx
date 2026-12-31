import EChart from '../../../components/EChart.jsx'
import { trendOption, donutOption, barRankOption, gaugeOption, heatmapOption } from '../../charts.js'
import { useLang } from '../../../i18n.js'

// One chart; `kind` picks the function that builds it. Without data there is a note instead of an empty chart.
const BUILDERS = {
  donut: (p) => donutOption(p.segments, p),
  barRank: (p) => barRankOption(p.items, p),
  trend: (p) => trendOption(p.points, p),
  gauge: (p) => gaugeOption(p.value, p),
  heatmap: (p) => heatmapOption(p.xLabels, p.yLabels, p.cells, p),
}

// title: what the chart says, for screen readers.
export default function Chart({ kind, height = 200, title, ...props }) {
  const { t } = useLang()
  const build = BUILDERS[kind]
  const option = build ? build(props) : null
  if (!option) return <p className="sqa-muted small mb-0 py-4 text-center">{t('chart.nodata')}</p>
  return <EChart title={title} option={option} height={height} notMerge />
}
