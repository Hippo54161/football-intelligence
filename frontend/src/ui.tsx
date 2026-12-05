import type { ReactNode } from 'react'
import { fmt, type Any } from './api'
import { DownloadButton } from './download'

/** A /10 rating always with one decimal ('8,0', not '8'). */
export const fmtRating = (r: number | null | undefined) => (r == null ? '—' : r.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }))

/** Colour of a /10 match rating (same scale everywhere). */
export const rateColor = (r: number | null | undefined) => (r == null ? '#666' : r >= 8 ? '#1f9d55' : r >= 7 ? '#7cb518' : r >= 6.5 ? '#d4a106' : r >= 6 ? '#d97706' : '#dc2626')

/** Player photo (free licence, credit on hover) or initials. */
export function Avatar({ name, url, credit, size = 32 }: { name: string; url?: string | null; credit?: string | null; size?: number }) {
  const ini = name.split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase()
  return url
    ? <img className="pl-avatar" src={url} alt={name} title={credit ? `Photo : ${credit}` : undefined} width={size} height={size} loading="lazy" style={{ width: size, height: size }} />
    : <span className="pl-avatar ini" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden>{ini}</span>
}

/** Card with a title, an optional one-line "what this shows" subtitle and an optional "how to read" note. */
export function Card({ title, sub, help, children, right, span }: {
  title?: string; sub?: ReactNode; help?: ReactNode; children: ReactNode; right?: ReactNode; span?: number
}) {
  return (
    <section className="card" style={{ gridColumn: `span ${(span ?? 1) * 4}` }}>
      {(title || right) && (
        <header className="card-h">
          <div className="card-t">
            <h3>{title}</h3>
            {sub && <p className="card-sub">{sub}</p>}
          </div>
          <div className="card-r">
            {right}
            {help && <details className="card-help"><summary aria-label="Comment lire ce graphique">?</summary><div className="card-help-body">{help}</div></details>}
          </div>
        </header>)}
      {children}
    </section>
  )
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-l">{label}</div>
      <div className="stat-v">{value}</div>
      {sub && <div className="stat-s">{sub}</div>}
    </div>
  )
}

const KIND_CLASS: Record<string, string> = {
  observed: 'k-obs', calculated: 'k-calc', interpretation: 'k-int', hypothesis: 'k-hyp', prediction: 'k-pred',
}

export function Claims({ items }: { items?: Any[] }) {
  if (!items?.length) return null
  return (
    <ul className="claims">
      {items.map((c, i) => (
        <li key={i}><span className={`kind ${KIND_CLASS[c.kind]}`}>{c.kind_label}</span>{c.text}</li>
      ))}
    </ul>
  )
}

export function Confidence({ c }: { c?: Any }) {
  if (!c) return null
  const cls = c.score >= 75 ? 'good' : c.score >= 50 ? 'warn' : 'low'
  return (
    <div className="conf">
      <div className={`conf-score ${cls}`}>
        <span className="conf-n">{fmt(c.score, 0)}</span><span className="conf-d">/100</span>
      </div>
      <div className="conf-body">
        <div className="conf-level">Indice de confiance {c.level}</div>
        <div className="conf-comp">
          {Object.entries(c.components as Record<string, number>).map(([k, v]) => (
            <span key={k}>{LABELS[k] ?? k} <b>{fmt(v, 0)}</b></span>
          ))}
          <span>Fiabilité source <b>×{c.source_factor}</b></span>
        </div>
        {c.caps?.map((x: string) => <div key={x} className="conf-cap">⚠ {x}</div>)}
      </div>
    </div>
  )
}
const LABELS: Record<string, string> = {
  completeness: 'Complétude', sample: 'Échantillon', consistency: 'Cohérence', comparability: 'Comparabilité', method: 'Méthode',
}

export function PercentileBar({ p }: { p: number | null | undefined }) {
  if (p === null || p === undefined) return <span className="muted">n/d</span>
  return (
    <span className="pbar" title={`Percentile ${fmt(p, 0)}`}>
      <span className="pbar-track"><span className="pbar-fill" style={{ width: `${p}%` }} /></span>
      <span className="pbar-n">{fmt(p, 0)}</span>
    </span>
  )
}

export function MetricTable({ rows, showMean }: { rows?: Any[]; showMean?: boolean }) {
  if (!rows?.length) return <Empty>Aucune donnée pour cette section.</Empty>
  return (
    <table className="tbl">
      <thead><tr><th>Indicateur</th><th className="num">Valeur</th>{showMean && <th className="num">Moy. ligue</th>}<th>Percentile</th></tr></thead>
      <tbody>
        {rows.map((m) => (
          <tr key={m.key}>
            <td>{m.label}{m.higher_is_better === false && <span className="muted"> (↓ mieux)</span>}</td>
            <td className="num">{fmt(m.value)}</td>
            {showMean && <td className="num muted">{fmt(m.league_mean)}</td>}
            <td><PercentileBar p={m.percentile} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}

export function Limits({ items }: { items?: string[] }) {
  if (!items?.length) return null
  return <ul className="limits">{items.map((l) => <li key={l}>{l}</li>)}</ul>
}

export function Exports({ kind, id, season }: { kind: string; id: number; season?: string | null }) {
  const q = season ? `&season=${encodeURIComponent(season)}` : ''
  return (
    <div className="exports">
      {['pdf', 'xlsx', 'csv', 'json'].map((f) => (
        <DownloadButton key={f} className="btn ghost" path={`/reports/${kind}/${id}?format=${f}${q}`}>{f === 'pdf' ? 'Rapport PDF' : f.toUpperCase()}</DownloadButton>
      ))}
    </div>
  )
}
