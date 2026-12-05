/* Match Center: one match, both teams — scoreboard, team comparison, xG flow, shot map, lineups with
   per-player maps (heatmap, completed/missed passes, shots, defensive actions), pass networks, defence. */
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, fmt, type Any } from '../api'
import { DefensiveMapView, mx, my, PassMapView, ShotMapView } from '../pitch'
import { DensityLayer, RealPitch as Pitch } from '../viz/RealPitch'
import { zones } from '../viz/density'
import EventExplorer from './match/EventExplorer'
import { GoalMouth, PlayerDetail, Segments, ShotDetail } from './match/Advanced'
import { Avatar, Card, Empty, Limits, fmtRating, rateColor } from '../ui'
import { ensurePhotos } from '../photos'
import { ScreenPdfButton } from '../download'

type Side = 'home' | 'away'
type Tab = 'overview' | 'lineups' | 'explorer' | 'shots' | 'players' | 'networks' | 'defence'
const TEAM_COLOR: Record<Side, string> = { home: 'var(--cat-1)', away: 'var(--cat-2)' }
const OUTCOME: Record<string, string> = { goal: 'But', saved: 'Arrêté', off_target: 'Non cadré', blocked: 'Contré' }
const DEF_LABEL: Record<string, string> = { tackle: 'Tacle', interception: 'Interception', recovery: 'Récupération', clearance: 'Dégagement',
  pressure: 'Pressing', block: 'Contre', aerial: 'Duel aérien', duel: 'Duel', error: 'Erreur' }
const DEF_COLOR: Record<string, string> = { tackle: 'var(--cat-1)', interception: 'var(--cat-3)', recovery: 'var(--series-1)', clearance: 'var(--cat-4)',
  pressure: 'var(--cat-2)', block: '#b4acf2' }

export default function MatchCenter() {
  const [list, setList] = useState<Any[] | null>(null)
  const [mid, setMid] = useState<number | null>(null)
  const [comp, setComp] = useState('')
  const [stage, setStage] = useState('')
  const [team, setTeam] = useState('')
  useEffect(() => {
    api.get('/match-center/matches').then((l: Any[]) => {
      setList(l)
      // a match asked for by another page (Clubs → « Ouvrir »)
      const want = Number(localStorage.getItem('fi:open-match'))
      localStorage.removeItem('fi:open-match')
      if (l.length) setMid(l.some((m) => m.id === want) ? want : l[0].id)
    }).catch(() => setList([]))
  }, [])
  const comps = [...new Set((list ?? []).map((m) => m.competition).filter(Boolean))].sort()
  const byComp = (list ?? []).filter((m) => !comp || m.competition === comp)
  const STAGE_ORDER = ['Phase de groupes', 'Saison régulière', 'Seizièmes de finale', 'Huitièmes de finale', 'Quarts de finale', 'Demi-finales', 'Match pour la 3e place', 'Finale']
  const stages = [...new Set(byComp.map((m) => m.stage).filter(Boolean))].sort((a, b) => STAGE_ORDER.indexOf(a) - STAGE_ORDER.indexOf(b))
  const teams = [...new Set(byComp.flatMap((m) => [m.home, m.away]).filter(Boolean))].sort()
  const shown = byComp.filter((m) => (!stage || m.stage === stage) && (!team || m.home === team || m.away === team))
  // keep a valid selection when filters change
  useEffect(() => { if (shown.length && !shown.some((m) => m.id === mid)) setMid(shown[0].id) }, [comp, stage, team]) // eslint-disable-line react-hooks/exhaustive-deps
  const groups = [...new Set(shown.map((m) => m.stage ?? 'Autres matchs'))]
  return (
    <div className="grid">
      {!list ? <Card span={3}><div className="loading">…</div></Card> : !list.length
        ? <Card title="Match Center" span={3}><Empty>Aucun match avec événements localisés. Importez des matchs StatsBomb (Données → Matchs StatsBomb), des fichiers d'événements (Données → Importer des fichiers) ou publiez un codage vidéo.</Empty></Card>
        : (
          <div className="mc-picker">
            <span className="eyebrow">Match Center</span>
            <select aria-label="Choisir un match" value={mid ?? ''} onChange={(e) => setMid(+e.target.value)}>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {shown.filter((m) => (m.stage ?? 'Autres matchs') === g).map((m) => <option key={m.id} value={m.id}>{String(m.date).slice(0, 10)} · {m.home} {m.score ?? 'vs'} {m.away}{comps.length > 1 ? ` · ${m.competition ?? ''}` : ''}</option>)}
                </optgroup>))}
            </select>
            <div className="mc-filters">
              {comps.length > 1 && <select aria-label="Compétition" value={comp} onChange={(e) => { setComp(e.target.value); setStage(''); setTeam('') }}>
                <option value="">Toutes les compétitions</option>{comps.map((c) => <option key={c}>{c}</option>)}</select>}
              {stages.length > 0 && <select aria-label="Phase" value={stage} onChange={(e) => setStage(e.target.value)}>
                <option value="">Toutes les phases</option>{stages.map((s) => <option key={s}>{s}</option>)}</select>}
              <select aria-label="Équipe" value={team} onChange={(e) => setTeam(e.target.value)}>
                <option value="">Toutes les équipes</option>{teams.map((t) => <option key={t}>{t}</option>)}</select>
              <span className="small muted">{shown.length} match{shown.length > 1 ? 's' : ''}{shown.length !== list.length ? ` sur ${list.length}` : ''}</span>
            </div>
          </div>)}
      {mid && <MatchView key={mid} mid={mid} />}
    </div>
  )
}

function MatchView({ mid }: { mid: number }) {
  const [d, setD] = useState<Any | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const [focus, setFocus] = useState<{ id: number; side: Side } | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { api.get(`/matches/${mid}/center`).then(setD).catch((e) => setErr(String(e))) }, [mid])
  useEffect(() => {   // free photos (Wikimedia Commons) for both squads, looked up once per player
    if (!d?.lineups) return
    const all = [...d.lineups.home, ...d.lineups.away].map((p: Any) => ({ ...p, id: p.player_id, short_name: p.name, name: p.full_name ?? p.name }))
    ensurePhotos(all, (pid, photo) => setD((cur: Any) => cur && ({ ...cur, lineups: Object.fromEntries((['home', 'away'] as Side[]).map((s) =>
      [s, cur.lineups[s].map((x: Any) => (x.player_id === pid ? { ...x, ...photo, photo_checked: '3:now' } : x))])) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.match?.id])
  if (err) return <Card span={3}><div className="error">{err}</div></Card>
  if (!d) return <Card span={3}><div className="loading">Chargement du match…</div></Card>
  const m = d.match
  const xg = (side: Side) => d.team_stats.find((s: Any) => s.key === 'xg')?.[side]
  const TABS: [Tab, string][] = [['overview', 'Vue d\'ensemble'], ['lineups', 'Compositions & notes'], ['explorer', 'Explorateur d\'actions'], ['shots', 'Tirs & xG'], ['players', 'Joueurs'], ['networks', 'Réseaux de passes'], ['defence', 'Défense & pressing']]
  return (
    <>
      <section className="card scoreboard" style={{ gridColumn: 'span 12' }}>
        <div className="sb-meta">{m.competition ?? ''}{m.stage ? ` · ${m.stage}` : ''} · {String(m.date).slice(0, 10)}{m.season ? ` · ${m.season}` : ''}</div>
        <div className="sb-row">
          <div className="sb-team"><i className="sb-dot" style={{ background: TEAM_COLOR.home }} />{m.home.name}<span className="sb-xg">Buts attendus (xG) <b>{xg('home') != null ? fmt(xg('home'), 2) : '—'}</b></span></div>
          <div className="sb-score">{m.score.home ?? '–'}<span>:</span>{m.score.away ?? '–'}</div>
          <div className="sb-team right">{m.away.name}<i className="sb-dot" style={{ background: TEAM_COLOR.away }} /><span className="sb-xg">Buts attendus (xG) <b>{xg('away') != null ? fmt(xg('away'), 2) : '—'}</b></span></div>
        </div>
        <Scorers d={d} />
        {d.available && <KpiStrip d={d} />}
        <div className="sb-controls">
        <div className="subtabs" style={{ marginBottom: 0 }}>
          {TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        <ScreenPdfButton className="btn ghost sm" label={focus ? 'PDF du joueur' : 'PDF de cet onglet'}
          title={`${focus ? `${d.lineups[focus.side].find((x: Any) => x.player_id === focus.id)?.name ?? 'Joueur'} — ` : ''}${m.home.name} ${m.score.home ?? ''}-${m.score.away ?? ''} ${m.away.name} — ${String(m.date).slice(0, 10)}`} />
        <div className="sb-focus">
          <select value={focus ? `${focus.side}:${focus.id}` : ''} onChange={(e) => {
            const [side, id] = e.target.value.split(':')
            if (!id) { setFocus(null); return }
            setFocus({ id: +id, side: side as Side }); setTab('players')
          }}>
            <option value="">Focus joueur : un seul joueur…</option>
            {(['home', 'away'] as Side[]).map((side) => (
              <optgroup key={side} label={m[side].name}>
                {d.lineups[side].map((p: Any) => <option key={p.player_id} value={`${side}:${p.player_id}`}>{p.shirt != null ? `${p.shirt} · ` : ''}{p.name}{p.rating != null ? ` (${fmtRating(p.rating)})` : ''}</option>)}
              </optgroup>))}
          </select>
        </div>
        </div>
      </section>
      {!d.available && <Card span={3}><Empty>Aucun événement localisé pour ce match.</Empty></Card>}
      {d.available && tab === 'overview' && <Overview d={d} />}
      {d.available && tab === 'lineups' && <Lineups d={d} />}
      {d.available && tab === 'explorer' && <EventExplorer mid={mid} home={m.home.name} away={m.away.name} />}
      {d.available && tab === 'shots' && <Shots d={d} />}
      {d.available && tab === 'players' && <Players key={focus?.id ?? 0} d={d} mid={mid} focus={focus} />}
      {d.available && tab === 'networks' && <Networks d={d} />}
      {d.available && tab === 'defence' && <Defence d={d} />}
      <Card title="Méthode et limites" span={3}><Limits items={d.notes} /></Card>
    </>
  )
}

function Overview({ d }: { d: Any }) {
  return (
    <>
      <Card title="Dynamique du match" span={3} sub="Quelle équipe était la plus dangereuse, minute par minute : au-dessus pour la première équipe, en dessous pour la seconde."
        help={<ul><li>Chaque barre = menace créée dans la minute (xT des passes et conduites réussies + xG des tirs), lissée sur 3 minutes.</li><li>Plus la barre est haute et foncée, plus l'équipe a poussé.</li><li>Les points marquent les buts.</li></ul>}><Momentum d={d} /></Card>
      <Card title="Match par tranches de 15 minutes" span={3} sub="Occasions créées (xG) et part des passes de chaque équipe pour chaque quart d'heure."><Segments d={d} /></Card>
      <Card title="Comparatif des équipes" span={2} sub="Chaque ligne oppose les deux équipes ; la valeur en jaune est la meilleure (plus haute, ou plus basse quand c'est mieux)."
        help={<ul><li>La barre montre la part de chaque équipe sur le total des deux.</li><li><b>xG</b> : buts attendus, la probabilité cumulée que les tirs finissent au fond.</li><li><b>xT</b> : menace créée en déplaçant le ballon vers des zones dangereuses.</li><li><b>PPDA</b> : passes adverses laissées avant une action défensive ; plus c'est bas, plus le pressing est intense.</li><li>« — » : donnée inconnue, jamais remplacée par zéro.</li></ul>}>
        <Comparison d={d} />
      </Card>
      <Card title="Courbe xG cumulée" sub="Total des buts attendus au fil du match ; chaque marche est un tir, chaque point un but."><XgFlow d={d} /></Card>
      {(['home', 'away'] as Side[]).map((side) => (
        <Card key={side} title={`${d.match[side].name} : zones d'activité`} span={side === 'home' ? 2 : 1} sub="Où l'équipe a touché le ballon ou défendu : plus c'est clair, plus il y a d'actions (attaque vers la droite).">
          <Pitch title={`Zones d'activité ${d.match[side].name}`}><DensityLayer points={d.points?.[side] ?? []} /></Pitch>
          <ZoneShares points={d.points?.[side] ?? []} />
        </Card>))}
    </>
  )
}

function XgFlow({ d }: { d: Any }) {
  const { rows, goals } = useMemo(() => {
    const shots = [...d.shots].filter((s: Any) => s.xg != null).sort((a: Any, b: Any) => a.minute - b.minute || a.second - b.second)
    const last = Math.max(90, ...d.shots.map((s: Any) => s.minute + 1))
    let h = 0, a = 0
    const rows: Any[] = [{ minute: 0, home: 0, away: 0 }]
    const goals: Any[] = []
    for (const s of shots) {
      rows.push({ minute: s.minute, home: +h.toFixed(2), away: +a.toFixed(2) })
      if (s.team === 'home') h += s.xg; else a += s.xg
      rows.push({ minute: s.minute, home: +h.toFixed(2), away: +a.toFixed(2) })
      if (s.outcome === 'goal') goals.push({ minute: s.minute, y: s.team === 'home' ? h : a, team: s.team })
    }
    rows.push({ minute: last, home: +h.toFixed(2), away: +a.toFixed(2) })
    return { rows, goals }
  }, [d])
  if (!d.shots.some((s: Any) => s.xg != null)) return <Empty>Pas d'xG pour les tirs de ce match.</Empty>
  return (
    <>
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={rows} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--grid)" vertical={false} />
          <XAxis dataKey="minute" type="number" domain={[0, 'dataMax']} stroke="var(--text-muted)" fontSize={11} tickLine={false} unit="'" />
          <YAxis stroke="var(--text-muted)" fontSize={11} tickLine={false} width={34} />
          <Tooltip contentStyle={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} labelFormatter={(l) => `${l}'`} />
          <Line type="linear" dataKey="home" name={d.match.home.name} stroke={TEAM_COLOR.home} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line type="linear" dataKey="away" name={d.match.away.name} stroke={TEAM_COLOR.away} strokeWidth={2} dot={false} isAnimationActive={false} />
          {goals.map((g, i) => <ReferenceDot key={i} x={g.minute} y={g.y} r={5} fill={TEAM_COLOR[g.team as Side]} stroke="var(--surface-1)" />)}
        </LineChart>
      </ResponsiveContainer>
      <div className="legend-row small"><span><i className="sw" style={{ background: TEAM_COLOR.home }} />{d.match.home.name}</span><span><i className="sw" style={{ background: TEAM_COLOR.away }} />{d.match.away.name}</span><span className="muted">● = but</span></div>
    </>
  )
}

/** Both teams on one pitch: home attacks right, away attacks left (mirrored). */
function Shots({ d }: { d: Any }) {
  const [sel, setSel] = useState<Any | null>(null)
  const pos = (s: Any) => (s.team === 'home' ? { x: s.x, y: s.y } : { x: 100 - s.x, y: 100 - s.y })
  const list = [...d.shots].sort((a: Any, b: Any) => a.minute - b.minute)
  return (
    <>
      <Card title="Carte des tirs des deux équipes" span={2} sub="Chaque cercle est un tir ; plus il est grand, plus l'occasion était nette (xG). Plein = but.">
        <Pitch title="Carte des tirs">
          {list.map((s: Any, i: number) => {
            const p = pos(s), r = 0.9 + 4.5 * Math.sqrt(s.xg ?? 0.05)
            return (
              <circle key={i} cx={mx(p.x)} cy={my(p.y)} r={r} className="hit" onClick={() => setSel(s)}
                fill={s.outcome === 'goal' ? TEAM_COLOR[s.team as Side] : 'none'} fillOpacity={0.85}
                stroke={TEAM_COLOR[s.team as Side]} strokeWidth={sel === s ? 0.8 : 0.4}>
                <title>{`${s.minute}' ${s.player ?? ''} — xG ${s.xg != null ? fmt(s.xg, 2) : '—'} · ${OUTCOME[s.outcome] ?? s.outcome ?? ''}`}</title>
              </circle>)
          })}
        </Pitch>
        <div className="legend-row small">
          <span><i className="sw" style={{ background: TEAM_COLOR.home }} />{d.match.home.name} → attaque à droite</span>
          <span><i className="sw" style={{ background: TEAM_COLOR.away }} />{d.match.away.name} ← attaque à gauche</span>
          <span className="muted">plein = but · vide = occasion manquée · taille = xG</span>
        </div>
        <p className="small muted">Cliquez sur un tir pour voir la position de tous les joueurs au moment de la frappe.</p>
      </Card>
      <Card title={`Tous les tirs (${list.length})`} sub="Par ordre chronologique ; cliquez pour le détail.">
        <div className="coded-list">
          {list.map((s: Any, i: number) => (
            <div key={i} className={`shot-row${s.outcome === 'goal' ? ' goal' : ''}`} onClick={() => setSel(s)}>
              <i className="sw" style={{ background: TEAM_COLOR[s.team as Side] }} />
              <span className="small">{s.minute}'</span>
              <span className="small"><b>{s.player ?? '?'}</b></span>
              <span className="small">{s.xg != null ? fmt(s.xg, 2) : '—'}</span>
              <span className={`small ${s.outcome === 'goal' ? 'good-t' : 'muted'}`}>{OUTCOME[s.outcome] ?? s.outcome}</span>
            </div>))}
        </div>
      </Card>
      <Card title={sel ? `Tir de ${sel.player ?? '?'} à ${sel.minute}'${String(sel.second ?? 0).padStart(2, '0')} : situation au moment de la frappe` : 'Situation au moment de la frappe'} span={2}>
        {sel ? <ShotDetail s={sel} d={d} /> : <Empty>Choisissez un tir sur la carte ou dans la liste.</Empty>}
      </Card>
      <Card title="Placement des tirs dans le but" sub="Où chaque tir cadré ou non cadré a fini, vu depuis le terrain."><GoalMouth d={d} sel={sel} onPick={setSel} /></Card>
    </>
  )
}

const COLS: [string, string, (p: Any) => string][] = [
  ['rating', 'Note', (p) => (p.rating != null ? fmtRating(p.rating) : '—')],
  ['min', 'Min', (p) => String(p.minutes ?? '—')],
  ['passes', 'Passes', (p) => `${p.passes_ok}/${p.passes}`],
  ['pass_pct', '%', (p) => (p.pass_pct != null ? `${p.pass_pct}` : '—')],
  ['missed', 'Ratées', (p) => String(p.passes - p.passes_ok)],
  ['key', 'P. clés', (p) => String(p.key_passes)],
  ['prog', 'Prog.', (p) => String(p.progressive_passes)],
  ['shots', 'Tirs', (p) => (p.shots ? `${p.on_target}/${p.shots}` : '0')],
  ['xg', 'xG', (p) => (p.xg != null ? fmt(p.xg, 2) : '—')],
  ['g', 'Buts', (p) => String(p.goals)],
  ['drib', 'Dribbles', (p) => (p.dribbles ? `${p.dribbles_ok}/${p.dribbles}` : '0')],
  ['def', 'Tac/Int/Réc', (p) => `${p.tackles_won}/${p.interceptions}/${p.recoveries}`],
  ['press', 'Press.', (p) => String(p.pressures)],
  ['lost', 'Pertes', (p) => String(p.lost)],
]

function Players({ d, mid, focus }: { d: Any; mid: number; focus: { id: number; side: Side } | null }) {
  const [sel, setSel] = useState<{ id: number; side: Side } | null>(focus)
  if (sel && focus && sel.id === focus.id) {
    // focus mode: only the chosen player
    return <PlayerPanel key={sel.id} mid={mid} pid={sel.id} side={sel.side} d={d} />
  }
  return (
    <>
      {(['home', 'away'] as Side[]).map((side) => (
        <Card key={side} title={`${d.match[side].name} : joueurs`} span={3}>
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl lineup">
              <thead><tr><th>Joueur</th><th>Poste</th>{COLS.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead>
              <tbody>{d.lineups[side].map((p: Any) => (
                <tr key={p.player_id} className={`hit${sel?.id === p.player_id ? ' sel' : ''}${p.starter ? '' : ' sub'}`} onClick={() => setSel({ id: p.player_id, side })}>
                  <td><span className="pl-cell"><Avatar name={p.name} url={p.photo_url} credit={p.photo_credit} size={26} /><span><i className="sw" style={{ background: TEAM_COLOR[side] }} />{p.shirt != null ? `${p.shirt} · ` : ''}<b>{p.name}</b>{p.starter ? '' : ' (entré)'}</span></span></td>
                  <td>{p.position ?? '—'}</td>{COLS.map(([k, , f]) => <td key={k}>{f(p)}</td>)}
                </tr>))}</tbody>
            </table>
          </div>
          <p className="small muted">Cliquez sur un joueur pour ses cartes du match : heatmap, passes réussies et ratées, tirs, actions défensives. Photos libres de Wikimedia Commons (auteur et licence au survol) ; sans photo libre fiable, les initiales sont affichées.</p>
        </Card>))}
      {sel && <PlayerPanel key={sel.id} mid={mid} pid={sel.id} side={sel.side} d={d} />}
    </>
  )
}

function PlayerPanel({ mid, pid, side, d }: { mid: number; pid: number; side: Side; d: Any }) {
  const [p, setP] = useState<Any | null>(null)
  const [layer, setLayer] = useState('activity')
  useEffect(() => { api.get(`/matches/${mid}/players/${pid}`).then(setP) }, [mid, pid])
  if (!p) return <Card span={3}><div className="loading">…</div></Card>
  if (!p.available) return <Card title={p.player} span={3}><Empty>{p.reason}</Empty></Card>
  const l = p.line
  const layers = Object.entries(p.heatmaps.layers) as [string, Any][]
  const tiles: [string, string | number][] = [['Ballons touchés', l.touches], ['Passes réussies', `${l.passes_ok}/${l.passes}${l.pass_pct != null ? ` (${l.pass_pct} %)` : ''}`],
    ['Passes ratées', l.passes - l.passes_ok], ['Passes clés', l.key_passes], ['Passes progressives', l.progressive_passes],
    ['Tirs (cadrés)', `${l.shots} (${l.on_target})`], ['xG', l.xg != null ? fmt(l.xg, 2) : '—'], ['Dribbles réussis', `${l.dribbles_ok}/${l.dribbles}`],
    ['Tacles gagnés', l.tackles_won], ['Interceptions', l.interceptions], ['Récupérations', l.recoveries], ['Pressings', l.pressures], ['Ballons perdus', l.lost]]
  return (
    <>
      <Card title={`${p.player} : fiche du match`} span={3}
        right={<span className="small pl-cell">{(() => { const me = d.lineups[side].find((x: Any) => x.player_id === pid); return me ? <><Avatar name={me.name} url={me.photo_url} credit={me.photo_credit} size={40} /><span className="rating-badge" style={{ background: rateColor(me.rating), padding: '2px 8px' }}>{me.rating != null ? fmtRating(me.rating) : '–'}</span> {me.position ?? ''} · {me.minutes ?? '?'}' · {d.match[side].name}</> : null })()}</span>}>
        <div className="stats">{tiles.map(([k, v]) => <div key={k} className="stat"><div className="stat-l">{k}</div><div className="stat-v" style={{ fontSize: 18 }}>{v}</div></div>)}</div>
      </Card>
      <Highlights mid={mid} items={p.highlights ?? []} color={TEAM_COLOR[side]} />
      <PlayerDetail p={p} color={TEAM_COLOR[side]} />
      <Card title="Heatmap" sub="Zones où le joueur a agi ; choisissez le type d'action.">
        <div className="chips">{layers.filter(([, v]) => v.n > 0).map(([k, v]) => <button key={k} className={`chip ${layer === k ? 'on' : ''}`} onClick={() => setLayer(k)}>{v.label} ({v.n})</button>)}</div>
        <Pitch title={`Heatmap ${p.player}`}><DensityLayer points={(p.points ?? []).filter((q: Any) => LAYER_TYPES[layer]?.(q.type) ?? true).map((q: Any) => [q.x, q.y])} sigma={4} /></Pitch>
        <ZoneShares points={(p.points ?? []).filter((q: Any) => LAYER_TYPES[layer]?.(q.type) ?? true).map((q: Any) => [q.x, q.y])} />
      </Card>
      <Card title="Carte des passes" span={2} sub="Flèches du point de départ à l'arrivée ; filtrez pour voir les passes ratées, progressives ou clés.">{p.passes.passes.length ? <PassMapView data={p.passes} /> : <Empty>Aucune passe.</Empty>}</Card>
      <Card title="Tirs" sub="Position et qualité (xG) de chaque tir du joueur.">{p.shots.shots.length ? <ShotMapView data={p.shots} /> : <Empty>Aucun tir.</Empty>}</Card>
      <Card title="Actions défensives" span={2} sub="Tacles, interceptions, récupérations et pressings, à l'endroit où ils ont eu lieu.">{p.defensive.actions.length ? <DefensiveMapView data={p.defensive} /> : <Empty>Aucune action défensive.</Empty>}</Card>
    </>
  )
}

function Networks({ d }: { d: Any }) {
  return (
    <>
      {(['home', 'away'] as Side[]).map((side) => {
        const net = d.networks[side]
        const pos: Record<number, Any> = Object.fromEntries(net.nodes.map((n: Any) => [n.player_id, n]))
        const maxE = Math.max(1, ...net.edges.map((e: Any) => e.count))
        const maxP = Math.max(1, ...net.nodes.map((n: Any) => n.passes))
        return (
          <Card key={side} title={`${d.match[side].name} : réseau de passes`} span={side === 'home' ? 2 : 1} sub="Position moyenne des titulaires ; plus le trait est épais, plus deux joueurs se sont fait de passes.">
            {!net.nodes.length ? <Empty>Pas assez de passes réussies entre titulaires.</Empty> : (
              <Pitch title={`Réseau de passes ${d.match[side].name}`}>
                {net.edges.map((e: Any, i: number) => pos[e.from] && pos[e.to] && (
                  <line key={i} x1={mx(pos[e.from].x)} y1={my(pos[e.from].y)} x2={mx(pos[e.to].x)} y2={my(pos[e.to].y)}
                    stroke={TEAM_COLOR[side]} strokeOpacity={0.25 + 0.6 * (e.count / maxE)} strokeWidth={0.25 + 1.6 * (e.count / maxE)} strokeLinecap="round">
                    <title>{`${pos[e.from].name} → ${pos[e.to].name} : ${e.count} passes`}</title></line>))}
                {net.nodes.map((n: Any) => (
                  <g key={n.player_id}>
                    <circle cx={mx(n.x)} cy={my(n.y)} r={1.2 + 2.2 * Math.sqrt(n.passes / maxP)} fill={TEAM_COLOR[side]} stroke="var(--surface-1)" strokeWidth={0.4}>
                      <title>{`${n.name} : ${n.passes} passes`}</title></circle>
                    <text x={mx(n.x)} y={my(n.y) + 4.8} className="pn-label">{n.name.split(' ').slice(-1)[0]}</text>
                  </g>))}
              </Pitch>)}
            <p className="small muted">{net.method}</p>
          </Card>)
      })}
    </>
  )
}

function Defence({ d }: { d: Any }) {
  const [type, setType] = useState('all')
  const types = Array.from(new Set([...d.defence.home, ...d.defence.away].map((a: Any) => a.type))) as string[]
  return (
    <>
      <Card title="Filtre" span={3}>
        <div className="chips">
          <button className={`chip ${type === 'all' ? 'on' : ''}`} onClick={() => setType('all')}>Toutes</button>
          {types.map((t) => <button key={t} className={`chip ${type === t ? 'on' : ''}`} onClick={() => setType(t)}><i className="sw" style={{ background: DEF_COLOR[t] ?? '#888' }} />{DEF_LABEL[t] ?? t}</button>)}
        </div>
      </Card>
      {(['home', 'away'] as Side[]).map((side) => {
        const acts = d.defence[side].filter((a: Any) => type === 'all' || a.type === type)
        const high = acts.filter((a: Any) => a.x >= 60).length
        return (
          <Card key={side} title={`${d.match[side].name} : actions défensives (${acts.length})`} span={side === 'home' ? 2 : 1}>
            <Pitch title={`Défense ${d.match[side].name}`}>
              {acts.map((a: Any, i: number) => (
                <circle key={i} cx={mx(a.x)} cy={my(a.y)} r={0.9} fill={DEF_COLOR[a.type] ?? '#888'} fillOpacity={a.won === false ? 0.35 : 0.85}>
                  <title>{`${a.minute}' ${a.player ?? ''} — ${DEF_LABEL[a.type] ?? a.type}`}</title></circle>))}
            </Pitch>
            <p className="small muted">{acts.length ? `${Math.round((high / acts.length) * 100)} % dans les 40 % les plus hauts du terrain (attaque vers la droite).` : ''}</p>
          </Card>)
      })}
    </>
  )
}

const DEF_TYPES = new Set(['tackle', 'interception', 'recovery', 'clearance', 'pressure', 'block', 'duel', 'aerial', 'error'])
const ON_BALL = new Set(['pass', 'carry', 'dribble', 'shot', 'dispossessed', 'miscontrol'])
const LAYER_TYPES: Record<string, (t: string) => boolean> = {
  activity: () => true, receptions: (t) => t === 'ball_receipt', passes: (t) => t === 'pass', defensive: (t) => DEF_TYPES.has(t),
  offensive: (t) => ON_BALL.has(t), pressing: (t) => t === 'pressure', recoveries: (t) => t === 'recovery' || t === 'interception' || t === 'tackle',
}

function ZoneShares({ points }: { points: [number, number][] }) {
  if (!points.length) return null
  const z = zones(points)
  return (
    <div className="zone-shares small">
      <span>Tiers défensif / médian / offensif : <b>{z.thirds[0]} %</b> · <b>{z.thirds[1]} %</b> · <b>{z.thirds[2]} %</b></span>
      <span>Couloir gauche / axe / droit : <b>{z.lanes[0]} %</b> · <b>{z.lanes[1]} %</b> · <b>{z.lanes[2]} %</b></span>
      <span className="muted">{points.length} actions localisées · attaque vers la droite · densité lissée (noyau gaussien ≈ 4,5 m)</span>
    </div>
  )
}

function Momentum({ d }: { d: Any }) {
  const goals = d.shots.filter((s: Any) => s.outcome === 'goal')
  if (!d.momentum?.length) return <Empty>Pas d'événements pour calculer la dynamique.</Empty>
  const max = Math.max(0.05, ...d.momentum.map((m: Any) => Math.abs(m.net)))
  return (
    <>
      <ResponsiveContainer width="100%" height={190}>
        <BarChart data={d.momentum} margin={{ top: 14, right: 8, left: 0, bottom: 0 }} barCategoryGap={1}>
          <XAxis dataKey="minute" stroke="var(--text-muted)" fontSize={11} tickLine={false} interval={14} unit="'" />
          <YAxis hide domain={[-max * 1.15, max * 1.15]} />
          <ReferenceLine y={0} stroke="var(--border)" />
          <Tooltip cursor={{ fill: 'var(--hover)' }} contentStyle={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}
            labelFormatter={(l) => `${l}'`} formatter={(_, __, it: Any) => [`${d.match.home.name} ${fmt(it.payload.home, 2)} · ${d.match.away.name} ${fmt(it.payload.away, 2)}`, 'Menace (xT + xG)']} />
          <Bar dataKey="net" isAnimationActive={false} radius={[2, 2, 2, 2]}>
            {d.momentum.map((m: Any) => <Cell key={m.minute} fill={m.net >= 0 ? TEAM_COLOR.home : TEAM_COLOR.away} fillOpacity={0.35 + 0.65 * Math.min(1, Math.abs(m.net) / max)} />)}
          </Bar>
          {goals.map((g: Any, i: number) => <ReferenceDot key={i} x={g.minute} y={g.team === 'home' ? max * 1.05 : -max * 1.05} r={5} fill={TEAM_COLOR[g.team as Side]} stroke="#fff" />)}
        </BarChart>
      </ResponsiveContainer>
      <div className="legend-row small">
        <span><i className="sw" style={{ background: TEAM_COLOR.home }} />{d.match.home.name} (au-dessus)</span>
        <span><i className="sw" style={{ background: TEAM_COLOR.away }} />{d.match.away.name} (en dessous)</span>
        <span className="muted">● = but</span>
      </div>
      {d.xt_model && !d.xt_model.available && <p className="small warn">Modèle xT indisponible ({d.xt_model.reason}) : seuls les xG des tirs alimentent la dynamique.</p>}
    </>
  )
}


function Lineups({ d }: { d: Any }) {
  const all = [...d.lineups.home.map((p: Any) => ({ ...p, side: 'home' })), ...d.lineups.away.map((p: Any) => ({ ...p, side: 'away' }))]
  const motm = all.filter((p) => p.rating != null).sort((a, b) => b.rating - a.rating)[0]
  // starters at their average position (pass network nodes), home in the left half, away mirrored in the right half
  const spot = (side: Side, pid: number) => {
    const n = d.networks[side].nodes.find((x: Any) => x.player_id === pid)
    if (!n) return null
    return side === 'home' ? { x: n.x * 0.5, y: n.y } : { x: 100 - n.x * 0.5, y: 100 - n.y }
  }
  const last = (name: string) => name.split(' ').slice(-1)[0]
  return (
    <>
      <Card title="Compositions et notes du match" span={3} sub="Titulaires à leur position moyenne, avec la note du match (sur 10). ★ = meilleure note.">
        <Pitch title="Compositions">
          {(['home', 'away'] as Side[]).flatMap((side) => d.lineups[side].filter((p: Any) => p.starter).map((p: Any) => {
            const s = spot(side, p.player_id)
            if (!s) return null
            const x = mx(s.x), y = my(s.y)
            return (
              <g key={`${side}${p.player_id}`}>
                {p.photo_url ? <>
                  <clipPath id={`lu-${side}-${p.player_id}`}><circle cx={x} cy={y} r={2.3} /></clipPath>
                  <circle cx={x} cy={y} r={2.3} fill="#222" />
                  <image href={p.photo_url} x={x - 2.3} y={y - 2.3} width={4.6} height={4.6} preserveAspectRatio="xMidYMin slice" clipPath={`url(#lu-${side}-${p.player_id})`}><title>{`${p.name} — note ${p.rating ?? '—'} · Photo : ${p.photo_credit ?? ''}`}</title></image>
                  <circle cx={x} cy={y} r={2.3} fill="none" stroke={TEAM_COLOR[side]} strokeWidth={0.45} />
                </> : <>
                  <circle cx={x} cy={y} r={2.3} fill={TEAM_COLOR[side]} stroke="#fff" strokeWidth={0.35}><title>{`${p.name} — note ${p.rating ?? '—'}`}</title></circle>
                  <text x={x} y={y + 0.8} className="lu-num">{p.shirt ?? ''}</text>
                </>}
                <rect x={x + 1.4} y={y - 3.6} width={4.4} height={2.3} rx={0.6} fill={rateColor(p.rating)} />
                <text x={x + 3.6} y={y - 1.95} className="lu-rate">{p.rating != null ? fmtRating(p.rating) : '–'}</text>
                <text x={x} y={y + 4.6} className="lu-name">{last(p.name)}{motm && motm.player_id === p.player_id ? ' ★' : ''}</text>
              </g>)
          }))}
        </Pitch>
        <div className="legend-row small">
          <span><i className="sw" style={{ background: TEAM_COLOR.home }} />{d.match.home.name}</span><span><i className="sw" style={{ background: TEAM_COLOR.away }} />{d.match.away.name}</span>
          {motm && <span>★ Homme du match (meilleure note) : <b>{motm.name}</b> ({fmtRating(motm.rating)})</span>}
          <span className="muted">position = moyenne des passes données et reçues · photos : Wikimedia Commons (crédits au survol)</span>
        </div>
      </Card>
      {(['home', 'away'] as Side[]).map((side) => (
        <Card key={side} title={`${d.match[side].name} : notes`} span={side === 'home' ? 2 : 1}>
          <div className="rating-list">
            {d.lineups[side].map((p: Any) => (
              <div key={p.player_id} className={`rating-row${p.starter ? '' : ' sub'}`}>
                <span className="rating-badge" style={{ background: rateColor(p.rating) }}>{p.rating != null ? fmtRating(p.rating) : '–'}</span>
                <span className="small">{p.shirt != null ? `${p.shirt} · ` : ''}<b>{p.name}</b>{p.starter ? '' : ' (entré)'}</span>
                <span className="small muted">{p.position ?? ''} · {p.minutes ?? '?'}'</span>
                <span className="small muted">{p.goals ? `${p.goals} but(s) ` : ''}{p.assists ? `${p.assists} passe(s) déc. ` : ''}{p.xt != null ? `xT ${fmt(p.xt, 2)}` : ''}</span>
              </div>))}
          </div>
        </Card>))}
      <Card title="Comment la note est calculée" span={3}><p className="small">{d.rating_formula}</p>{d.gk_formula && <p className="small">{d.gk_formula}</p>}
        <p className="small muted">Note propre à l'application, calculée uniquement à partir des événements du match : elle ne reproduit la note d'aucun site tiers.</p></Card>
    </>
  )
}

const HL_ICON: Record<string, string> = { goal: '⚽', big_chance: '◎', shot: '○', assist: '🅰', key_pass: '🔑', box_entry: '➜', dribble: '⤳', high_regain: '⬆', tackle: '✕', save: '🧤' }

function Highlights({ mid, items, color }: { mid: number; items: Any[]; color: string }) {
  const [sel, setSel] = useState<Any | null>(items.find((h) => h.kind === 'goal') ?? items[0] ?? null)
  const [evs, setEvs] = useState<Any | null>(null)
  const [kinds, setKinds] = useState<string[]>([])
  useEffect(() => { api.get(`/matches/${mid}/events`).then(setEvs) }, [mid])
  const counts = items.reduce((a: Record<string, number>, h) => ({ ...a, [h.kind]: (a[h.kind] ?? 0) + 1 }), {})
  const list = items.filter((h) => !kinds.length || kinds.includes(h.kind))
  const seq = sel?.chain != null && evs ? evs.events.filter((e: Any) => e.chain === sel.chain && e.x != null) : []
  const clockOf = (h: Any) => `${h.minute}'${String(h.second ?? 0).padStart(2, '0')}`
  if (!items.length) return <Card title="Moments forts" span={3}><Empty>Aucun moment fort détecté pour ce joueur.</Empty></Card>
  return (
    <>
      <Card title={`Moments forts (${items.length})`} sub="Buts, occasions, passes clés, dribbles, récupérations : cliquez pour revoir l'action.">
        <div className="chips" style={{ marginBottom: 8 }}>
          {Object.entries(counts).map(([k, n]) => {
            const lab = items.find((h) => h.kind === k)?.label ?? k
            return <button key={k} className={`chip ${kinds.includes(k) ? 'on' : ''}`} onClick={() => setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k])}>{HL_ICON[k]} {lab} ({n})</button>
          })}
        </div>
        <div className="coded-list hl-list">
          {list.map((h) => (
            <div key={h.id} className={`hl-row${sel?.id === h.id ? ' on' : ''}${h.kind === 'goal' ? ' goal' : ''}`} onClick={() => setSel(h)}>
              <span className="hl-icon">{HL_ICON[h.kind]}</span><b className="small">{clockOf(h)}</b>
              <span className="small">{h.label}{h.xg != null ? ` · xG ${fmt(h.xg, 2)}` : ''}</span>
            </div>))}
        </div>
      </Card>
      <Card title={sel ? `${clockOf(sel)} · ${sel.label}` : 'Moment fort'} span={2}>
        <Pitch title="Moment fort">
          {seq.map((e: Any, i: number) => e.end_x != null && (e.type === 'pass' || e.type === 'carry') ? (
            <g key={e.id} opacity={0.75}>
              <line x1={mx(e.x)} y1={my(e.y)} x2={mx(e.end_x)} y2={my(e.end_y)} stroke={e.ok === false ? '#ff5a5f' : '#fff'} strokeWidth={0.3} strokeDasharray={e.type === 'carry' ? '0.6 0.6' : undefined} />
              <text x={mx(e.x)} y={my(e.y) - 1.1} className="xp-step">{i + 1}</text>
            </g>) : null)}
          {sel && (sel.end_x != null
            ? <line x1={mx(sel.x)} y1={my(sel.y)} x2={mx(sel.end_x)} y2={my(sel.end_y)} stroke={color} strokeWidth={0.8} strokeLinecap="round" />
            : null)}
          {sel && <circle cx={mx(sel.x)} cy={my(sel.y)} r={sel.xg != null ? 1 + 4 * Math.sqrt(sel.xg) : 1.6} fill={sel.kind === 'goal' ? color : 'rgba(0,0,0,.4)'} stroke={color} strokeWidth={0.6} />}
        </Pitch>
        {sel && <p className="small">{seq.length > 1 ? `Séquence complète : ${seq.length} actions de l'équipe avant et autour de ce moment (blanc = passes, pointillés = conduites, rouge = ratée). ` : ''}{sel.label} à {clockOf(sel)}{sel.xg != null ? `, xG ${fmt(sel.xg, 2)}` : ''}{sel.outcome ? ` (${sel.outcome})` : ''}.</p>}
        <p className="small muted">Moments forts tirés des événements du match. Pas de vidéo pour ce match : en important et synchronisant la vidéo, chaque moment pourra ouvrir le clip correspondant.</p>
      </Card>
    </>
  )
}

const LOWER_BETTER = new Set(['avg_shot_distance', 'ppda', 'fouls'])
const GROUPS: [string, string[]][] = [
  ['Attaque', ['goals', 'xg', 'shots', 'on_target', 'big_chances', 'xg_per_shot', 'xt', 'box_touches', 'shots_in_box_pct', 'avg_shot_distance']],
  ['Possession et construction', ['possession', 'field_tilt', 'passes', 'pass_pct', 'progressive_passes', 'final_third_passes', 'box_entries', 'deep_completions',
    'pressure_pass_pct', 'through_balls', 'switches', 'long_balls', 'long_balls_pct', 'crosses', 'carry_progress_m', 'dribbles_ok']],
  ['Défense et duels', ['tackles_won', 'interceptions', 'recoveries', 'high_regains', 'pressures', 'ppda', 'aerial_pct', 'fouls', 'gk_saves']],
]
const short = (label: string) => label.replace(/ \(([^)]*)\)/g, (m, inner: string) => (inner.length <= 4 ? m : ''))
const lead = (s: Any): Side | null => {
  if (s.home == null || s.away == null || Number(s.home) === Number(s.away)) return null
  const hi = Number(s.home) > Number(s.away)
  return LOWER_BETTER.has(s.key) ? (hi ? 'away' : 'home') : (hi ? 'home' : 'away')
}

function Comparison({ d }: { d: Any }) {
  const by = Object.fromEntries(d.team_stats.map((s: Any) => [s.key, s]))
  const used = new Set(GROUPS.flatMap(([, k]) => k))
  const groups = [...GROUPS.map(([g, keys]) => [g, keys.map((k) => by[k]).filter(Boolean)] as [string, Any[]]),
    ['Autres', d.team_stats.filter((s: Any) => !used.has(s.key))] as [string, Any[]]].filter(([, rows]) => rows.length)
  return (
    <div className="cmp">
      <div className="cmp-head"><span style={{ color: TEAM_COLOR.home }}>{d.match.home.name}</span><span /><span style={{ color: TEAM_COLOR.away }}>{d.match.away.name}</span></div>
      {groups.map(([g, rows]) => (
        <div key={g} className="cmp-group">
          <h4>{g}</h4>
          {rows.map((s: Any) => {
            const known = s.home != null && s.away != null
            const h = known ? Number(s.home) : 0, a = known ? Number(s.away) : 0, tot = h + a || 1
            const w = lead(s)
            return (
              <div key={s.key} className="cmp-row" title={s.label}>
                <span className={`cmp-v${w === 'home' ? ' lead' : ''}`}>{s.home ?? '—'}</span>
                <div className="cmp-mid">
                  <div className="cmp-label">{short(s.label)}</div>
                  <div className="cmp-bar"><i className={w === 'away' ? 'dim' : ''} style={{ width: `${(h / tot) * 100}%`, background: TEAM_COLOR.home }} /><i className={w === 'home' ? 'dim' : ''} style={{ width: `${(a / tot) * 100}%`, background: TEAM_COLOR.away }} /></div>
                </div>
                <span className={`cmp-v right${w === 'away' ? ' lead' : ''}`}>{s.away ?? '—'}</span>
              </div>)
          })}
        </div>))}
    </div>
  )
}

/** Goal scorers under the score, from the shots (penalty marked). */
function Scorers({ d }: { d: Any }) {
  const goals = d.shots.filter((s: Any) => s.outcome === 'goal').sort((a: Any, b: Any) => a.minute - b.minute || a.second - b.second)
  if (!goals.length) return null
  const line = (s: Any) => <span key={`${s.minute}-${s.second}-${s.player}`}>⚽ {s.player ?? '?'} {s.minute + 1}'{s.situation === 'penalty' ? ' (pen.)' : ''}</span>
  return <div className="sb-goals"><div>{goals.filter((s: Any) => s.team === 'home').map(line)}</div><div>{goals.filter((s: Any) => s.team === 'away').map(line)}</div></div>
}

/** Key head-to-head figures right under the score. */
function KpiStrip({ d }: { d: Any }) {
  const by = Object.fromEntries(d.team_stats.map((s: Any) => [s.key, s]))
  const items: [string, string][] = [['xg', 'xG'], ['shots', 'Tirs'], ['on_target', 'Tirs cadrés'], ['big_chances', 'Grosses occasions'], ['possession', 'Possession %'], ['pass_pct', 'Passes réussies %'], ['ppda', 'PPDA (pressing)']]
  return (
    <div className="kpi-strip">
      {items.filter(([k]) => by[k] && by[k].home != null && by[k].away != null).map(([k, l]) => {
        const s = by[k], w = lead(s), h = Number(s.home), a = Number(s.away), tot = h + a || 1
        return (
          <div key={k} className="kpi-h2h" title={s.label}>
            <div className="k-l">{l}</div>
            <div className="k-v"><span className={w === 'home' ? 'lead' : ''}>{s.home}</span><span className={w === 'away' ? 'lead' : ''}>{s.away}</span></div>
            <div className="cmp-bar"><i style={{ width: `${(h / tot) * 100}%`, background: TEAM_COLOR.home }} /><i style={{ width: `${(a / tot) * 100}%`, background: TEAM_COLOR.away }} /></div>
          </div>)
      })}
    </div>
  )
}
