/* Percentile "pizza": one slice per indicator, slice length = percentile against the comparison pool,
   colour = family (attack, passing, possession, defence). Hover a slice for the per-90 value and pool size. */
import { useState } from 'react'
import { fmt, type Any } from '../api'

const FAMILY: Record<string, { label: string; color: string }> = {
  offense: { label: 'Attaque', color: 'var(--cat-2)' }, passing: { label: 'Passe', color: 'var(--cat-1)' },
  possession: { label: 'Possession', color: 'var(--cat-3)' }, defense: { label: 'Défense', color: 'var(--cat-4)' },
  general: { label: 'Général', color: 'var(--text-muted)' },
}
const ORDER = ['offense', 'passing', 'possession', 'defense', 'general']

export function Pizza({ metrics, max = 18, size = 420 }: { metrics: Any[]; max?: number; size?: number }) {
  const [hover, setHover] = useState<Any | null>(null)
  const list = metrics.filter((m) => m.percentile != null && (m.pool_n ?? 0) >= 5)
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category) || b.percentile - a.percentile)
  // keep a balanced selection per family when there are too many indicators
  const byFam = ORDER.map((f) => list.filter((m) => m.category === f))
  const quota = Math.max(2, Math.floor(max / Math.max(1, byFam.filter((x) => x.length).length)))
  const shown = byFam.flatMap((x) => x.slice(0, quota)).slice(0, max)
  if (shown.length < 4) return <div className="empty">Pas assez d'indicateurs comparables (au moins 5 joueurs du même poste par indicateur).</div>
  const c = size / 2, r0 = size * 0.09, r1 = size * 0.36
  const n = shown.length, step = (2 * Math.PI) / n
  const arc = (a0: number, a1: number, ri: number, ro: number) => {
    const p = (a: number, r: number) => `${c + r * Math.sin(a)},${c - r * Math.cos(a)}`
    const large = a1 - a0 > Math.PI ? 1 : 0
    return `M ${p(a0, ri)} L ${p(a0, ro)} A ${ro} ${ro} 0 ${large} 1 ${p(a1, ro)} L ${p(a1, ri)} A ${ri} ${ri} 0 ${large} 0 ${p(a0, ri)} Z`
  }
  return (
    <div className="pizza">
      <svg viewBox={`${-size * 0.28} ${-size * 0.02} ${size * 1.56} ${size * 1.04}`} role="img" aria-label="Profil en percentiles">
        {[25, 50, 75, 100].map((q) => <circle key={q} cx={c} cy={c} r={r0 + ((r1 - r0) * q) / 100} className="pz-ring" />)}
        {shown.map((m, i) => {
          const a0 = i * step + 0.012, a1 = (i + 1) * step - 0.012
          const ro = r0 + ((r1 - r0) * m.percentile) / 100
          const mid = (a0 + a1) / 2
          const lr = r1 + size * (Math.abs(Math.sin(mid)) < 0.35 ? 0.075 + 0.03 * (i % 2) : 0.045)
          const lx = c + lr * Math.sin(mid), ly = c - lr * Math.cos(mid)
          const anchor = Math.abs(Math.sin(mid)) < 0.2 ? 'middle' : Math.sin(mid) > 0 ? 'start' : 'end'
          const vr = Math.max(r0 + 12, ro - 11)
          const fam = FAMILY[m.category] ?? FAMILY.general
          return (
            <g key={m.key} onMouseEnter={() => setHover(m)} onMouseLeave={() => setHover(null)} className="hit">
              <path d={arc(a0, a1, r0, r1)} className="pz-bg" />
              <path d={arc(a0, a1, r0, ro)} fill={fam.color} fillOpacity={hover && hover !== m ? 0.45 : 0.92} />
              <text x={c + vr * Math.sin(mid)} y={c - vr * Math.cos(mid)} className="pz-val">{Math.round(m.percentile)}</text>
              <text x={lx} y={ly} textAnchor={anchor} className="pz-label">{m.label.replace(' /90', '').slice(0, 26)}</text>
            </g>)
        })}
        <circle cx={c} cy={c} r={r0 - 2} className="pz-core" />
        <text x={c} y={c + 4} className="pz-center">{hover ? Math.round(hover.percentile) : 'pct'}</text>
      </svg>
      <div className="legend-row small">
        {ORDER.filter((f) => shown.some((m) => m.category === f)).map((f) => <span key={f}><i className="sw" style={{ background: FAMILY[f].color }} />{FAMILY[f].label}</span>)}
        <span className="muted">longueur = percentile parmi les joueurs du même poste</span>
      </div>
      <p className="small pz-detail">{hover
        ? <><b>{hover.label}</b> : {fmt(hover.value, 2)} · percentile {Math.round(hover.percentile)} sur {hover.pool_n} joueurs{hover.higher_is_better === false ? ' (plus bas = mieux)' : ''}</>
        : 'Survolez une part pour la valeur exacte.'}</p>
    </div>
  )
}
