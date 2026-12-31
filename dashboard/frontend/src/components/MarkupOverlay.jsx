// Shared vector-markup renderer. Coordinates are relative (0..1); the SVG uses the
// screenshot's NATURAL width×height as its viewBox so the element aspect (the image) matches the viewBox
// aspect → preserveAspectRatio="none" scales uniformly (no distortion). Stroke widths are relative to the
// width so they scale down cleanly in a thumbnail; text/icon sizes are in natural px. One renderer is used
// both by the read-only overlay (mosaic thumbnails) and interactively by the editor.

export function renderMarkupItem(it, key, W, H, opts = {}) {
  const c = it.color || '#e02424'
  const evt = opts.onItemDown ? { onPointerDown: (e) => opts.onItemDown(e, key) } : {}
  const style = {
    pointerEvents: opts.interactive ? 'auto' : 'none',
    cursor: opts.interactive ? 'move' : 'default',
    ...(opts.selected ? { filter: 'drop-shadow(0 0 3px #2f6fed)' } : {}),
  }
  const sw = Math.max(1, W * 0.004)
  if (it.type === 'brush') {
    return (
      <polyline
        key={key}
        {...evt}
        style={style}
        points={it.pts.map((p) => `${p[0] * W},${p[1] * H}`).join(' ')}
        fill="none"
        stroke={c}
        strokeWidth={sw}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    )
  }
  if (it.type === 'arrow') {
    // Draw the head as a filled polygon (not an SVG marker): markers with fill="context-stroke" render
    // unreliably under preserveAspectRatio="none" / in the preview SVGs, so the tip could go missing.
    const x1 = it.x1 * W,
      y1 = it.y1 * H,
      x2 = it.x2 * W,
      y2 = it.y2 * H
    const dx = x2 - x1,
      dy = y2 - y1
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len,
      uy = dy / len // arrow direction
    const nx = -uy,
      ny = ux // perpendicular
    const head = sw * 5 // arrowhead length (scales with stroke)
    const bx = x2 - ux * head,
      by = y2 - uy * head // base of the head (line stops here)
    const pts = `${x2},${y2} ${bx + nx * head * 0.5},${by + ny * head * 0.5} ${bx - nx * head * 0.5},${by - ny * head * 0.5}`
    return (
      <g key={key} {...evt} style={style}>
        <line x1={x1} y1={y1} x2={bx} y2={by} stroke={c} strokeWidth={sw * 1.3} strokeLinecap="round" />
        <polygon points={pts} fill={c} />
      </g>
    )
  }
  if (it.type === 'rect') {
    const x = Math.min(it.x, it.x + it.w) * W
    const y = Math.min(it.y, it.y + it.h) * H
    return <rect key={key} {...evt} style={style} x={x} y={y} width={Math.abs(it.w) * W} height={Math.abs(it.h) * H} fill="none" stroke={c} strokeWidth={sw} />
  }
  if (it.type === 'text') {
    return (
      <text
        key={key}
        {...evt}
        style={{ ...style, paintOrder: 'stroke' }}
        x={it.x * W}
        y={it.y * H}
        fill={c}
        fontSize={it.size || Math.round(W * 0.03)}
        fontWeight="600"
        stroke="#fff"
        strokeWidth={sw}
      >
        {it.text}
      </text>
    )
  }
  if (it.type === 'icon') {
    return (
      <text
        key={key}
        {...evt}
        style={style}
        x={it.x * W}
        y={it.y * H}
        fontSize={it.size || Math.round(W * 0.045)}
        textAnchor="middle"
        dominantBaseline="central"
      >
        {it.icon}
      </text>
    )
  }
  return null
}

// Read-only overlay for a thumbnail (or any fixed image). W/H = the screenshot's natural dimensions.
// `style` lets a caller clip/fade it (e.g. the slider/onion compare modes).
export default function MarkupOverlay({ items, width, height, markerId = 'ahm', style }) {
  const W = width || 1000
  const H = height || 1000
  if (!items || !items.length) return null
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="position-absolute top-0 start-0 w-100 h-100"
      style={{ pointerEvents: 'none', ...(style || {}) }}
    >
      <defs>
        <marker id={markerId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
          <path d="M0,0 L6,3 L0,6 Z" fill="context-stroke" />
        </marker>
      </defs>
      {items.map((it, i) => renderMarkupItem(it, i, W, H))}
    </svg>
  )
}
