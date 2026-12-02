import type { ReactNode } from 'react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, Line, LineChart, PolarAngleAxis, PolarGrid,
  PolarRadiusAxis, Radar, RadarChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { fmt, type Any } from './api'

const S1 = 'var(--series-1)'
const AXIS = { stroke: 'var(--text-muted)', fontSize: 11, tickLine: false, axisLine: false }
const GRID = <CartesianGrid stroke="var(--grid)" vertical={false} />
const TIP = {
  contentStyle: { background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 },
  labelStyle: { color: 'var(--text-secondary)' }, itemStyle: { color: 'var(--text-primary)' },
}

export function PercentileRadar({ data }: { data: Any[] }) {
  const d = data.filter((m) => m.percentile !== null).map((m) => ({ ...m, short: m.label.replace(' /90', '').slice(0, 22) }))
  if (d.length < 3) return <div className="empty">Pas assez d'indicateurs comparables pour un radar.</div>
  return (
    <ResponsiveContainer width="100%" height={320}>
      <RadarChart data={d} outerRadius="62%" margin={{ top: 10, right: 40, bottom: 10, left: 40 }}>
        <PolarGrid stroke="var(--grid)" />
        <PolarAngleAxis dataKey="short" tick={{ fill: 'var(--text-secondary)', fontSize: 10 }} />
        <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
        <Radar dataKey="percentile" name="Percentile" stroke={S1} strokeWidth={2} fill={S1} fillOpacity={0.22} dot={{ r: 3 }} isAnimationActive={false} />
        <Tooltip {...TIP} formatter={(v) => [`p${fmt(v as number, 0)}`, 'Percentile']} />
      </RadarChart>
    </ResponsiveContainer>
  )
}

export function SeriesLine({ data, x, y, name, refY, height = 220, yLabel }: {
  data: Any[]; x: string; y: string; name: string; refY?: number; height?: number; yLabel?: string
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        {GRID}
        <XAxis dataKey={x} {...AXIS} minTickGap={24} />
        <YAxis {...AXIS} width={44} label={yLabel ? { value: yLabel, angle: -90, position: 'insideLeft', fill: 'var(--text-muted)', fontSize: 11 } : undefined} />
        {refY !== undefined && <ReferenceLine y={refY} stroke="var(--text-muted)" strokeDasharray="4 4" />}
        <Tooltip {...TIP} />
        <Line type="monotone" dataKey={y} name={name} stroke={S1} strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} activeDot={{ r: 5 }} />
      </LineChart>
    </ResponsiveContainer>
  )
}

export function AcwrChart({ daily }: { daily: Any[] }) {
  const d = daily.filter((x) => x.acwr_rolling !== null || x.acwr_ewma !== null)
  if (!d.length) return <div className="empty">Historique &lt; 28 jours : ACWR non calculable.</div>
  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart data={d} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        {GRID}
        <XAxis dataKey="date" {...AXIS} minTickGap={40} />
        <YAxis {...AXIS} width={36} domain={[0, 'auto']} />
        <ReferenceLine y={0.8} stroke="var(--text-muted)" strokeDasharray="3 3" />
        <ReferenceLine y={1.3} stroke="var(--text-muted)" strokeDasharray="3 3" />
        <Tooltip {...TIP} />
        <Legend wrapperStyle={{ fontSize: 12, color: 'var(--text-secondary)' }} />
        <Line dataKey="acwr_rolling" name="ACWR moyennes glissantes" stroke="var(--cat-1)" strokeWidth={2} dot={false} />
        <Line dataKey="acwr_ewma" name="ACWR EWMA" stroke="var(--cat-2)" strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  )
}

export function SpeedCurve({ display }: { display: Any }) {
  if (!display?.speed_kmh) return <div className="empty">Pas de série temporelle (résumé fabricant).</div>
  const d = display.t.map((t: number, i: number) => ({ min: +(t / 60).toFixed(1), v: display.speed_kmh[i] }))
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={d} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        {GRID}
        <XAxis dataKey="min" {...AXIS} unit=" min" minTickGap={40} type="number" domain={['dataMin', 'dataMax']} />
        <YAxis {...AXIS} width={36} unit="" />
        <ReferenceLine y={25.2} stroke="var(--text-muted)" strokeDasharray="4 4" label={{ value: 'sprint 25,2', fill: 'var(--text-muted)', fontSize: 10, position: 'right' }} />
        <Tooltip {...TIP} formatter={(v) => [`${fmt(v as number, 1)} km/h`, 'Vitesse']} labelFormatter={(l) => `${l} min`} />
        <Area dataKey="v" stroke={S1} strokeWidth={1.5} fill={S1} fillOpacity={0.15} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  )
}

export function ZoneBars({ zones }: { zones: Any[] }) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={zones} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} barCategoryGap={6}>
        {GRID}
        <XAxis dataKey="zone" {...AXIS} />
        <YAxis {...AXIS} width={44} />
        <Tooltip {...TIP} formatter={(v) => [`${fmt(v as number, 0)} m`, 'Distance']} cursor={{ fill: 'var(--hover)' }} />
        <Bar dataKey="distance_m" fill={S1} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function GroupedBars({ data, keys }: { data: Any[]; keys: { key: string; name: string }[] }) {
  const colors = keys.length === 1 ? ['var(--series-1)'] : ['var(--cat-1)', 'var(--cat-2)', 'var(--cat-3)']
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} barGap={2}>
        {GRID}
        <XAxis dataKey="label" {...AXIS} />
        <YAxis {...AXIS} width={44} />
        <Tooltip {...TIP} cursor={{ fill: 'var(--hover)' }} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {keys.map((k, i) => <Bar key={k.key} dataKey={k.key} name={k.name} fill={colors[i]} radius={[4, 4, 0, 0]} />)}
      </BarChart>
    </ResponsiveContainer>
  )
}

function Pitch({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="-2 -2 104 72" className="pitch">
      <rect x="0" y="0" width="100" height="68" className="pl" />
      <line x1="50" y1="0" x2="50" y2="68" className="pl" />
      <circle cx="50" cy="34" r="9.15" className="pl" />
      <rect x="0" y="13.84" width="16.5" height="40.32" className="pl" />
      <rect x="83.5" y="13.84" width="16.5" height="40.32" className="pl" />
      {children}
    </svg>
  )
}

export function Heatmap({ grid }: { grid: number[][] }) {
  const max = Math.max(1, ...grid.flat())
  const rows = grid.length, cols = grid[0].length
  return (
    <Pitch>
      {grid.map((row, j) => row.map((v, i) => (
        <rect key={`${i}-${j}`} x={(i * 100) / cols} y={68 - ((j + 1) * 68) / rows} width={100 / cols} height={68 / rows}
          fill="var(--series-1)" fillOpacity={v ? 0.08 + 0.8 * (v / max) : 0}>
          <title>{v} action(s)</title>
        </rect>
      )))}
    </Pitch>
  )
}

export function PassNetwork({ net }: { net: Any }) {
  const pos: Record<number, Any> = Object.fromEntries(net.nodes.map((n: Any) => [n.player_id, n]))
  const maxE = Math.max(1, ...net.edges.map((e: Any) => e.count))
  return (
    <Pitch>
      {net.edges.map((e: Any, i: number) => pos[e.from] && pos[e.to] && (
        <line key={i} x1={pos[e.from].x} y1={68 - pos[e.from].y * 0.68} x2={pos[e.to].x} y2={68 - pos[e.to].y * 0.68}
          stroke="var(--series-1)" strokeOpacity={0.15 + 0.5 * (e.count / maxE)} strokeWidth={0.15 + 0.7 * (e.count / maxE)}>
          <title>{pos[e.from].name} → {pos[e.to].name} : {e.count} passes</title>
        </line>
      ))}
      {net.nodes.map((n: Any) => (
        <g key={n.player_id}>
          <circle cx={n.x} cy={68 - n.y * 0.68} r={0.8 + Math.sqrt(n.passes) * 0.12} fill="var(--series-2)" stroke="var(--surface-1)" strokeWidth={0.4}>
            <title>{n.name} — {n.passes} passes</title>
          </circle>
          <text x={n.x} y={68 - n.y * 0.68 - 1.8} className="pn-label">{n.name.split(' ').slice(-1)[0]}</text>
        </g>
      ))}
    </Pitch>
  )
}

export function Track({ display }: { display: Any }) {
  if (!display?.track_x) return <div className="empty">Pas de coordonnées de position dans ce fichier.</div>
  const xs: number[] = display.track_x, ys: number[] = display.track_y
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const w = maxX - minX || 1, h = maxY - minY || 1
  const pts = xs.map((x, i) => `${((x - minX) / w) * 100},${(1 - (ys[i] - minY) / h) * 60}`).join(' ')
  return (
    <svg viewBox="-2 -2 104 64" className="track">
      <polyline points={pts} fill="none" stroke="var(--series-1)" strokeWidth={0.35} strokeOpacity={0.7} />
      <text x="0" y="63" className="pn-label" textAnchor="start">{fmt(w, 0)} m × {fmt(h, 0)} m</text>
    </svg>
  )
}
