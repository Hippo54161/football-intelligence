/* Realistic, interactive pitch: mown grass stripes, full markings with goal frames, optional 3D tilt,
   wheel zoom, drag pan, double-click reset, SVG export. Children use pitch metres via px()/py(). */
import { useRef, useState, type ReactNode, type MouseEvent, type WheelEvent } from 'react'
import { density, densityImage } from './density'

export const L = 105, W = 68
export const px = (x: number) => (x * L) / 100
export const py = (y: number) => (y * W) / 100
const PAD = 4

export function RealPitch({ children, title, height, tiltable = true, defaultTilt = false, onPitchClick, initialView }: {
  children?: ReactNode; title?: string; height?: number; tiltable?: boolean; defaultTilt?: boolean
  onPitchClick?: (x: number, y: number) => void
  /** start zoomed on this region (pitch metres: left x, centre y, width) */
  initialView?: { x: number; cy: number; w: number }
}) {
  const ref = useRef<SVGSVGElement>(null)
  const [vb, setVb] = useState(() => {
    if (!initialView) return { x: -PAD, y: -PAD, w: L + 2 * PAD, h: W + 2 * PAD }
    const h = (initialView.w * (W + 2 * PAD)) / (L + 2 * PAD)
    return { x: initialView.x, y: Math.min(W + PAD - h, Math.max(-PAD, initialView.cy - h / 2)), w: initialView.w, h }
  })
  const [tilt, setTilt] = useState(defaultTilt)
  const drag = useRef<{ x: number; y: number; vb: typeof vb } | null>(null)
  const full = { x: -PAD, y: -PAD, w: L + 2 * PAD, h: W + 2 * PAD }

  const toSvg = (cx: number, cy: number) => {
    const r = ref.current!.getBoundingClientRect()
    return { x: vb.x + ((cx - r.left) / r.width) * vb.w, y: vb.y + ((cy - r.top) / r.height) * vb.h }
  }
  const zoom = (f: number, cx?: number, cy?: number) => {
    const c = cx != null && cy != null ? toSvg(cx, cy) : { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 }
    const w = Math.min(full.w, Math.max(12, vb.w * f)), h = (w * full.h) / full.w
    setVb({ x: c.x - ((c.x - vb.x) / vb.w) * w, y: c.y - ((c.y - vb.y) / vb.h) * h, w, h })
  }
  const onWheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey && !e.altKey) return; e.preventDefault(); zoom(e.deltaY > 0 ? 1.15 : 0.87, e.clientX, e.clientY) }
  const onDown = (e: MouseEvent) => { if (vb.w < full.w) drag.current = { x: e.clientX, y: e.clientY, vb } }
  const onMove = (e: MouseEvent) => {
    const d = drag.current
    if (!d) return
    const r = ref.current!.getBoundingClientRect()
    setVb({ ...d.vb, x: d.vb.x - ((e.clientX - d.x) / r.width) * d.vb.w, y: d.vb.y - ((e.clientY - d.y) / r.height) * d.vb.h })
  }
  const onUp = (e: MouseEvent) => {
    const d = drag.current
    drag.current = null
    if (onPitchClick && (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4)) {
      const p = toSvg(e.clientX, e.clientY)
      if (p.x >= 0 && p.x <= L && p.y >= 0 && p.y <= W) onPitchClick((p.x / L) * 100, (p.y / W) * 100)
    }
  }
  const exportSvg = () => {
    if (!ref.current) return
    const s = new XMLSerializer().serializeToString(ref.current)
    const css = getComputedStyle(document.documentElement)
    const resolved = s.replace(/var\((--[a-z0-9-]+)\)/g, (_, v) => css.getPropertyValue(v).trim() || '#888')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([`<?xml version="1.0"?>\n${resolved}`], { type: 'image/svg+xml' }))
    a.download = `${(title ?? 'terrain').replace(/\s+/g, '_')}.svg`; a.click()
  }
  const stripes = 14
  return (
    <div className={`rp-wrap${tilt ? ' tilt' : ''}`}>
      <div className="rp-tools">
        <button className="rp-btn" onClick={() => zoom(0.75)} title="Zoomer (ou Ctrl + molette)">+</button>
        <button className="rp-btn" onClick={() => zoom(1.33)} title="Dézoomer">−</button>
        <button className="rp-btn" onClick={() => setVb(full)} title="Vue complète">⤢</button>
        {tiltable && <button className={`rp-btn${tilt ? ' on' : ''}`} onClick={() => setTilt(!tilt)} title="Vue 3D inclinée">3D</button>}
        <button className="rp-btn" onClick={exportSvg} title="Exporter en SVG">⤓</button>
      </div>
      <div className="rp-stage">
        <svg ref={ref} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className="rp-svg"
          xmlns="http://www.w3.org/2000/svg" role="img" aria-label={title} onWheel={onWheel}
          onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={() => { drag.current = null }} onDoubleClick={() => setVb(full)}
          style={{ cursor: vb.w < full.w ? 'grab' : onPitchClick ? 'crosshair' : 'default', ...(height ? { height } : {}) }}>
          <defs>
            <radialGradient id="rp-vignette" cx="50%" cy="50%" r="70%"><stop offset="60%" stopColor="#000" stopOpacity="0" /><stop offset="100%" stopColor="#000" stopOpacity="0.35" /></radialGradient>
            <linearGradient id="rp-grass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1f4a2c" /><stop offset="1" stopColor="#173d23" /></linearGradient>
          </defs>
          <rect x={-PAD} y={-PAD} width={L + 2 * PAD} height={W + 2 * PAD} fill="#132e1c" />
          <rect x={-1.5} y={-1.5} width={L + 3} height={W + 3} fill="url(#rp-grass)" />
          {Array.from({ length: stripes }, (_, i) => i % 2 === 0 && <rect key={i} x={(i * L) / stripes} y={-1.5} width={L / stripes} height={W + 3} fill="#ffffff" opacity={0.035} />)}
          <rect x={-1.5} y={-1.5} width={L + 3} height={W + 3} fill="url(#rp-vignette)" />
          <g className="rp-lines">
            <rect x={0} y={0} width={L} height={W} />
            <line x1={L / 2} y1={0} x2={L / 2} y2={W} />
            <circle cx={L / 2} cy={W / 2} r={9.15} />
            <circle cx={L / 2} cy={W / 2} r={0.4} className="dot" />
            {[0, 1].map((s) => {
              const x0 = s ? L : 0, d = s ? -1 : 1
              return (
                <g key={s}>
                  <rect x={s ? L - 16.5 : 0} y={(W - 40.32) / 2} width={16.5} height={40.32} />
                  <rect x={s ? L - 5.5 : 0} y={(W - 18.32) / 2} width={5.5} height={18.32} />
                  <circle cx={x0 + d * 11} cy={W / 2} r={0.4} className="dot" />
                  <path d={`M ${x0 + d * 16.5} ${W / 2 - 7.31} A 9.15 9.15 0 0 ${s ? 0 : 1} ${x0 + d * 16.5} ${W / 2 + 7.31}`} />
                  <rect x={s ? L : -1.8} y={(W - 7.32) / 2} width={1.8} height={7.32} className="goal" />
                  {[0, W].map((cy) => <path key={cy} d={`M ${x0} ${cy === 0 ? 1 : W - 1} A 1 1 0 0 ${(s ? 1 : 0) ^ (cy === 0 ? 0 : 1)} ${x0 + d} ${cy}`} />)}
                </g>)
            })}
          </g>
          <text x={1} y={-1.2} className="rp-dir">attaque →</text>
          {children}
        </svg>
      </div>
    </div>
  )
}

/** Smooth density layer (KDE) for points in app coordinates. */
export function DensityLayer({ points, sigma = 4.5 }: { points: [number, number][]; sigma?: number }) {
  if (!points.length) return null
  const g = density(points, 84, 54, sigma)
  // many points (a whole team) -> stronger contrast; few points (one player) -> keep more of the spread
  return <image href={densityImage(g, points.length > 600 ? 2.4 : 1.5)} x={0} y={0} width={L} height={W} preserveAspectRatio="none" style={{ imageRendering: 'auto', mixBlendMode: 'screen' }} />
}
