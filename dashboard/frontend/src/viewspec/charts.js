// Pure echarts option builders for the ViewSpec chart primitives. No React/DOM — unit-tested
// in test/viewspec.test.mjs. Each returns an echarts `option`, or null when there's no data to show (the
// <Chart> wrapper then renders an honest "no data" note instead of an empty canvas).
// Warm-minimal defaults; semantic colours are supplied by the caller, never themeable.

export function donutOption(segments, opts = {}) {
  if (!segments || !segments.length) return null
  return {
    tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
    legend: { bottom: 0, left: 'center', itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
    series: [
      {
        type: 'pie',
        radius: ['52%', '74%'],
        center: ['50%', '44%'],
        avoidLabelOverlap: true,
        label: {
          show: opts.centerLabel != null,
          position: 'center',
          formatter: opts.centerLabel != null ? String(opts.centerLabel) : '',
          fontSize: 15,
          color: 'var(--tb-ink)',
        },
        data: segments.map((s) => ({ name: s.name, value: s.value, itemStyle: { color: s.color } })),
      },
    ],
  }
}

export function barRankOption(items, opts = {}) {
  if (!items || !items.length) return null
  const cats = items.map((i) => i.label).reverse()
  const vals = items.map((i) => i.value).reverse()
  return {
    grid: { left: 8, right: 28, top: 8, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', minInterval: 1 },
    yAxis: { type: 'category', data: cats, axisLabel: { fontSize: 10, width: 200, overflow: 'truncate' } },
    series: [
      {
        type: 'bar',
        data: vals,
        itemStyle: { color: opts.color || 'var(--tb-primary)' },
        barMaxWidth: 18,
        label: { show: true, position: 'right', fontSize: 10, color: 'var(--tb-ink)' },
      },
    ],
  }
}

export function gaugeOption(value, opts = {}) {
  if (value == null || Number.isNaN(Number(value))) return null
  const { min = 0, max = 100, label } = opts
  // thresholds: [{ upTo: fraction 0..1, color }]; default: the thirds of the traffic light.
  const stops = opts.thresholds || [
    { upTo: 1 / 3, color: LIGHT_COLOR.ok },
    { upTo: 2 / 3, color: LIGHT_COLOR.warn },
    { upTo: 1, color: LIGHT_COLOR.down },
  ]
  return {
    series: [
      {
        type: 'gauge',
        min,
        max,
        radius: '92%',
        progress: { show: false },
        axisLine: { lineStyle: { width: 10, color: stops.map((s) => [s.upTo, s.color]) } },
        axisTick: { show: false },
        splitLine: { length: 8, lineStyle: { color: 'var(--tb-chart-axis)' } },
        axisLabel: { show: false },
        pointer: { width: 4 },
        itemStyle: { color: 'var(--tb-ink)' },
        detail: { color: 'var(--tb-ink)', valueAnimation: true, fontSize: 18, offsetCenter: [0, '58%'], formatter: label || '{value}' },
        data: [{ value: Number(value) }],
      },
    ],
  }
}

// Colours of the traffic light in charts, same as the scale in styles.css; the tints lie behind a curve.
export const LIGHT_COLOR = { ok: 'var(--tb-scale-ok)', warn: 'var(--tb-scale-warn)', down: 'var(--tb-scale-down)', unknown: 'var(--tb-scale-unknown)' }
const LIGHT_TINT = { ok: 'var(--tb-passed-bg)', warn: 'var(--tb-warn-bg)', down: 'var(--tb-failed-bg)' }

function niceMax(v) {
  const unit = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 5, 10].map((n) => n * unit).find((n) => n >= v)
}

// Curve of one value over runs, oldest first: points = [{ label, title, value|null, state }]. With a limit
// ({ good, poor }, see rating.js) the three zones of the light lie behind the curve. max: the end of the axis; ceiling: the end at most.
export function trendOption(points, { limit, max, ceiling = Infinity, format = String } = {}) {
  const values = (points || []).filter((p) => p.value != null).map((p) => Number(p.value))
  if (values.length < 2) return null
  const top = max || Math.min(ceiling, niceMax(Math.max(...values) * 1.1 || (limit ? limit.good : 1)))
  const zones = !limit
    ? []
    : (limit.good > limit.poor
        ? [
            ['down', 0, limit.poor],
            ['warn', limit.poor, limit.good],
            ['ok', limit.good, top],
          ]
        : [
            ['ok', 0, limit.good],
            ['warn', limit.good, limit.poor],
            ['down', limit.poor, top],
          ]
      ).filter(([, from, to]) => from < top && to > from)
  return {
    grid: { left: 8, right: 16, top: 12, bottom: 4, containLabel: true },
    tooltip: { trigger: 'axis', confine: true, formatter: ([p]) => `${points[p.dataIndex].title}<br/><b>${p.value == null ? '—' : format(p.value)}</b>` },
    xAxis: { type: 'category', data: points.map((p) => p.label), axisLabel: { fontSize: 10, hideOverlap: true } },
    yAxis: { type: 'value', min: 0, max: top, interval: top / 5, splitLine: { show: !zones.length }, axisLabel: { fontSize: 10, formatter: (v) => format(v) } },
    series: [
      {
        type: 'line',
        symbol: 'circle',
        symbolSize: 9,
        lineStyle: { color: 'var(--tb-primary)', width: 2 },
        itemStyle: { color: 'var(--tb-primary)' },
        data: points.map((p) => ({
          value: p.value,
          itemStyle: { color: LIGHT_COLOR[p.state] || 'var(--tb-primary)', borderColor: 'var(--tb-ink)', borderWidth: 1 },
        })),
        markArea: {
          silent: true,
          data: zones.map(([state, from, to]) => [{ yAxis: from, itemStyle: { color: LIGHT_TINT[state] } }, { yAxis: Math.min(to, top) }]),
        },
      },
    ],
  }
}

export function heatmapOption(xLabels, yLabels, cells, opts = {}) {
  if (!cells || !cells.length) return null
  const max = cells.reduce((m, c) => Math.max(m, c[2] || 0), 0) || 1
  return {
    grid: { left: 8, right: 8, top: 8, bottom: 24, containLabel: true },
    tooltip: { position: 'top' },
    xAxis: { type: 'category', data: xLabels, splitArea: { show: true }, axisLabel: { fontSize: 9 } },
    yAxis: { type: 'category', data: yLabels, splitArea: { show: true }, axisLabel: { fontSize: 9 } },
    visualMap: {
      min: 0,
      max,
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: -4,
      show: false,
      inRange: { color: ['var(--tb-tint)', opts.color || 'var(--tb-failed-text)'] },
    },
    series: [{ type: 'heatmap', data: cells, label: { show: true, fontSize: 9 } }],
  }
}

// One line per zone over the time of a load test: byZone = { zone: [[second, value], …] }. The axis spans the whole test
// from the start, so the lines grow into it. stacked: the zones add up (they often have the same number of users).
// atLeast, ceiling: the least and the highest end of the axis; ECharts rounds up, past 100 % too.
export function zoneLinesOption(byZone, { names, colors, unit = '', duration, clock, number = String, stacked = false, atLeast = 1, ceiling = Infinity }) {
  return {
    animation: false,
    grid: { left: 4, right: 12, top: 10, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      confine: true,
      axisPointer: { type: 'line' },
      formatter: (points) =>
        `${clock(points[0].value[0])}<br/>` +
        points.map((p) => `${p.marker}${p.seriesName}: <b>${p.value[1] == null ? '—' : number(p.value[1]) + unit}</b>`).join('<br/>'),
    },
    xAxis: {
      type: 'value',
      min: 0,
      max: duration,
      splitLine: { show: false },
      axisLabel: { fontSize: 10, color: 'var(--tb-muted)', formatter: clock, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: ({ max }) => (max < atLeast ? atLeast : max > 0.8 * ceiling ? ceiling : null),
      splitNumber: 3,
      splitLine: { lineStyle: { color: 'var(--tb-line)' } },
      axisLabel: { fontSize: 10, color: 'var(--tb-muted)', formatter: (v) => number(v) },
    },
    series: Object.entries(byZone).map(([zone, data]) => ({
      id: zone,
      name: names[zone],
      type: 'line',
      data,
      showSymbol: false,
      connectNulls: false,
      ...(stacked ? { stack: 'zones', areaStyle: { opacity: 0.25 } } : {}),
      lineStyle: { width: 2 },
      itemStyle: { color: colors[zone] },
    })),
  }
}
