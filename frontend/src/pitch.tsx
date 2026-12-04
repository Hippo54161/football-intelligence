/* Realistic pitch (105 x 68 m, IFAB markings) and tactical map layers.
   Data coordinates are normalised 0-100 (x: own goal -> opponent goal, y: left -> right touchline). */
import { useRef, useState, type ReactNode } from 'react'
import { fmt, type Any } from './api'

const L = 105, W = 68
export const mx = (x: number) => (x * L) / 100
export const my = (y: number) => (y * W) / 100

export function Pitch({ children, title, onExport }: { children?: ReactNode; title?: string; onExport?: boolean }) {
  const ref = useRef<SVGSVGElement>(null)
  const download = () => {
    if (!ref.current) return
    const s = new XMLSerializer().serializeToString(ref.current)
    const css = getComputedStyle(document.documentElement)
    const resolved = s.replace(/var\((--[a-z0-9-]+)\)/g, (_, v) => css.getPropertyValue(v).trim() || '#888')
    const blob = new Blob([`<?xml version="1.0"?>\n${resolved}`], { type: 'image/svg+xml' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = `${(title ?? 'carte').replace(/\s+/g, '_')}.svg`; a.click()
  }
  return (
    <div className="pitch-wrap">
      <svg ref={ref} viewBox="-3 -3 111 74" className="pitch2" xmlns="http://www.w3.org/2000/svg" role="img" aria-label={title}>
        <rect x={-3} y={-3} width={111} height={74} fill="var(--pitch-bg)" />
        <g className="pm">
          <rect x={0} y={0} width={L} height={W} />
          <line x1={L / 2} y1={0} x2={L / 2} y2={W} />
          <circle cx={L / 2} cy={W / 2} r={9.15} />
          <circle cx={L / 2} cy={W / 2} r={0.35} className="dot" />
          {[0, 1].map((side) => {
            const x0 = side ? L : 0, d = side ? -1 : 1
            return (
              <g key={side}>
                <rect x={side ? L - 16.5 : 0} y={(W - 40.32) / 2} width={16.5} height={40.32} />
                <rect x={side ? L - 5.5 : 0} y={(W - 18.32) / 2} width={5.5} height={18.32} />
                <circle cx={x0 + d * 11} cy={W / 2} r={0.35} className="dot" />
                <path d={`M ${x0 + d * 16.5} ${W / 2 - 7.31} A 9.15 9.15 0 0 ${side ? 0 : 1} ${x0 + d * 16.5} ${W / 2 + 7.31}`} />
                <rect x={side ? L : -2} y={(W - 7.32) / 2} width={2} height={7.32} />
              </g>
            )
          })}
        </g>
        <text x={1} y={-0.8} className="pitch-dir">attaque →</text>
        {children}
      </svg>
      {onExport && <button className="btn ghost sm export-svg" onClick={download} title="Exporter la visualisation en SVG">⤓ SVG</button>}
    </div>
  )
}

export function HeatLayer({ grid, max, title }: { grid: number[][]; max?: number; title?: (v: number) => string }) {
  const rows = grid.length, cols = grid[0]?.length ?? 1
  const m = max ?? Math.max(1e-9, ...grid.flat())
  return (
    <g>
      {grid.map((row, j) => row.map((v, i) => (
        <rect key={`${i}-${j}`} x={(i * L) / cols} y={(j * W) / rows} width={L / cols} height={W / rows}
          fill="var(--series-1)" fillOpacity={v > 0 ? 0.08 + 0.75 * (v / m) : 0}>
          <title>{title ? title(v) : `${v}`}</title>
        </rect>
      )))}
    </g>
  )
}

function Arrow({ p, color, dashed, width = 0.35, onClick, active }: { p: Any; color: string; dashed?: boolean; width?: number; onClick?: () => void; active?: boolean }) {
  const x1 = mx(p.x), y1 = my(p.y), x2 = mx(p.end_x), y2 = my(p.end_y)
  const a = Math.atan2(y2 - y1, x2 - x1), h = 1.3
  return (
    <g onClick={onClick} className="hit">
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={2.2} />
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={active ? width * 2.2 : width} strokeDasharray={dashed ? '1 0.8' : undefined} strokeOpacity={0.85} />
      <path d={`M ${x2} ${y2} L ${x2 - h * Math.cos(a - 0.4)} ${y2 - h * Math.sin(a - 0.4)} L ${x2 - h * Math.cos(a + 0.4)} ${y2 - h * Math.sin(a + 0.4)} Z`} fill={color} fillOpacity={0.85} />
    </g>
  )
}

export const PASS_FILTERS: Record<string, { label: string; f: (p: Any) => boolean }> = {
  all: { label: 'Toutes', f: () => true },
  complete: { label: 'Réussies', f: (p) => p.complete === true },
  incomplete: { label: 'Ratées', f: (p) => p.complete === false },
  progressive: { label: 'Progressives', f: (p) => p.progressive },
  forward: { label: 'Vers l\'avant', f: (p) => p.direction === 'forward' },
  lateral: { label: 'Latérales', f: (p) => p.direction === 'lateral' },
  backward: { label: 'Vers l\'arrière', f: (p) => p.direction === 'backward' },
  long: { label: 'Longues (≥ 32 m)', f: (p) => p.long },
  final_third: { label: 'Vers le dernier tiers', f: (p) => p.into_final_third },
  box: { label: 'Dans la surface', f: (p) => p.into_box },
  key: { label: 'Passes clés', f: (p) => p.key_pass },
  assist: { label: 'Passes décisives', f: (p) => p.assist },
}

export function PassMapView({ data }: { data: Any }) {
  const [filter, setFilter] = useState('progressive')
  const [sel, setSel] = useState<Any | null>(null)
  const list = data.passes.filter(PASS_FILTERS[filter].f)
  return (
    <div className="map-block">
      <div className="chips">{Object.entries(PASS_FILTERS).map(([k, v]) => (
        <button key={k} className={`chip ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{v.label}</button>))}</div>
      <Pitch title={`Passes ${PASS_FILTERS[filter].label}`} onExport>
        {list.slice(0, 600).map((p: Any) => (
          <Arrow key={p.id} p={p} color={p.complete === false ? 'var(--fail)' : p.assist || p.key_pass ? 'var(--series-2)' : 'var(--series-1)'}
            dashed={p.complete === false} active={sel?.id === p.id} onClick={() => setSel(p)} />
        ))}
      </Pitch>
      <div className="legend-row">
        <span><i className="sw" style={{ background: 'var(--series-1)' }} />Réussie</span>
        <span><i className="sw dashed" style={{ borderColor: 'var(--fail)' }} />Ratée</span>
        <span><i className="sw" style={{ background: 'var(--series-2)' }} />Passe clé / décisive</span>
        <span className="muted">{list.length} passe(s){list.length > 600 ? ' (600 affichées)' : ''}</span>
      </div>
      {sel && <div className="detail small">{sel.minute}' · {fmt(sel.length_m, 1)} m · {sel.direction} · {sel.complete ? 'réussie' : 'ratée'}{sel.recipient ? ` → ${sel.recipient}` : ''}{sel.progressive ? ' · progressive' : ''}</div>}
    </div>
  )
}

export function ShotMapView({ data }: { data: Any }) {
  const [sel, setSel] = useState<Any | null>(null)
  return (
    <div className="map-block">
      <Pitch title="Carte des tirs" onExport>
        {data.shots.map((s: Any) => {
          const r = 0.7 + Math.sqrt(s.xg ?? 0.05) * 3.2
          const cx = mx(s.x), cy = my(s.y)
          return (
            <g key={s.id} className="hit" onClick={() => setSel(s)}>
              <circle cx={cx} cy={cy} r={Math.max(r, 1.8)} fill="transparent" />
              {s.blocked ? <path d={`M ${cx - r} ${cy - r} L ${cx + r} ${cy + r} M ${cx + r} ${cy - r} L ${cx - r} ${cy + r}`} stroke="var(--text-muted)" strokeWidth={0.4} />
                : <circle cx={cx} cy={cy} r={r} fill={s.goal ? 'var(--series-2)' : s.on_target ? 'var(--series-1)' : 'transparent'}
                  fillOpacity={s.goal ? 0.95 : 0.55} stroke={s.goal ? 'var(--surface-1)' : 'var(--series-1)'} strokeWidth={0.3} />}
              <title>{`${s.minute}' · ${s.outcome} · xG ${s.xg ?? 'n/d'} · ${s.distance_m} m · ${s.body_part ?? ''}`}</title>
            </g>
          )
        })}
      </Pitch>
      <div className="legend-row">
        <span><i className="sw round" style={{ background: 'var(--series-2)' }} />But</span>
        <span><i className="sw round" style={{ background: 'var(--series-1)', opacity: .6 }} />Cadré</span>
        <span><i className="sw round hollow" style={{ borderColor: 'var(--series-1)' }} />Non cadré</span>
        <span>✕ Contré</span><span className="muted">Taille = xG (fournisseur, ou modèle ouvert pour les tirs codés en vidéo)</span>
      </div>
      {sel && <div className="detail small">{sel.minute}' · {sel.outcome} · xG {fmt(sel.xg, 3)} · {sel.distance_m} m · {sel.body_part ?? 'pied inconnu'} · {sel.situation ?? 'situation inconnue'}</div>}
    </div>
  )
}

const DEF_LABELS: Record<string, string> = {
  tackle: 'Tacles', interception: 'Interceptions', recovery: 'Récupérations', duel: 'Duels au sol', aerial: 'Duels aériens',
  clearance: 'Dégagements', pressure: 'Pressings', block: 'Contres', error: 'Erreurs',
}

export function DefensiveMapView({ data }: { data: Any }) {
  const types = Object.keys(data.by_type)
  const [t, setT] = useState(types.includes('tackle') ? 'tackle' : types[0])
  const acts = data.actions.filter((a: Any) => a.type === t)
  return (
    <div className="map-block">
      <div className="chips">{types.map((k) => <button key={k} className={`chip ${t === k ? 'on' : ''}`} onClick={() => setT(k)}>{DEF_LABELS[k] ?? k} ({data.by_type[k].n})</button>)}</div>
      <Pitch title={`Défense ${DEF_LABELS[t] ?? t}`} onExport>
        {acts.map((a: Any) => (
          <circle key={a.id} cx={mx(a.x)} cy={my(a.y)} r={0.95} fill={a.success === false ? 'transparent' : 'var(--series-1)'}
            stroke={a.success === false ? 'var(--fail)' : 'var(--surface-1)'} strokeWidth={0.3}>
            <title>{`${a.minute}' · ${DEF_LABELS[a.type] ?? a.type} · ${a.success === null ? 'issue non renseignée' : a.success ? 'gagné' : 'perdu'}`}</title>
          </circle>
        ))}
        {data.avg_height_m && <line x1={data.avg_height_m} y1={0} x2={data.avg_height_m} y2={W} stroke="var(--series-2)" strokeDasharray="1.2 1" strokeWidth={0.35} />}
      </Pitch>
      <div className="legend-row">
        <span><i className="sw round" style={{ background: 'var(--series-1)' }} />Gagné / réalisé</span>
        <span><i className="sw round hollow" style={{ borderColor: 'var(--fail)' }} />Perdu</span>
        <span><i className="sw dashed" style={{ borderColor: 'var(--series-2)' }} />Hauteur moyenne ({fmt(data.avg_height_m, 1)} m)</span>
        {data.by_type[t]?.success_rate !== null && <span>Réussite {fmt(data.by_type[t]?.success_rate, 0)} %</span>}
      </div>
    </div>
  )
}

export function DribbleCarryView({ data }: { data: Any }) {
  const [mode, setMode] = useState<'carries' | 'dribbles' | 'losses'>('carries')
  return (
    <div className="map-block">
      <div className="chips">
        <button className={`chip ${mode === 'carries' ? 'on' : ''}`} onClick={() => setMode('carries')}>Conduites ({data.summary.carries})</button>
        <button className={`chip ${mode === 'dribbles' ? 'on' : ''}`} onClick={() => setMode('dribbles')}>Dribbles ({data.summary.dribbles})</button>
        <button className={`chip ${mode === 'losses' ? 'on' : ''}`} onClick={() => setMode('losses')}>Pertes ({data.summary.losses})</button>
      </div>
      <Pitch title={`Dribbles et conduites ${mode}`} onExport>
        {mode === 'carries' && data.carries.map((c: Any) => <Arrow key={c.id} p={c} color={c.progressive ? 'var(--series-2)' : 'var(--series-1)'} width={c.progressive ? 0.45 : 0.25} />)}
        {mode === 'dribbles' && data.dribbles.map((d: Any) => <circle key={d.id} cx={mx(d.x)} cy={my(d.y)} r={1} fill={d.success ? 'var(--series-1)' : 'transparent'} stroke={d.success ? 'var(--surface-1)' : 'var(--fail)'} strokeWidth={0.3}><title>{`${d.minute}' · ${d.success ? 'réussi' : 'raté'}`}</title></circle>)}
        {mode === 'losses' && data.losses.map((l: Any) => { const cx = mx(l.x), cy = my(l.y); return <path key={l.id} d={`M ${cx - .8} ${cy - .8} L ${cx + .8} ${cy + .8} M ${cx + .8} ${cy - .8} L ${cx - .8} ${cy + .8}`} stroke="var(--fail)" strokeWidth={0.35}><title>{l.type}</title></path> })}
      </Pitch>
      <div className="legend-row small">
        {mode === 'carries' && <><span><i className="sw" style={{ background: 'var(--series-2)' }} />Conduite progressive ({data.summary.progressive_carries})</span><span>{fmt(data.summary.metres_gained, 0)} m gagnés</span></>}
        {mode === 'dribbles' && <span>Réussite {fmt(data.summary.dribble_success, 0)} % ({data.summary.dribbles_won}/{data.summary.dribbles})</span>}
        {mode === 'losses' && <span>Dépossessions et dribbles ratés</span>}
      </div>
    </div>
  )
}

export function AvgPositionView({ data }: { data: Any }) {
  const pts = [
    { k: 'with_ball', label: 'Avec ballon', c: 'var(--series-1)' }, { k: 'without_ball', label: 'Actions défensives', c: 'var(--series-2)' },
    { k: 'offensive_phase', label: 'Phase offensive', c: 'var(--series-3)' },
  ].filter((p) => data[p.k])
  const sys = Object.entries(data.by_system ?? {}) as [string, Any][]
  return (
    <div className="map-block">
      <Pitch title="Positions moyennes" onExport>
        {sys.map(([name, p]) => p && <g key={name}><circle cx={mx(p.x)} cy={my(p.y)} r={1.1} fill="none" stroke="var(--text-muted)" strokeWidth={0.3} /><text x={mx(p.x)} y={my(p.y) + 3} className="pn-label2">{name}</text></g>)}
        {pts.map((p) => <g key={p.k}><circle cx={mx(data[p.k].x)} cy={my(data[p.k].y)} r={1.7} fill={p.c} stroke="var(--surface-1)" strokeWidth={0.35}><title>{`${p.label} : x=${data[p.k].x}, y=${data[p.k].y} (n=${data[p.k].n})`}</title></circle></g>)}
      </Pitch>
      <div className="legend-row">{pts.map((p) => <span key={p.k}><i className="sw round" style={{ background: p.c }} />{p.label}</span>)}
        {sys.length > 0 && <span><i className="sw round hollow" style={{ borderColor: 'var(--text-muted)' }} />Selon le système</span>}</div>
    </div>
  )
}

export function InfluenceView({ data }: { data: Any }) {
  const cats = Object.entries(data.categories) as [string, Any][]
  const [c, setC] = useState([...cats].sort((a, b) => b[1].total - a[1].total)[0][0])
  const max = Math.max(1e-9, ...cats.flatMap(([, v]) => v.grid.flat() as number[]))
  return (
    <div className="map-block">
      <div className="chips">{cats.map(([k, v]) => <button key={k} className={`chip ${c === k ? 'on' : ''}`} onClick={() => setC(k)}>{v.label} · {fmt(v.total, 2)} xT</button>)}</div>
      <Pitch title={`Influence ${data.categories[c].label}`} onExport>
        <HeatLayer grid={data.categories[c].grid} max={max} title={(v) => `${v.toFixed(3)} xT`} />
      </Pitch>
      <div className="muted small">{data.method}</div>
    </div>
  )
}

export function PlayerNetworkView({ net }: { net: Any }) {
  const pos: Record<number, Any> = Object.fromEntries(net.nodes.map((n: Any) => [n.player_id, n]))
  const maxE = Math.max(1, ...net.edges.map((e: Any) => e.count))
  return (
    <div className="map-block">
      <Pitch title="Réseau de passes du joueur" onExport>
        {net.edges.map((e: Any, i: number) => pos[e.from] && pos[e.to] && (
          <line key={i} x1={mx(pos[e.from].x)} y1={my(pos[e.from].y)} x2={mx(pos[e.to].x)} y2={my(pos[e.to].y)}
            stroke="var(--series-1)" strokeOpacity={0.2 + 0.6 * (e.count / maxE)} strokeWidth={0.2 + 1.1 * (e.count / maxE)}>
            <title>{`${pos[e.from].name} → ${pos[e.to].name} : ${e.count} passes`}</title>
          </line>))}
        {net.nodes.map((n: Any) => (
          <g key={n.player_id}>
            <circle cx={mx(n.x)} cy={my(n.y)} r={n.focus ? 2 : 1.3} fill={n.focus ? 'var(--series-2)' : 'var(--series-1)'} stroke="var(--surface-1)" strokeWidth={0.35} />
            <text x={mx(n.x)} y={my(n.y) - 2.4} className="pn-label2">{n.name.split(' ').slice(-1)[0]}</text>
          </g>))}
      </Pitch>
      <div className="muted small">{net.method}</div>
    </div>
  )
}
