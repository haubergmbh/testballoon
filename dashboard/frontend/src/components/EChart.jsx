import { useLayoutEffect, useRef, useState } from 'react'
import ReactEChartsCore from 'echarts-for-react/lib/core'
import * as echarts from 'echarts/core'
import { BarChart, GaugeChart, HeatmapChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, LegendComponent, MarkAreaComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { colourOf, paint, useTheme } from '../theme.js'

// Only the parts of ECharts the dashboard draws with: a new chart type or component must be added here.
echarts.use([
  BarChart,
  GaugeChart,
  HeatmapChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
])

// Axes, legend and tooltip in the colours of the dashboard; the options themselves name the rest.
const AXIS = {
  axisLine: { lineStyle: { color: 'var(--tb-chart-axis)' } },
  axisTick: { lineStyle: { color: 'var(--tb-chart-axis)' } },
  axisLabel: { color: 'var(--tb-muted)' },
  nameTextStyle: { color: 'var(--tb-muted)' },
  splitLine: { lineStyle: { color: 'var(--tb-line)' } },
}
const THEME = {
  textStyle: { color: 'var(--tb-ink)' },
  categoryAxis: AXIS,
  valueAxis: AXIS,
  timeAxis: AXIS,
  legend: { textStyle: { color: 'var(--tb-ink)' } },
  tooltip: { backgroundColor: 'var(--tb-surface)', borderColor: 'var(--tb-line)', textStyle: { color: 'var(--tb-ink)' } },
}

// title: what the chart says, for screen readers; the canvas itself tells them nothing.
export default function EChart({ title, height, option, ...props }) {
  const shown = useTheme()
  const chart = useRef(null)
  const ready = useRef(false)
  const drawn = useRef(shown)
  const now = useRef(null)
  const [first] = useState(() => paint(THEME, colourOf)) // a new object here would build the chart again
  const painted = paint(option, colourOf)
  // Another appearance: redraw at once, printing does not wait for the next frame.
  const redraw = () => {
    if (!ready.current || drawn.current === now.current.shown) return
    drawn.current = now.current.shown
    const instance = chart.current?.getEchartsInstance()
    if (!instance) return
    instance.setTheme(paint(THEME, colourOf))
    instance.setOption({ ...now.current.painted, animation: false }, { notMerge: true })
    instance.getZr().flush()
  }
  useLayoutEffect(() => {
    now.current = { shown, painted }
    redraw()
  })
  // Until then the wrapper holds a temporary chart that it throws away with its first frame. Drawing on that one fails.
  const onReady = () => {
    ready.current = true
    redraw()
  }
  return (
    <div role="img" aria-label={title}>
      <ReactEChartsCore ref={chart} echarts={echarts} style={{ height }} lazyUpdate theme={first} option={painted} onChartReady={onReady} {...props} />
    </div>
  )
}
