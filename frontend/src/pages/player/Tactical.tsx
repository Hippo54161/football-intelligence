import { useEffect, useState } from 'react'
import { api, fmt, type Any } from '../../api'
import { AvgPositionView, DefensiveMapView, DribbleCarryView, HeatLayer, InfluenceView, PassMapView, Pitch, PlayerNetworkView, ShotMapView } from '../../pitch'
import { Card, Empty } from '../../ui'

export type MapFilters = { season?: string; match_id?: string; period?: string; minute_from?: string; minute_to?: string; phase?: string }

export function FilterBar({ playerId, f, setF }: { playerId: number; f: MapFilters; setF: (f: MapFilters) => void }) {
  const [matches, setMatches] = useState<Any[]>([])
  useEffect(() => { api.get(`/players/${playerId}/matches`).then(setMatches) }, [playerId])
  const seasons = [...new Set(matches.map((m) => m.season).filter(Boolean))]
  const set = (k: keyof MapFilters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  return (
    <div className="filterbar">
      <select value={f.season ?? ''} onChange={set('season')}><option value="">Toutes saisons</option>{seasons.map((s) => <option key={s}>{s}</option>)}</select>
      <select value={f.match_id ?? ''} onChange={set('match_id')}><option value="">Tous les matchs</option>
        {matches.filter((m) => m.match_id).map((m) => <option key={m.match_id} value={m.match_id}>{m.date} · {m.venue === 'home' ? 'vs' : '@'} {m.opponent} ({m.minutes}')</option>)}</select>
      <select value={f.period ?? ''} onChange={set('period')}><option value="">Match entier</option><option value="1">1re mi-temps</option><option value="2">2e mi-temps</option></select>
      <label className="small muted">min <input type="number" min={0} max={130} value={f.minute_from ?? ''} onChange={set('minute_from')} style={{ width: 60 }} /></label>
      <label className="small muted">à <input type="number" min={0} max={130} value={f.minute_to ?? ''} onChange={set('minute_to')} style={{ width: 60 }} /></label>
      <select value={f.phase ?? ''} onChange={set('phase')}><option value="">Toutes phases</option><option value="offensive">Phase offensive</option><option value="defensive">Phase défensive</option></select>
      {Object.values(f).some(Boolean) && <button className="btn ghost sm" onClick={() => setF({})}>Réinitialiser</button>}
    </div>
  )
}

export function useMaps(playerId: number, f: MapFilters) {
  const [m, setM] = useState<Any | null>(null)
  const [err, setErr] = useState('')
  const key = JSON.stringify(f)
  useEffect(() => {
    const q = new URLSearchParams(Object.entries(JSON.parse(key)).filter(([, v]) => v) as [string, string][]).toString()
    setM(null); setErr('')
    api.get(`/players/${playerId}/maps${q ? `?${q}` : ''}`).then(setM).catch((e) => setErr(String(e)))
  }, [playerId, key])
  return { m, err }
}

const VIEWS = [
  ['heat', 'Heatmap'], ['passes', 'Passes'], ['network', 'Réseau de passes'], ['shots', 'Tirs'], ['defence', 'Défense'],
  ['dribbles', 'Dribbles & conduites'], ['positions', 'Positions moyennes'], ['influence', 'Influence (xT)'],
] as const

export default function Tactical({ playerId, f, setF }: { playerId: number; f: MapFilters; setF: (f: MapFilters) => void }) {
  const { m, err } = useMaps(playerId, f)
  const [view, setView] = useState<string>('heat')
  const [layer, setLayer] = useState('activity')
  return (
    <div>
      <FilterBar playerId={playerId} f={f} setF={setF} />
      {err && <div className="error">{err}</div>}
      {!m && !err && <div className="loading">Calcul des cartes…</div>}
      {m && !m.available && <Empty>{m.reason}</Empty>}
      {m?.available && (
        <div className="grid">
          <Card span={2} title={VIEWS.find((v) => v[0] === view)?.[1]} right={<span className="muted small">{m.events} actions · {m.matches} match(s) · {m.minutes} min</span>}>
            <div className="tabs-inline">{VIEWS.map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div>
            {view === 'heat' && <div className="map-block">
              <div className="chips">{Object.entries(m.heatmaps.layers).map(([k, v]: Any) => <button key={k} className={`chip ${layer === k ? 'on' : ''}`} onClick={() => setLayer(k)}>{v.label} ({v.n})</button>)}</div>
              <Pitch title={`Heatmap ${m.heatmaps.layers[layer].label}`} onExport><HeatLayer grid={m.heatmaps.layers[layer].grid} title={(v) => `${v} action(s)`} /></Pitch>
              <div className="muted small">{m.heatmaps.method} {m.heatmaps.limits[0]}</div></div>}
            {view === 'passes' && <PassMapView data={m.passes} />}
            {view === 'network' && (m.pass_network.nodes.length ? <PlayerNetworkView net={m.pass_network} /> : <Empty>Pas de passes avec receveur.</Empty>)}
            {view === 'shots' && (m.shots.shots.length ? <ShotMapView data={m.shots} /> : <Empty>Aucun tir sur la sélection.</Empty>)}
            {view === 'defence' && (m.defensive.actions.length ? <DefensiveMapView data={m.defensive} /> : <Empty>Aucune action défensive.</Empty>)}
            {view === 'dribbles' && <DribbleCarryView data={m.dribbles_carries} />}
            {view === 'positions' && <AvgPositionView data={m.average_positions} />}
            {view === 'influence' && (m.influence.available ? <InfluenceView data={m.influence} /> : <Empty>{m.influence.reason}</Empty>)}
            {m.notes.map((n: string) => <div key={n} className="warn small">ⓘ {n}</div>)}
          </Card>
          <Card title="Synthèse de la sélection" sub="Résumé chiffré des actions affichées sur la carte."><Summary view={view} m={m} /></Card>
        </div>
      )}
    </div>
  )
}

function Row({ l, v, d }: { l: string; v: unknown; d?: string }) {
  return <tr><td title={d}>{l}{d && <span className="info"> ⓘ</span>}</td><td className="num">{fmt(v as number)}</td></tr>
}

const PASS_ROWS: [string, string][] = [['all', 'Toutes'], ['forward', 'Vers l\'avant'], ['lateral', 'Latérales'], ['backward', 'Vers l\'arrière'],
  ['progressive', 'Progressives'], ['long', 'Longues'], ['into_final_third', 'Vers le dernier tiers'], ['into_box', 'Dans la surface']]

function Summary({ view, m }: { view: string; m: Any }) {
  const p = m.passes.summary, s = m.shots.summary, d = m.dribbles_carries.summary
  if (view === 'passes' || view === 'network') return (
    <><table className="tbl"><tbody>
      {PASS_ROWS.map(([k, l]) => <tr key={k}><td title={m.passes.definitions[['forward', 'lateral', 'backward'].includes(k) ? 'direction' : k]}>{l}</td>
        <td className="num">{p[k].completed}/{p[k].attempted}</td><td className="num muted">{fmt(p[k].accuracy, 0)} %</td></tr>)}
      <tr><td>Passes clés / décisives</td><td className="num">{p.key_passes} / {p.assists}</td><td /></tr>
      <tr><td>Longueur moyenne</td><td className="num">{fmt(p.avg_length_m, 1)} m</td><td /></tr>
    </tbody></table>
      <h4>Partenaires privilégiés</h4>{m.passes.top_partners.map((t: Any) => <div key={t.name} className="small">{t.name} — {t.passes} passes</div>)}
      <div className="muted small">Passes en profondeur : {m.passes.through_balls}</div></>
  )
  if (view === 'shots') return (
    <><table className="tbl"><tbody>
      <Row l="Tirs" v={s.shots} /><Row l="Buts" v={s.goals} /><Row l="Cadrés" v={s.on_target} /><Row l="Contrés" v={s.blocked} />
      <Row l="xG (fournisseur)" v={s.xg} /><Row l="xG par tir" v={s.xg_per_shot} /><Row l="Buts − xG" v={s.goals_minus_xg} d="Efficacité de finition ; très bruitée sous ~50 tirs" />
      <Row l="Distance moyenne (m)" v={s.avg_distance_m} /><Row l="Tirs dans la surface (%)" v={s.in_box_share} />
    </tbody></table>
      <div className="small">Partie du corps : {Object.entries(s.by_body_part).map(([k, v]) => `${k} ${v}`).join(' · ')}</div>
      <div className="small">Situation : {Object.entries(s.by_situation).map(([k, v]) => `${k} ${v}`).join(' · ')}</div>
      <div className="muted small">{m.shots.xg_note}</div></>
  )
  if (view === 'dribbles') return <table className="tbl"><tbody><Row l="Dribbles" v={d.dribbles} /><Row l="Réussite (%)" v={d.dribble_success} /><Row l="Conduites" v={d.carries} /><Row l="Conduites progressives" v={d.progressive_carries} /><Row l="Mètres gagnés" v={d.metres_gained} d={m.dribbles_carries.definitions.metres_gained} /><Row l="Pertes" v={d.losses} /></tbody></table>
  if (view === 'defence') return (
    <><table className="tbl"><tbody>{Object.entries(m.defensive.by_type).map(([k, v]: Any) => <tr key={k}><td>{k}</td><td className="num">{v.n}</td><td className="num muted">{v.success_rate !== null ? `${fmt(v.success_rate, 0)} %` : '—'}</td></tr>)}</tbody></table>
      <div className="small">Récupérations hautes : <b>{m.defensive.high_recoveries}</b> <span className="info" title={m.defensive.definitions.high_recoveries}>ⓘ</span></div></>
  )
  if (view === 'positions') return <><div className="small">Avec ballon : x {fmt(m.average_positions.with_ball?.x)} · y {fmt(m.average_positions.with_ball?.y)}</div>
    <div className="small">Actions défensives : x {fmt(m.average_positions.without_ball?.x)} · y {fmt(m.average_positions.without_ball?.y)}</div>
    {m.average_positions.limits.map((l: string) => <div key={l} className="muted small">• {l}</div>)}</>
  return <Advanced rows={m.advanced} />
}

export const CLASS_LABEL: Record<string, string> = {
  measured: 'Mesuré', provider: 'Fournisseur', calculated: 'Calculé', estimated: 'Estimé', missing: 'Indisponible', ai_generated: 'IA', fictive: 'Fictif', api: 'API',
}

export function Advanced({ rows }: { rows: Any[] }) {
  return (
    <table className="tbl">
      <thead><tr><th>Indicateur</th><th className="num">Total</th><th className="num">/90</th><th>Nature</th></tr></thead>
      <tbody>{rows.map((a) => (
        <tr key={a.key}><td title={`${a.definition}\nMéthode : ${a.method}${a.limits ? `\nLimites : ${a.limits}` : ''}`}>{a.label} <span className="info">ⓘ</span></td>
          <td className="num">{fmt(a.value)}</td><td className="num">{fmt(a.per90)}</td>
          <td><span className={`dc dc-${a.data_class}`}>{CLASS_LABEL[a.data_class] ?? a.data_class}</span></td></tr>))}</tbody>
    </table>
  )
}
