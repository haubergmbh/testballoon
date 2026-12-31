import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactFlow, { Background, ControlButton, Controls, Handle, Position, Panel, useReactFlow } from 'reactflow'
import 'reactflow/dist/style.css'
import { screenshotUrl } from '../api.js'
import MarkupOverlay from './MarkupOverlay.jsx'
import { useLang } from '../i18n.js'

// Sitemap as an expandable node-graph / mindmap. Built from the crawl
// spanning tree (each screenshot's meta.parent = the page it was first linked from). Start collapsed:
// only root pages are shown; expanding a node reveals its children (and lazy-loads their thumbnails).
// Layout direction is switchable — vertical (top→down, default) or horizontal (left→right).

function ShotNode({ data }) {
  const { t } = useLang()
  const s = data.shot
  const anno = data.anno
  const vertical = data.dir !== 'LR'
  return (
    <div className="bg-white border rounded shadow-sm" style={{ width: 200 }}>
      <Handle type="target" position={vertical ? Position.Top : Position.Left} style={{ opacity: 0 }} />
      <div className="position-relative" style={{ maxHeight: 220, overflow: 'hidden' }}>
        <button
          className="p-0 border-0 bg-transparent w-100 d-block position-relative"
          style={{ cursor: 'zoom-in' }}
          onClick={() => data.onOpen(s)}
          title={data.label}
        >
          <img
            src={screenshotUrl(s.id, s.has_thumb)}
            alt={data.label}
            loading="lazy"
            className="w-100 rounded-top"
            style={{ display: 'block', opacity: s.hidden ? 0.5 : 1 }}
          />
          {data.showNotes && anno && anno.markup && <MarkupOverlay items={anno.markup} width={s.width} height={s.height} markerId={'ahn-' + s.id} />}
        </button>
        <button
          className={'btn btn-sm position-absolute top-0 end-0 m-1 py-0 px-1 border ' + (anno ? 'btn-primary' : 'btn-light')}
          title={t(anno ? 'gal.editNotes' : 'gal.addNotes')}
          aria-label={t(anno ? 'gal.editNotes' : 'gal.addNotes')}
          onClick={() => data.onAnnotate(s)}
        >
          <i className="bi bi-pencil" aria-hidden="true" />
        </button>
      </div>
      {data.showNotes && anno && anno.note_html && (
        <div
          className="px-2 py-1 small border-top bg-light"
          style={{ display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
        >
          <strong>{t('gal.note')}: </strong>
          <span dangerouslySetInnerHTML={{ __html: anno.note_html }} />
        </div>
      )}
      <div className="px-2 py-1 small text-truncate" title={data.label}>
        {data.label}
      </div>
      {data.childCount > 0 && (
        <button className="btn btn-sm btn-outline-primary w-100 rounded-0 rounded-bottom py-0" onClick={() => data.onToggle(data.id)}>
          <i className={'bi ' + (data.expanded ? 'bi-dash' : 'bi-plus')} aria-hidden="true" />{' '}
          {t(data.expanded ? 'gal.collapse' : 'gal.expand', { n: data.childCount })}
        </button>
      )}
      <Handle type="source" position={vertical ? Position.Bottom : Position.Right} style={{ opacity: 0 }} />
    </div>
  )
}

const nodeTypes = { shot: ShotNode }

// The built-in buttons of React Flow only carry English names.
function ZoomControls() {
  const { t } = useLang()
  const flow = useReactFlow()
  const buttons = [
    ['gal.zoomIn', 'bi-plus-lg', () => flow.zoomIn()],
    ['gal.zoomOut', 'bi-dash-lg', () => flow.zoomOut()],
    ['gal.fit', 'bi-fullscreen', () => flow.fitView()],
  ]
  return (
    <Controls showZoom={false} showFitView={false} showInteractive={false}>
      {buttons.map(([key, icon, act]) => (
        <ControlButton key={key} onClick={act} title={t(key)} aria-label={t(key)}>
          <i className={'bi ' + icon} aria-hidden="true" />
        </ControlButton>
      ))}
    </Controls>
  )
}

export default function SitemapGraph({ shots, annos = {}, showNotes = true, onOpen, onAnnotate }) {
  const { t } = useLang()
  const [expanded, setExpanded] = useState(() => new Set())
  const [dir, setDir] = useState('TB') // TB = vertical (top→down, default); LR = horizontal (left→right)
  const toggle = useCallback((id) => {
    setExpanded((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }, [])

  const { nodes, edges } = useMemo(() => {
    const byKey = new Map()
    for (const s of shots) if (s.group_key && !byKey.has(s.group_key)) byKey.set(s.group_key, s)
    const childrenOf = new Map()
    const hasParent = new Set()
    for (const s of shots) {
      const p = s.meta && s.meta.parent
      if (p && byKey.has(p) && p !== s.group_key) {
        if (!childrenOf.has(p)) childrenOf.set(p, [])
        childrenOf.get(p).push(s.group_key)
        hasParent.add(s.group_key)
      }
    }
    const roots = [...byKey.keys()].filter((k) => !hasParent.has(k))
    // Visible = roots + descendants whose whole parent chain is expanded.
    const visible = []
    const depthOf = new Map()
    const walk = (key, depth) => {
      if (depthOf.has(key)) return // guard against link cycles
      visible.push(key)
      depthOf.set(key, depth)
      if (expanded.has(key)) for (const c of childrenOf.get(key) || []) walk(c, depth + 1)
    }
    for (const r of roots) walk(r, 0)

    const perDepth = new Map()
    const nodes = visible.map((key) => {
      const d = depthOf.get(key)
      const idx = perDepth.get(d) || 0
      perDepth.set(d, idx + 1)
      const s = byKey.get(key)
      const children = childrenOf.get(key) || []
      // Vertical (TB): depth grows downward, siblings spread across. Horizontal (LR): depth grows right.
      const position = dir === 'LR' ? { x: d * 300, y: idx * 240 } : { x: idx * 240, y: d * 200 }
      return {
        id: key,
        type: 'shot',
        position,
        data: {
          id: key,
          label: (s.page_url || key).replace(/^https?:\/\//, ''),
          shot: s,
          anno: annos[key],
          showNotes,
          dir,
          childCount: children.length,
          expanded: expanded.has(key),
          onToggle: toggle,
          onOpen,
          onAnnotate,
        },
      }
    })
    const edges = visible
      .filter((k) => hasParent.has(k) && depthOf.has(byKey.get(k).meta.parent))
      .map((k) => ({ id: 'e-' + k, source: byKey.get(k).meta.parent, target: k }))
    return { nodes, edges }
  }, [shots, annos, showNotes, expanded, toggle, onOpen, onAnnotate, dir])

  // The library fixes its two hints for screen readers in English and offers no setting for them.
  const box = useRef(null)
  useEffect(() => {
    for (const [kind, key] of [
      ['node', 'gal.nodeHelp'],
      ['edge', 'gal.edgeHelp'],
    ]) {
      const hint = box.current?.querySelector(`[id^="react-flow__${kind}-desc"]`)
      if (hint) hint.textContent = t(key)
    }
  }, [t, shots.length])

  if (!shots.length) return <p className="sqa-muted mb-0">{t('gal.none')}</p>
  return (
    <div ref={box} style={{ height: 540 }} className="border rounded bg-light">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        minZoom={0.15}
        nodesConnectable={false}
        nodesDraggable
        proOptions={{ hideAttribution: true }}
      >
        <Panel position="top-left">
          <div className="btn-group btn-group-sm bg-white rounded shadow-sm" role="group" title={t('gal.layout')}>
            <button className={'btn btn-outline-secondary' + (dir === 'TB' ? ' active' : '')} onClick={() => setDir('TB')} aria-pressed={dir === 'TB'}>
              <i className="bi bi-arrow-down" aria-hidden="true" /> {t('gal.vertical')}
            </button>
            <button className={'btn btn-outline-secondary' + (dir === 'LR' ? ' active' : '')} onClick={() => setDir('LR')} aria-pressed={dir === 'LR'}>
              <i className="bi bi-arrow-right" aria-hidden="true" /> {t('gal.horizontal')}
            </button>
          </div>
        </Panel>
        <Background />
        <ZoomControls />
      </ReactFlow>
    </div>
  )
}
