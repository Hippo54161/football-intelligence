import { useEffect, useState } from 'react'
import { api, fmt, type Any } from '../api'
import { downloadApi } from '../engine'
import { Card, Empty, PercentileBar } from '../ui'

const PRESETS: Record<string, Record<string, number>> = {
  FW: { npxg_p90: 3, touches_in_box_p90: 2, xa_p90: 1, dribbles_completed_p90: 1 },
  MF: { progressive_passes_p90: 3, xa_p90: 2, pass_accuracy: 1, recoveries_p90: 1 },
  DF: { duel_win_rate: 2, aerial_win_rate: 2, interceptions_p90: 2, progressive_passes_p90: 1 },
  GK: { pass_accuracy: 1, progressive_passes_p90: 1 },
}

export default function ScoutingPage({ openPlayer }: { openPlayer: (id: number) => void }) {
  const [keys, setKeys] = useState<Any[]>([])
  const [group, setGroup] = useState('FW')
  const [weights, setWeights] = useState<Record<string, number>>(PRESETS.FW)
  const [crit, setCrit] = useState<Any>({ min_minutes: 270 })
  const [res, setRes] = useState<Any | null>(null)
  const [sel, setSel] = useState<number[]>([])
  const [openWhy, setOpenWhy] = useState<number | null>(null)
  const [cmp, setCmp] = useState<Any | null>(null)

  useEffect(() => { api.get('/metrics/player').then(setKeys) }, [])
  const run = async () => setRes(await api.post('/scouting', { position_group: group, weights, ...crit }))
  const label = (k: string) => keys.find((x) => x.key === k)?.label ?? k

  return (
    <div className="grid">
      <Card title="Critères de recrutement" sub="Définissez le poste, l'âge, le temps de jeu et les qualités recherchées.">
        <div className="form-col">
          <label>Poste<select value={group} onChange={(e) => { setGroup(e.target.value); setWeights(PRESETS[e.target.value]) }}>
            <option value="FW">Attaquant</option><option value="MF">Milieu</option><option value="DF">Défenseur</option><option value="GK">Gardien</option></select></label>
          <label>Âge min<input type="number" onChange={(e) => setCrit({ ...crit, age_min: e.target.value ? +e.target.value : null })} /></label>
          <label>Âge max<input type="number" onChange={(e) => setCrit({ ...crit, age_max: e.target.value ? +e.target.value : null })} /></label>
          <label>Minutes min<input type="number" value={crit.min_minutes} onChange={(e) => setCrit({ ...crit, min_minutes: +e.target.value })} /></label>
          <label>Championnat<input placeholder="tous" onChange={(e) => setCrit({ ...crit, league: e.target.value || null })} /></label>
          <label>Vitesse max ≥ (km/h)<input type="number" onChange={(e) => setCrit({ ...crit, min_top_speed_kmh: e.target.value ? +e.target.value : null })} /></label>
          <label>Budget (€)<input type="number" onChange={(e) => setCrit({ ...crit, budget_eur: e.target.value ? +e.target.value : null })} /></label>
        </div>
        <h4>Pondération des critères statistiques</h4>
        {Object.entries(weights).map(([k, w]) => (
          <div key={k} className="weight"><span>{label(k)}</span>
            <input type="range" min={0} max={5} value={w} onChange={(e) => setWeights({ ...weights, [k]: +e.target.value })} /><b>{w}</b>
            <button className="btn ghost sm" onClick={() => { const n = { ...weights }; delete n[k]; setWeights(n) }}>×</button></div>
        ))}
        <select value="" onChange={(e) => setWeights({ ...weights, [e.target.value]: 1 })}>
          <option value="">+ Ajouter un critère…</option>
          {keys.filter((k) => !(k.key in weights)).map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
        </select>
        <div className="actions"><button className="btn" onClick={run} disabled={!Object.keys(weights).length}>Rechercher</button></div>
      </Card>
      <Card title="Shortlist argumentée" sub="Joueurs qui répondent le mieux aux critères, classés, avec les raisons du classement." span={3}>
        {!res ? <Empty>Définissez les critères puis lancez la recherche.</Empty> : <>
          {res.notes.map((n: string) => <div key={n} className="warn small">ⓘ {n}</div>)}
          <div className="muted small">{res.method} Saison {res.season}, {res.pool_size} joueurs éligibles.</div>
          <table className="tbl">
            <thead><tr><th /><th>Joueur</th><th>Club</th><th className="num">Âge</th><th className="num">Min</th><th>Score</th><th>Pourquoi</th><th>Fiabilité</th><th className="num">Vmax</th></tr></thead>
            <tbody>{res.results.flatMap((p: Any) => [(
              <tr key={p.player_id}>
                <td><input type="checkbox" checked={sel.includes(p.player_id)} onChange={() => setSel(sel.includes(p.player_id) ? sel.filter((x) => x !== p.player_id) : [...sel, p.player_id].slice(-4))} /></td>
                <td className="click" onClick={() => openPlayer(p.player_id)}><b>{p.name}</b><div className="muted small">{p.position}</div></td>
                <td>{p.club}</td><td className="num">{fmt(p.age)}</td><td className="num">{p.minutes}</td>
                <td><PercentileBar p={p.score} /><div className="muted small">couverture {p.criteria_coverage} %</div></td>
                <td className="small">{p.argument}{p.weak_point && <div className="muted">À surveiller : {p.weak_point}</div>}
                  <button className="link small" onClick={() => setOpenWhy(openWhy === p.player_id ? null : p.player_id)}>{openWhy === p.player_id ? 'Masquer le détail' : 'Détail critère par critère'}</button></td>
                <td><span className={`badge rel-${p.reliability}`} title={p.reliability_note}>{p.reliability}</span><div className="muted small">{p.reliability_note}</div></td>
                <td className="num small">{p.top_speed_kmh ? `${fmt(p.top_speed_kmh, 1)}` : <span className="muted" title={p.physical_note}>n/d</span>}</td>
              </tr>), openWhy === p.player_id && (
              <tr key={`${p.player_id}-why`} className="why-row"><td /><td colSpan={8}>
                <table className="tbl why">
                  <thead><tr><th>Critère</th><th className="num">Valeur</th><th>Centile (même poste)</th><th className="num">Poids</th><th className="num">Apport au score</th></tr></thead>
                  <tbody>{[...p.breakdown].sort((a: Any, b: Any) => b.contribution - a.contribution).map((b: Any) => (
                    <tr key={b.key}><td>{b.label}</td><td className="num">{fmt(b.value, 2)}</td><td><PercentileBar p={b.percentile} /></td>
                      <td className="num">{b.weight}</td><td className="num"><b>{fmt(b.contribution, 1)}</b></td></tr>))}</tbody>
                </table>
                <p className="small muted">Score {fmt(p.score, 1)} = somme des apports (centile × poids ÷ total des poids des critères mesurés). Critères non mesurés pour ce joueur : ignorés, d'où la couverture.</p>
              </td></tr>)].filter(Boolean))}</tbody>
          </table>
          <div className="actions"><button className="btn ghost" disabled={sel.length < 2} onClick={async () => setCmp(await api.get(`/compare/players?ids=${sel.join(',')}&min_minutes=${crit.min_minutes}`))}>Comparer la sélection ({sel.length})</button></div>
        </>}
      </Card>
      {cmp && <Card title="Comparaison individuelle (percentiles par 90 min)" sub="Où se situe chaque joueur par rapport à ceux du même poste (100 = le meilleur), ramené à 90 minutes." span={3}>
        {cmp.note && <div className="warn small">{cmp.note}</div>}
        <table className="tbl">
          <thead><tr><th>Indicateur</th>{cmp.players.map((p: Any) => <th key={p.player_id}>{p.name}<div className="muted small">{p.club} · {fmt(p.minutes)} min</div></th>)}</tr></thead>
          <tbody>{(cmp.players[0]?.metrics ?? []).map((m: Any) => (
            <tr key={m.key}><td>{m.label}</td>{cmp.players.map((p: Any) => {
              const x = p.metrics.find((y: Any) => y.key === m.key)
              return <td key={p.player_id}>{x ? <><span className="small">{fmt(x.value)}</span> <PercentileBar p={x.percentile} /></> : '—'}</td>
            })}</tr>
          ))}</tbody>
        </table>
      </Card>}
      <TacticalFit openPlayer={openPlayer} />
    </div>
  )
}

function TacticalFit({ openPlayer }: { openPlayer: (id: number) => void }) {
  const [roles, setRoles] = useState<Any>({})
  const [clubs, setClubs] = useState<Any[]>([])
  const [req, setReq] = useState<Any>({ role: 'ST', priorities: {}, min_minutes: 270 })
  const [res, setRes] = useState<Any | null>(null)
  const [refQ, setRefQ] = useState('')
  const [refList, setRefList] = useState<Any[]>([])
  const [ref, setRef] = useState<Any | null>(null)
  useEffect(() => { api.get('/ratings/roles').then(setRoles); api.get('/clubs').then(setClubs) }, [])
  useEffect(() => { if (refQ.length >= 2) api.get(`/players?q=${encodeURIComponent(refQ)}`).then(setRefList); else setRefList([]) }, [refQ])
  const comps: string[] = roles[req.role]?.competences ?? []
  const run = async () => setRes(await api.post('/scouting/fit', req))
  return (
    <>
      <Card title="Adéquation à un besoin tactique du club" sub="Choisissez un club et un rôle : l'application cherche les profils qui comblent ce besoin.">
        <div className="form-col">
          <label>Club<select value={req.club_id ?? ''} onChange={(e) => setReq({ ...req, club_id: +e.target.value })}><option value="">—</option>{clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Rôle recherché<select value={req.role} onChange={(e) => setReq({ ...req, role: e.target.value, priorities: {} })}>{Object.entries(roles).map(([k, v]: Any) => <option key={k} value={k}>{v.label}</option>)}</select></label>
          <label>Âge max<input type="number" onChange={(e) => setReq({ ...req, age_max: e.target.value ? +e.target.value : null })} /></label>
          <label>Minutes min<input type="number" value={req.min_minutes} onChange={(e) => setReq({ ...req, min_minutes: +e.target.value })} /></label>
        </div>
        <h4>Priorités (0 = ignorée)</h4>
        {comps.map((c) => <div key={c} className="weight"><span>{c}</span><input type="range" min={0} max={5} value={req.priorities[c] ?? 1} onChange={(e) => setReq({ ...req, priorities: { ...req.priorities, [c]: +e.target.value } })} /><b>{req.priorities[c] ?? 1}</b><span /></div>)}
        <div className="actions"><button className="btn" disabled={!req.club_id} onClick={run}>Évaluer l'adéquation</button>
          {res && ['pdf', 'xlsx'].map((f) => <button key={f} className="btn ghost sm" onClick={async () => {
            await downloadApi(`/exports/scouting?format=${f}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) })
          }}>{f.toUpperCase()}</button>)}</div>
      </Card>
      <Card title={res ? `Candidats — ${res.role_label} pour ${res.club}` : 'Candidats'} sub="Profils classés selon leur adéquation au rôle et au style du club." span={2}>
        {!res ? <Empty>Choisissez un club, un rôle et des priorités.</Empty> : <>
          <div className="small">Niveau actuel du club au poste ({res.current_players} joueur(s)) : {Object.entries(res.current_level).map(([k, v]) => `${k} ${fmt(v as number, 0)}`).join(' · ')}</div>
          <table className="tbl"><thead><tr><th>Joueur</th><th>Club</th><th className="num">Âge</th><th>Adéquation</th>{Object.keys(res.priorities).map((c) => <th key={c} className="num">{c}</th>)}</tr></thead>
            <tbody>{res.results.map((x: Any) => <tr key={x.player_id}><td className="click" onClick={() => openPlayer(x.player_id)}><b>{x.name}</b></td><td>{x.club}</td><td className="num">{fmt(x.age)}</td>
              <td><PercentileBar p={x.fit} /><div className="muted small">couverture {x.coverage} %</div></td>
              {Object.keys(res.priorities).map((c) => <td key={c} className="num">{fmt(x.competences[c], 0)}{x.gain_vs_current[c] != null && <div className={`small ${x.gain_vs_current[c] > 0 ? 'good-t' : 'bad-t'}`}>{x.gain_vs_current[c] > 0 ? '+' : ''}{x.gain_vs_current[c]}</div>}</td>)}</tr>)}</tbody></table>
          <div className="muted small">{res.method}</div>{res.limits.map((l: string) => <div key={l} className="warn small">ⓘ {l}</div>)}</>}
      </Card>
      <Card title="Profils proches d'un joueur de référence" sub="Joueurs dont les statistiques ressemblent le plus à celles du joueur choisi." span={3}>
        <div className="toolbar"><input placeholder="Joueur de référence…" value={refQ} onChange={(e) => setRefQ(e.target.value)} />
          {refList.slice(0, 6).map((p) => <button key={p.id} className="btn ghost sm" onClick={async () => { setRefQ(''); setRef(await api.get(`/scouting/reference/${p.id}`)) }} title={p.name}>{p.short_name ?? p.name}</button>)}</div>
        {ref && (ref.results?.length ? <><div className="small">Référence : <b>{ref.reference}</b> · indicateurs : {ref.features.length}</div>
          <table className="tbl"><thead><tr><th>Joueur</th><th>Club</th><th className="num">Âge</th><th className="num">Minutes</th><th className="num">Similarité</th></tr></thead>
            <tbody>{ref.results.map((r: Any) => <tr key={r.player_id} className="click" onClick={() => openPlayer(r.player_id)}><td>{r.name}</td><td>{r.club}</td><td className="num">{fmt(r.age)}</td><td className="num">{fmt(r.minutes)}</td><td className="num">{fmt(r.similarity, 1)} %</td></tr>)}</tbody></table>
          <div className="muted small">{ref.method}</div></> : <Empty>{ref.reason}</Empty>)}
      </Card>
    </>
  )
}
