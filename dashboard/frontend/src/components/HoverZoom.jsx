import { useEffect, useRef, useState } from 'react'

// An image with a circular magnifier loupe that follows the cursor. When
// `pos` (a relative {x,y} in 0..1) is supplied the loupe is driven externally — so two HoverZoom side by
// side can share one cursor position and magnify the SAME spot of baseline and other simultaneously.
// Otherwise it tracks its own hover. `onMove`/`onLeave` report the relative position back to the parent.
export default function HoverZoom({ src, alt, zoom = 3, size = 190, pos, onMove, onLeave }) {
  const ref = useRef(null)
  const [dim, setDim] = useState({ w: 0, h: 0 })
  const [local, setLocal] = useState(null)

  useEffect(() => {
    const measure = () => {
      const el = ref.current
      if (el) setDim({ w: el.clientWidth, h: el.clientHeight })
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (ref.current) ro.observe(ref.current)
    return () => ro.disconnect()
  }, [src])

  const rel = pos !== undefined ? pos : local

  function move(e) {
    const r = ref.current.getBoundingClientRect()
    const p = {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    }
    if (onMove) onMove(p)
    else setLocal(p)
  }
  function leave() {
    if (onLeave) onLeave()
    else setLocal(null)
  }

  return (
    <div ref={ref} className="position-relative" style={{ cursor: 'zoom-in', touchAction: 'none' }} onPointerMove={move} onPointerLeave={leave}>
      <img src={src} alt={alt} className="img-fluid d-block w-100 border rounded bg-white" draggable={false} />
      {rel && dim.w > 0 && (
        <div
          style={{
            position: 'absolute',
            left: `${rel.x * 100}%`,
            top: `${rel.y * 100}%`,
            transform: 'translate(-50%, -50%)',
            width: size,
            height: size,
            borderRadius: '50%',
            border: '2px solid #2f6fed',
            boxShadow: '0 2px 10px rgba(0,0,0,0.35)',
            overflow: 'hidden',
            pointerEvents: 'none',
            backgroundColor: '#fff',
            backgroundImage: `url("${src}")`,
            backgroundRepeat: 'no-repeat',
            backgroundSize: `${dim.w * zoom}px ${dim.h * zoom}px`,
            backgroundPosition: `${size / 2 - rel.x * dim.w * zoom}px ${size / 2 - rel.y * dim.h * zoom}px`,
          }}
        />
      )}
    </div>
  )
}
