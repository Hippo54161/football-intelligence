import { useEffect, useState } from 'react'
import { Legend, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip } from 'recharts'
import { api, fmt, type Any } from '../../api'
import { DownloadButton } from '../../download'
import { HeatLayer, Pitch } from '../../pitch'
import { Card, Empty } from '../../ui'

const COLORS = ['var(--cat-1)', 'var(--cat-2)', 'var(--cat-3)', 'var(--cat-4)']
const P90_LABEL: Record<string, string> = {
  goals_p90: 'Buts /90', assists_p90: 'Passes déc. /90', xg_p90: 'xG /90', xa_p90: 'xA /90', shots_p90: 'Tirs /90',
  key_passes_p90: 'Passes clés /90', progressive_passes_p90: 'Passes prog. /90', progressive_carries_p90: 'Conduites prog. /90',
  dribbles_completed_p90: 'Dribbles /90', tackles_won_p90: 'Tacles gagnés /90', interceptions_p90: 'Interceptions /90',
  recoveries_p90: 'Récupérations /90', pass_accuracy: 'Précision passes', duel_win_rate: 'Duels gagnés', aerial_win_rate: 'Duels aériens',
  gps_distance_per_min: 'Distance/min (GPS)', gps_hsr_per_match: 'HSR/match (GPS)', gps_top_speed: 'Vmax (GPS)', gps_sprints_per_match: 'Sprints/match (GPS)',
}

export default function CompareTab({ playerId, openPlayer }: { playerId: number; openPlayer: (id: number) => void }) {
  const [ids, setIds] = useState<number[]>([playerId])
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Any[]>([])
  const [res, setRes] = useState<Any | null>(null)
  const [ref, setRef] = useState<Any | null>(null)
  useEffect(() => { setIds((x) => (x.includes(playerId) ? x : [playerId, ...x].slice(0, 4))) }, [playerId])
  useEffect(() => { if (q.length >= 2) api.get(`/players?q=${encodeURIComponent(q)}`).then(setFound); else setFound([]) }, [q])
  useEffect(() => { if (ids.length >= 2) api.get(`/players-compare?ids=${ids.join(',')}`).then(setRes); else setRes(null) }, [ids])
  useEffect(() => { api.get(`/scouting/reference/${playerId}`).then(setRef) }, [playerId])
  const ps: Any[] = res?.players ?? []
  const comps: string[] = res?.common_competences ?? []
  const radar = comps.map((c) => Object.fromEntries([['c', c], ...ps.map((p) => [p.name, p.rating.competences[c]])]))
  return (
    <div className="grid">
      <Card span={3} title="Joueurs comparés (2 à 4)" sub="Choisissez de 2 à 4 joueurs à comparer sur la même saison.">
        <div className="toolbar">
          {ids.map((id, i) => <span key={id} className="pill" style={{ borderColor: COLORS[i] }}>{ps.find((p) => p.player_id === id)?.name ?? `#${id}`}
            {id !== playerId && <button onClick={() => setIds(ids.filter((x) => x !== id))}>×</button>}</span>)}
          {ids.length < 4 && <input placeholder="Ajouter un joueur…" value={q} onChange={(e) => setQ(e.target.value)} />}
          {found.slice(0, 6).map((p) => <button key={p.id} className="btn ghost sm" onClick={() => { setIds([...ids, p.id]); setQ('') }} title={p.name}>{p.short_name ?? p.name} ({p.position ?? '?'})</button>)}
          {ids.length >= 2 && <span className="exports">{['pdf', 'xlsx', 'csv'].map((f) => <DownloadButton key={f} className="btn ghost sm" path={`/exports/compare?ids=${ids.join(',')}&format=${f}`}>{f.toUpperCase()}</DownloadButton>)}</span>}
        </div>
        {res?.warnings.map((w: string) => <div key={w} className="warn small">⚠ {w}</div>)}
      </Card>
      {ids.length < 2 && <Card span={3}><Empty>Ajoutez au moins un joueur à comparer.</Empty></Card>}
      {ps.length >= 2 && <>
        <Card title="Radar des compétences communes" sub="Compétences notées pour tous les joueurs choisis ; chaque couleur est un joueur.">
          {radar.length >= 3 ? <ResponsiveContainer width="100%" height={300}><RadarChart data={radar} outerRadius="65%" margin={{ left: 30, right: 30 }}>
            <PolarGrid stroke="var(--grid)" /><PolarAngleAxis dataKey="c" tick={{ fill: 'var(--text-secondary)', fontSize: 10 }} /><PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
            {ps.map((p, i) => <Radar key={p.player_id} name={p.name} dataKey={p.name} stroke={COLORS[i]} fill={COLORS[i]} fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />)}
            <Legend wrapperStyle={{ fontSize: 12 }} /><Tooltip contentStyle={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }} />
          </RadarChart></ResponsiveContainer> : <Empty>Moins de 3 compétences communes (rôles différents) : comparez les notes par poste ci-contre.</Empty>}
        </Card>
        <Card title="Synthèse" sub="Points forts de chaque joueur dans la comparaison." span={2}>
          <table className="tbl"><thead><tr><th /> {ps.map((p, i) => <th key={p.player_id} style={{ color: COLORS[i] }} className="click" onClick={() => openPlayer(p.player_id)}>{p.name}<div className="muted small">{p.club} · {p.role_label}</div></th>)}</tr></thead>
            <tbody>
              {[['Note moyenne des matchs /10', (p: Any) => p.rating.match], ['Profil au poste (centile moyen)', (p: Any) => p.rating.overall], ['Couverture des compétences', (p: Any) => p.rating.coverage != null ? `${p.rating.coverage} %` : null],
                ['Minutes', (p: Any) => p.minutes], ['Âge', (p: Any) => p.age], ['Régularité /100', (p: Any) => p.regularity], ['Progression /100', (p: Any) => p.progression],
                ['Buts', (p: Any) => p.totals.goals], ['Passes décisives', (p: Any) => p.totals.assists]].map(([l, f]: Any) => (
                <tr key={l}><td>{l}</td>{ps.map((p) => <td key={p.player_id} className="num">{fmt(f(p))}</td>)}</tr>))}
              {Object.keys(ps[0].per90).map((k) => <tr key={k}><td>{P90_LABEL[k] ?? k}</td>{ps.map((p) => {
                const vals = ps.map((x) => x.per90[k]).filter((v) => v != null); const best = Math.max(...vals)
                return <td key={p.player_id} className={`num ${p.per90[k] === best && vals.length > 1 ? 'best' : ''}`}>{fmt(p.per90[k])}</td>
              })}</tr>)}
              {Object.keys(ps[0].physical).map((k) => <tr key={k}><td>{P90_LABEL[k] ?? k}</td>{ps.map((p) => <td key={p.player_id} className="num">{fmt(p.physical[k])}</td>)}</tr>)}
            </tbody></table>
        </Card>
        <Card title="Heatmaps (activité, saison)" sub="Où chaque joueur agit sur le terrain au cours de la saison." span={3}>
          <div className="heat-row">{ps.map((p, i) => <div key={p.player_id}><div className="small" style={{ color: COLORS[i] }}>{p.name}</div>
            {p.heatmap ? <Pitch title={`Heatmap ${p.name}`}><HeatLayer grid={p.heatmap} /></Pitch> : <Empty>Pas d'événements localisés</Empty>}</div>)}</div>
        </Card>
      </>}
      <Card title="Joueurs statistiquement similaires" sub="Joueurs dont le profil statistique est le plus proche." span={3}>
        {ref?.results?.length ? <table className="tbl"><thead><tr><th>Joueur</th><th>Club</th><th className="num">Âge</th><th className="num">Minutes</th><th className="num">Similarité</th><th /></tr></thead>
          <tbody>{ref.results.slice(0, 10).map((r: Any) => <tr key={r.player_id}><td>{r.name}</td><td>{r.club}</td><td className="num">{fmt(r.age)}</td><td className="num">{fmt(r.minutes)}</td><td className="num">{fmt(r.similarity, 1)} %</td>
            <td><button className="btn ghost sm" disabled={ids.includes(r.player_id) || ids.length >= 4} onClick={() => setIds([...ids, r.player_id])}>Comparer</button></td></tr>)}</tbody></table>
          : <Empty>{ref?.reason ?? '…'}</Empty>}
        <div className="muted small">{ref?.method}</div>
      </Card>
    </div>
  )
}
