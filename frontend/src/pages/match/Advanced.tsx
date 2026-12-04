/* Detailed match views built on the enriched StatsBomb attributes: 15-minute blocks, the shot's freeze frame
   (every visible player at the moment of the shot), shot placement in the goal mouth, a player's detailed
   profile and pass sonar. Nothing is estimated: a value missing from the data is shown as unavailable. */
import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmt, type Any } from '../../api'
import { RealPitch as Pitch, px, py } from '../../viz/RealPitch'
import { Card, Empty } from '../../ui'

type Side = 'home' | 'away'
const TEAM: Record<Side, string> = { home: 'var(--cat-1)', away: 'var(--cat-2)' }
const OUT: Record<string, string> = { goal: 'But', saved: 'Arrêté', off_target: 'Non cadré', blocked: 'Contré' }
const TIP = { background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }

export function Segments({ d }: { d: Any }) {
  const rows = d.segments ?? []
  if (!rows.length) return <Empty>Pas d'événements.</Empty>
  const H = d.match.home.name, A = d.match.away.name
  const narrow = typeof window !== 'undefined' && window.innerWidth < 700   // phones: start minute only
  return (
    <>
      <ResponsiveContainer width="100%" height={210}>
        <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
          <CartesianGrid stroke="var(--grid)" vertical={false} />
          <XAxis dataKey="label" stroke="var(--text-muted)" fontSize={10} tickLine={false} interval={0}
            tickFormatter={(l: string, i: number) => (narrow ? `${rows[i]?.from ?? ''}'` : l)} />
          <YAxis stroke="var(--text-muted)" fontSize={11} tickLine={false} width={34} />
          <Tooltip cursor={{ fill: 'var(--hover)' }} contentStyle={TIP}
            formatter={(v: Any, k: Any, it: Any) => [`${fmt(v, 2)} xG (${it.payload[k === 'home_xg' ? 'home_shots' : 'away_shots']} tirs)`, k === 'home_xg' ? H : A]} />
          <Bar dataKey="home_xg" fill={TEAM.home} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="away_xg" fill={TEAM.away} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
      <div className="seg-share" style={{ gridTemplateColumns: `repeat(${rows.length}, 1fr)` }}>
        {rows.map((r: Any) => (
          <div key={r.label} title={`${r.label} : ${H} ${r.home_passes} passes, ${A} ${r.away_passes} passes`}>
            <div className="cmp-bar"><i style={{ width: `${r.home_share ?? 0}%`, background: TEAM.home }} /><i style={{ width: `${r.away_share ?? 0}%`, background: TEAM.away }} /></div>
            <span className="small muted">{r.home_share ?? '—'} / {r.away_share ?? '—'} %</span>
          </div>))}
      </div>
      <div className="legend-row small">
        <span><i className="sw" style={{ background: TEAM.home }} />{H}</span><span><i className="sw" style={{ background: TEAM.away }} />{A}</span>
        <span className="muted">barres = xG créé par tranche de 15 min · bandeau = part des passes de chaque équipe (indicateur du contrôle du ballon)</span>
      </div>
    </>
  )
}

/** True when (x, y) lies in the triangle shooter -> both posts (metres). */
function inCone(sx: number, sy: number, x: number, y: number) {
  const ax = 105, ay = 34 - 3.66, bx = 105, by = 34 + 3.66
  const s = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3)
  const d1 = s(x, y, sx, sy, ax, ay), d2 = s(x, y, ax, ay, bx, by), d3 = s(x, y, bx, by, sx, sy)
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
}

export function ShotDetail({ s, d }: { s: Any; d: Any }) {
  const me: Side = s.team, opp: Side = me === 'home' ? 'away' : 'home'
  const ff: number[][] = s.freeze ?? []
  const X = px(s.x), Y = py(s.y)
  const blockers = ff.filter((p) => !p[2] && inCone(X, Y, px(p[0]), py(p[1])))
  const gk = ff.find((p) => p[3] && !p[2])
  const gkDist = gk ? Math.hypot(px(gk[0]) - X, py(gk[1]) - Y) : null
  const dist = Math.hypot(105 - X, 34 - Y)
  const endY = s.goal_y != null ? (s.goal_y / 80) * 68 : null
  return (
    <>
      <Pitch key={`${s.minute}-${s.second}-${s.player}`} title={`Tir ${s.minute}' ${s.player ?? ''}`} tiltable={false}
        initialView={{ x: Math.min(X, ...ff.map((p) => px(p[0]))) - 6 > 50 ? 50 : Math.max(-4, Math.min(X, ...ff.map((p) => px(p[0]))) - 6), cy: 34, w: 109 - Math.max(-4, Math.min(50, Math.min(X, ...ff.map((p) => px(p[0]))) - 6)) }}>
        <polygon points={`${X},${Y} 105,${34 - 3.66} 105,${34 + 3.66}`} fill="#fff" fillOpacity={0.12} stroke="#fff" strokeOpacity={0.35} strokeWidth={0.15} />
        {endY != null && s.outcome !== 'blocked' && <line x1={X} y1={Y} x2={105} y2={endY} stroke={TEAM[me]} strokeWidth={0.35} strokeDasharray="1 0.6" />}
        {ff.map((p, i) => {
          const isGk = p[3] === 1 && !p[2]
          return <circle key={i} cx={px(p[0])} cy={py(p[1])} r={isGk ? 1.25 : 1.05} fill={isGk ? '#f5e14b' : p[2] ? TEAM[me] : TEAM[opp]}
            fillOpacity={p[2] ? 0.55 : 0.95} stroke="#0b0b0b" strokeWidth={0.2}><title>{isGk ? 'Gardien' : p[2] ? 'Coéquipier' : 'Adversaire'}</title></circle>
        })}
        <circle cx={X} cy={Y} r={1.6} fill={s.outcome === 'goal' ? TEAM[me] : '#111'} stroke={TEAM[me]} strokeWidth={0.5} />
      </Pitch>
      <div className="legend-row small">
        <span><i className="sw" style={{ background: TEAM[me] }} />{d.match[me].name} (tireur, coéquipiers)</span>
        <span><i className="sw" style={{ background: TEAM[opp] }} />{d.match[opp].name}</span>
        <span><i className="sw" style={{ background: '#f5e14b' }} />gardien</span>
        <span className="muted">triangle = angle de tir vers les poteaux · attaque vers la droite</span>
      </div>
      <div className="stats">
        {([['xG', s.xg != null ? fmt(s.xg, 2) : '—'], ['Résultat', OUT[s.outcome] ?? s.outcome ?? '—'], ['Distance au but', `${fmt(dist, 1)} m`],
          ['Adversaires dans l\'angle', ff.length ? blockers.length : '—'], ['Gardien à', gkDist != null ? `${fmt(gkDist, 1)} m` : '—'],
          ['Sous pression', s.under_pressure == null ? '—' : s.under_pressure ? 'oui' : 'non'], ['Première intention', s.first_time ? 'oui' : 'non'],
          ['Face au gardien', s.one_on_one ? 'oui' : 'non'], ['Surface', ({ head: 'Tête', left_foot: 'Pied gauche', right_foot: 'Pied droit' } as Any)[s.body_part] ?? 'Autre'],
          ['Préparé par', s.assist_by ?? '—']] as [string, Any][]).map(([k, v]) => (
          <div key={k} className="stat"><div className="stat-l">{k}</div><div className="stat-v" style={{ fontSize: 16 }}>{v}</div></div>))}
      </div>
      {!ff.length && <p className="small muted">{s.situation === 'penalty' ? 'Penalty : pas de positions des joueurs.' : 'Positions des joueurs non disponibles pour ce tir (réimportez le match pour les données détaillées).'}</p>}
    </>
  )
}

/** Where shots ended in the goal mouth, seen from the pitch (StatsBomb end location: goal 8 yd wide, 2.67 yd high). */
export function GoalMouth({ d, onPick, sel }: { d: Any; onPick: (s: Any) => void; sel: Any | null }) {
  const [side, setSide] = useState<'all' | Side>('all')
  const W = 7.32, H = 2.44
  const shots = d.shots.filter((s: Any) => s.goal_y != null && s.goal_z != null && s.outcome !== 'blocked' && (side === 'all' || s.team === side))
  const shown = shots.filter((s: Any) => s.goal_y >= 32 && s.goal_y <= 48 && s.goal_z <= 4.5)
  const gx = (y: number) => ((y - 36) / 8) * W, gz = (z: number) => z * 0.9144
  if (!d.shots.some((s: Any) => s.goal_y != null)) return <Empty>Placement des tirs indisponible (réimportez le match pour les données détaillées).</Empty>
  return (
    <>
      <div className="chips" style={{ marginBottom: 6 }}>
        {(['all', 'home', 'away'] as const).map((k) => <button key={k} className={`chip ${side === k ? 'on' : ''}`} onClick={() => setSide(k)}>{k === 'all' ? 'Les deux' : d.match[k].name}</button>)}
      </div>
      <svg viewBox={`-3.2 -0.6 ${W + 6.4} ${H + 2.1}`} className="goalmouth" role="img" aria-label="Placement des tirs dans le but">
        <rect x={-3.2} y={H + 0.05} width={W + 6.4} height={1.5} fill="#1f4a2c" />
        {Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={(i * W) / 8} y1={0} x2={(i * W) / 8} y2={H} stroke="#fff" strokeOpacity={0.07} strokeWidth={0.02} />)}
        {Array.from({ length: 4 }, (_, i) => <line key={`h${i}`} x1={0} y1={(i * H) / 3} x2={W} y2={(i * H) / 3} stroke="#fff" strokeOpacity={0.07} strokeWidth={0.02} />)}
        <path d={`M 0 ${H + 0.05} L 0 0 L ${W} 0 L ${W} ${H + 0.05}`} fill="none" stroke="#fff" strokeWidth={0.12} />
        {shown.map((s: Any, i: number) => {
          const x = gx(s.goal_y), y = H - gz(s.goal_z), r = 0.1 + 0.32 * Math.sqrt(s.xg ?? 0.05)
          const c = TEAM[s.team as Side]
          return <circle key={i} cx={x} cy={y} r={r} className="hit" onClick={() => onPick(s)} fill={s.outcome === 'goal' ? c : s.outcome === 'saved' ? 'rgba(255,255,255,.18)' : 'none'}
            stroke={c} strokeWidth={sel === s ? 0.09 : 0.045} strokeDasharray={s.outcome === 'off_target' ? '0.08 0.06' : undefined}>
            <title>{`${s.minute}' ${s.player ?? ''} — ${OUT[s.outcome] ?? s.outcome} · xG ${s.xg != null ? fmt(s.xg, 2) : '—'}`}</title></circle>
        })}
      </svg>
      <div className="legend-row small"><span>● plein = but</span><span>◍ = arrêté</span><span>◌ pointillé = non cadré</span><span className="muted">vue depuis le terrain · taille = xG · {shown.length}/{shots.length} tirs dans le cadre affiché (les tirs contrés n'ont pas de point d'arrivée au but)</span></div>
    </>
  )
}

/** Pass sonar: passes grouped by direction (12 sectors); length = number of passes, opacity = completion rate. */
export function PassSonar({ passes, color }: { passes: Any[]; color: string }) {
  const bins = useMemo(() => {
    const b = Array.from({ length: 12 }, () => ({ n: 0, ok: 0, len: 0 }))
    for (const p of passes) {
      const a = Math.atan2((p.end_y - p.y) * 0.68, (p.end_x - p.x) * 1.05)
      const k = ((Math.round(a / (Math.PI / 6)) % 12) + 12) % 12
      b[k].n++; b[k].ok += p.complete ? 1 : 0; b[k].len += p.length_m ?? 0
    }
    return b
  }, [passes])
  const max = Math.max(1, ...bins.map((b) => b.n))
  const [hov, setHov] = useState<number | null>(null)
  if (!passes.length) return <Empty>Aucune passe.</Empty>
  const R = 44
  return (
    <div className="sonar">
      <svg viewBox="-52 -52 104 104" role="img" aria-label="Sonar de passes">
        {[0.33, 0.66, 1].map((f) => <circle key={f} r={R * f} fill="none" stroke="var(--grid)" strokeWidth={0.4} />)}
        {bins.map((b, k) => {
          if (!b.n) return null
          const a0 = (k - 0.5) * (Math.PI / 6) + 0.03, a1 = (k + 0.5) * (Math.PI / 6) - 0.03, r = 4 + (R - 4) * (b.n / max)
          const p = (a: number, rr: number) => `${rr * Math.cos(a)},${rr * Math.sin(a)}`
          const rate = b.ok / b.n
          return <path key={k} d={`M ${p(a0, 4)} L ${p(a0, r)} A ${r} ${r} 0 0 1 ${p(a1, r)} L ${p(a1, 4)} A 4 4 0 0 0 ${p(a0, 4)} Z`}
            fill={color} fillOpacity={0.25 + 0.75 * rate} stroke={hov === k ? '#fff' : 'none'} strokeWidth={0.6}
            onMouseEnter={() => setHov(k)} onMouseLeave={() => setHov(null)} />
        })}
        <text x={47} y={-46} className="sonar-dir" textAnchor="end">attaque →</text>
      </svg>
      <p className="small">{hov != null && bins[hov].n
        ? <>{bins[hov].n} passes dans cette direction · {Math.round((bins[hov].ok / bins[hov].n) * 100)} % réussies · {fmt(bins[hov].len / bins[hov].n, 1)} m en moyenne</>
        : <span className="muted">Longueur = nombre de passes dans la direction · opacité = taux de réussite · survolez un secteur.</span>}</p>
    </div>
  )
}

export function PlayerDetail({ p, color }: { p: Any; color: string }) {
  const x = p.detail ?? {}
  const v = (n: Any, unit = '') => (n == null ? '—' : `${n}${unit}`)
  if (!p.enriched) return (
    <Card title="Profil détaillé" span={3}>
      <Empty>Données détaillées absentes pour ce match (pression, types de passes, duels aériens, fautes, gardien). Réimportez-le depuis « Données → Matchs StatsBomb » avec l'option « Réimporter les matchs déjà présents ».</Empty>
    </Card>)
  const groups: [string, [string, string | number][]][] = [
    ['Passe', [['xA (xG des tirs préparés)', fmt(x.xa, 2)], ['Passes sous pression', `${x.passes_under_pressure} (${v(x.pressure_pass_pct, ' %')} réussies)`],
      ['Au sol / basses / hautes', `${x.ground_passes} / ${x.low_passes} / ${x.high_passes}`], ['En profondeur', x.through_balls],
      ['Renversements', x.switches], ['Centres', `${x.crosses} (${v(x.crosses_pct, ' %')})`], ['Cut-backs', x.cut_backs], ['Coups de pied arrêtés', x.set_piece_passes]]],
    ['Conduite et pression', [['Conduites', x.carries], ['Conduites progressives', x.progressive_carries], ['Mètres gagnés vers le but', `${x.carry_progress_m} m`],
      ['Actions sous pression', x.actions_under_pressure]]],
    ['Duels et discipline', [['Duels aériens gagnés', `${x.aerials_won}/${x.aerials_won + x.aerials_lost} (${v(x.aerial_pct, ' %')})`],
      ['Fautes commises', x.fouls], ['Fautes subies', x.fouls_won], ['Cartons', x.cards?.length ? x.cards.join(', ') : 'aucun']]],
  ]
  if (x.gk_saves != null) groups.unshift(['Gardien', [['Arrêts', x.gk_saves], ['Buts encaissés', x.gk_conceded], ['Arrêts / tirs cadrés subis', v(x.gk_save_pct, ' %')],
    ['Ballons captés', x.gk_claims], ['Ballons repoussés des poings', x.gk_punches], ['Sorties (libéro, plongeons au pied)', x.gk_sweeper]]])
  return (
    <>
      <Card title="Profil détaillé du match" span={2} sub="Ce que le joueur a fait avec et sans ballon, issu des données détaillées de l'événement.">
        <div className="detail-groups">
          {groups.map(([g, items]) => (
            <div key={g}><h4>{g}</h4>
              <div className="kv-list">{items.map(([k, val]) => <div key={k}><span className="muted">{k}</span><b>{val}</b></div>)}</div>
            </div>))}
        </div>
      </Card>
      <Card title="Sonar de passes" sub="Dans quelles directions il passe, et avec quelle réussite."><PassSonar passes={p.passes.passes} color={color} /></Card>
    </>
  )
}
