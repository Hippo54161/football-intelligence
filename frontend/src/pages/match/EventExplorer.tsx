/* Action explorer: every located event of a match on a realistic pitch, with filters, a time window,
   match playback, hover cards and attacking-sequence highlighting (build-up to a shot). */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, fmt, type Any } from '../../api'
import { Card, Empty } from '../../ui'
import { DensityLayer, px, py, RealPitch } from '../../viz/RealPitch'

type Side = 'home' | 'away'
const TEAM: Record<Side, string> = { home: 'var(--cat-1)', away: 'var(--cat-2)' }
const GROUPS: Record<string, { label: string; types: string[] }> = {
  pass: { label: 'Passes', types: ['pass'] }, carry: { label: 'Conduites', types: ['carry'] }, dribble: { label: 'Dribbles', types: ['dribble'] },
  shot: { label: 'Tirs', types: ['shot'] }, def: { label: 'Récupérations & duels', types: ['tackle', 'interception', 'recovery', 'clearance', 'block'] },
  pressure: { label: 'Pressings', types: ['pressure'] }, loss: { label: 'Pertes', types: ['dispossessed', 'miscontrol'] },
}
const TYPE_FR: Record<string, string> = { pass: 'Passe', carry: 'Conduite', dribble: 'Dribble', shot: 'Tir', tackle: 'Tacle', interception: 'Interception',
  recovery: 'Récupération', clearance: 'Dégagement', block: 'Contre', pressure: 'Pressing', dispossessed: 'Dépossédé', miscontrol: 'Mauvais contrôle', ball_receipt: 'Réception', foul: 'Faute', foul_won: 'Faute subie', keeper: 'Gardien' }
const OUT_FR: Record<string, string> = { complete: 'réussie', incomplete: 'ratée', goal: 'but', saved: 'arrêté', off_target: 'non cadré', blocked: 'contré', won: 'gagné', lost: 'perdu' }
const clock = (t: number) => `${Math.floor(t / 60)}'${String(t % 60).padStart(2, '0')}`

export default function EventExplorer({ mid, home, away }: { mid: number; home: string; away: string }) {
  const [data, setData] = useState<Any | null>(null)
  const [team, setTeam] = useState<'both' | Side>('both')
  const [player, setPlayer] = useState<string>('')
  const [groups, setGroups] = useState<string[]>(['pass', 'shot'])
  const [outcome, setOutcome] = useState<'all' | 'ok' | 'fail'>('all')
  const [range, setRange] = useState<[number, number]>([0, 130])
  const [view, setView] = useState<'actions' | 'density'>('actions')
  const [hover, setHover] = useState<{ e: Any; x: number; y: number } | null>(null)
  const [chain, setChain] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(4)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => { api.get(`/matches/${mid}/events`).then(setData) }, [mid])
  const maxMin = useMemo(() => (data ? Math.max(90, ...data.events.map((e: Any) => e.minute + 1)) : 130), [data])
  useEffect(() => { setRange([0, maxMin]) }, [maxMin])

  // Playback: a 5-minute window slides forward through the match.
  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => {
      setRange(([, b]) => {
        const nb = b + speed / 10
        if (nb >= maxMin) { setPlaying(false); return [Math.max(0, maxMin - 5), maxMin] }
        return [Math.max(0, nb - 5), nb]
      })
    }, 100)
    return () => clearInterval(id)
  }, [playing, speed, maxMin])

  const players = useMemo(() => {
    if (!data) return [] as [string, Side][]
    const m = new Map<string, Side>()
    for (const e of data.events) if (e.player && (team === 'both' || e.team === team)) m.set(e.player, e.team)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [data, team])
  if (!data) return <Card span={3}><div className="loading">Chargement des actions…</div></Card>
  if (!data.events.length) return <Card span={3}><Empty>Aucune action localisée.</Empty></Card>

  const types = new Set(groups.flatMap((g) => GROUPS[g].types))
  const chainEvents = chain != null ? data.events.filter((e: Any) => e.chain === chain && e.x != null) : []
  const shown = chain != null ? chainEvents : data.events.filter((e: Any) =>
    types.has(e.type) && (team === 'both' || e.team === team) && (!player || e.player === player) &&
    (outcome === 'all' || (outcome === 'ok' ? e.ok === true : e.ok === false)) && e.minute >= range[0] && e.minute < range[1] && e.x != null)
  // home attacks right, away mirrored so both teams share one pitch
  const P = (e: Any, end = false) => {
    const x = end ? e.end_x : e.x, y = end ? e.end_y : e.y
    return e.team === 'home' ? [px(x), py(y)] : [px(100 - x), py(100 - y)]
  }
  const chainInfo = chain != null ? data.chains.find((c: Any) => c.id === chain) : null
  const shotChains = data.chains.filter((c: Any) => c.shot).sort((a: Any, b: Any) => b.xg - a.xg)
  const onHover = (e: Any) => (ev: React.MouseEvent) => {
    const r = wrap.current!.getBoundingClientRect()
    setHover({ e, x: ev.clientX - r.left, y: ev.clientY - r.top })
  }
  const pts: [number, number][] = shown.map((e: Any) => (e.team === 'home' ? [e.x, e.y] : [100 - e.x, 100 - e.y]))

  return (
    <>
      <Card title="Explorateur d'actions" span={2}>
        <div className="xp-filters">
          <div className="chips">
            {(['both', 'home', 'away'] as const).map((t) => <button key={t} className={`chip ${team === t ? 'on' : ''}`} onClick={() => { setTeam(t); setPlayer(''); setChain(null) }}>
              {t !== 'both' && <i className="sw" style={{ background: TEAM[t] }} />}{t === 'both' ? 'Les deux équipes' : t === 'home' ? home : away}</button>)}
            <select className="sm" value={player} onChange={(e) => { setPlayer(e.target.value); setChain(null) }}>
              <option value="">Tous les joueurs</option>
              {players.map(([n, s]) => <option key={n} value={n}>{n} ({s === 'home' ? home : away})</option>)}
            </select>
          </div>
          <div className="chips">
            {Object.entries(GROUPS).map(([k, g]) => <button key={k} className={`chip ${groups.includes(k) ? 'on' : ''}`}
              onClick={() => { setChain(null); setGroups(groups.includes(k) ? groups.filter((x) => x !== k) : [...groups, k]) }}>{g.label}</button>)}
            <select className="sm" value={outcome} onChange={(e) => setOutcome(e.target.value as 'all' | 'ok' | 'fail')}>
              <option value="all">Réussies et ratées</option><option value="ok">Réussies seulement</option><option value="fail">Ratées seulement</option>
            </select>
            <select className="sm" value={view} onChange={(e) => setView(e.target.value as 'actions' | 'density')}>
              <option value="actions">Actions</option><option value="density">Densité (heatmap)</option>
            </select>
          </div>
          <div className="xp-time">
            <button className="btn sm" onClick={() => { if (!playing && range[1] >= maxMin) setRange([0, 5]); setPlaying(!playing); setChain(null) }}>{playing ? '❚❚ Pause' : '▶ Rejouer le match'}</button>
            <select className="sm" value={speed} onChange={(e) => setSpeed(+e.target.value)} title="Vitesse de lecture">
              <option value={2}>×12</option><option value={4}>×24</option><option value={8}>×48</option>
            </select>
            <label className="small">de <input type="range" min={0} max={maxMin} value={range[0]} onChange={(e) => setRange([Math.min(+e.target.value, range[1] - 1), range[1]])} /> {Math.floor(range[0])}'</label>
            <label className="small">à <input type="range" min={1} max={maxMin} value={range[1]} onChange={(e) => setRange([range[0], Math.max(+e.target.value, range[0] + 1)])} /> {Math.floor(range[1])}'</label>
            <button className="chip" onClick={() => { setRange([0, maxMin]); setPlaying(false) }}>Tout le match</button>
          </div>
        </div>
        <div ref={wrap} className="xp-stage" onMouseLeave={() => setHover(null)}>
          <RealPitch title="Explorateur d'actions">
            <defs>
              <marker id="xp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="3.2" markerHeight="3.2" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke" /></marker>
            </defs>
            {view === 'density' ? <DensityLayer points={pts} /> : shown.map((e: Any, i: number) => {
              const [x, y] = P(e)
              const col = TEAM[e.team as Side]
              const dim = hover && hover.e.id !== e.id ? 0.55 : 1
              const h = { onMouseMove: onHover(e), onClick: () => setChain(e.chain ?? null), className: 'hit' }
              if ((e.type === 'pass' || e.type === 'carry') && e.end_x != null) {
                const [ex, ey] = P(e, true)
                const fail = e.ok === false
                return (
                  <g key={e.id} opacity={dim} {...h}>
                    <line x1={x} y1={y} x2={ex} y2={ey} stroke={fail ? '#ff5a5f' : e.key ? 'var(--series-1)' : col} strokeWidth={e.key ? 0.55 : 0.32}
                      strokeDasharray={e.type === 'carry' ? '0.6 0.6' : fail ? '1.2 0.7' : undefined} markerEnd="url(#xp-arrow)" strokeOpacity={0.9} />
                    <line x1={x} y1={y} x2={ex} y2={ey} stroke="transparent" strokeWidth={2} />
                    {chain != null && <text x={x} y={y - 1.2} className="xp-step">{i + 1}</text>}
                  </g>)
              }
              if (e.type === 'shot') {
                const r = 0.9 + 3.6 * Math.sqrt(e.xg ?? 0.05)
                return (
                  <g key={e.id} opacity={dim} {...h}>
                    <circle cx={x} cy={y} r={r} fill={e.outcome === 'goal' ? col : 'rgba(0,0,0,.35)'} stroke={e.outcome === 'goal' ? '#fff' : col} strokeWidth={0.45} />
                    {chain != null && <text x={x} y={y - r - 0.6} className="xp-step">{i + 1}</text>}
                  </g>)
              }
              return (
                <g key={e.id} opacity={dim} {...h}>
                  {e.type === 'pressure'
                    ? <circle cx={x} cy={y} r={0.9} fill="none" stroke={col} strokeWidth={0.35} />
                    : <rect x={x - 0.7} y={y - 0.7} width={1.4} height={1.4} transform={`rotate(45 ${x} ${y})`} fill={e.ok === false ? 'none' : col} stroke={col} strokeWidth={0.3} />}
                  <circle cx={x} cy={y} r={1.6} fill="transparent" />
                  {chain != null && <text x={x} y={y - 1.4} className="xp-step">{i + 1}</text>}
                </g>)
            })}
          </RealPitch>
          {hover && (
            <div className="xp-tip" style={{ left: Math.min(hover.x + 14, (wrap.current?.clientWidth ?? 400) - 230), top: hover.y + 14 }}>
              <b>{clock(hover.e.t)}</b> · <span style={{ color: TEAM[hover.e.team as Side] }}>{hover.e.team === 'home' ? home : away}</span>
              <div><b>{hover.e.player ?? '—'}</b></div>
              <div>{TYPE_FR[hover.e.type] ?? hover.e.type}{hover.e.outcome ? ` · ${OUT_FR[hover.e.outcome] ?? hover.e.outcome}` : ''}{hover.e.key ? ' · passe clé' : ''}</div>
              {hover.e.xg != null && <div>xG {fmt(hover.e.xg, 2)}</div>}
              {hover.e.chain != null && chain == null && <div className="muted">clic : voir la séquence</div>}
            </div>)}
        </div>
        <div className="legend-row small">
          <span><i className="sw" style={{ background: TEAM.home }} />{home} → attaque à droite</span>
          <span><i className="sw" style={{ background: TEAM.away }} />{away} ← attaque à gauche</span>
          <span><i className="sw" style={{ background: '#ff5a5f' }} />passe ratée (tirets)</span>
          <span><i className="sw" style={{ background: 'var(--series-1)' }} />passe clé</span>
          <span className="muted">{shown.length} action(s) · Ctrl + molette ou boutons pour zoomer · 3D pour la vue inclinée</span>
        </div>
      </Card>
      <Card title={chainInfo ? `Séquence n°${chainInfo.id}` : 'Séquences qui finissent par un tir'}>
        {chainInfo ? (
          <>
            <p className="small"><span style={{ color: TEAM[chainInfo.team as Side] }}>●</span> {chainInfo.team === 'home' ? home : away} · {clock(chainInfo.start)} → {clock(chainInfo.end)} ({chainInfo.end - chainInfo.start} s)
              · {chainInfo.passes} passe(s) · {chainInfo.shot ? `tir, xG ${fmt(chainInfo.xg, 2)}` : 'sans tir'}{chainInfo.goal ? ' · BUT' : ''}</p>
            <ol className="xp-steps">{chainEvents.map((e: Any) => (
              <li key={e.id}><b>{clock(e.t)}</b> {e.player ?? '—'} — {TYPE_FR[e.type] ?? e.type}{e.outcome ? ` (${OUT_FR[e.outcome] ?? e.outcome})` : ''}{e.xg != null ? `, xG ${fmt(e.xg, 2)}` : ''}</li>))}</ol>
            <button className="btn ghost sm" onClick={() => setChain(null)}>← Retour à toutes les actions</button>
          </>
        ) : (
          <div className="coded-list">
            {shotChains.slice(0, 40).map((c: Any) => (
              <div key={c.id} className={`shot-row${c.goal ? ' goal' : ''}`} onClick={() => setChain(c.id)}>
                <i className="sw" style={{ background: TEAM[c.team as Side] }} />
                <span className="small">{clock(c.start)}</span>
                <span className="small">{c.passes} passe(s), {c.end - c.start} s</span>
                <span className="small">{fmt(c.xg, 2)}</span>
                <span className={`small ${c.goal ? 'good-t' : 'muted'}`}>{c.goal ? 'But' : 'Tir'}</span>
              </div>))}
          </div>)}
        <p className="small muted">{data.method}</p>
      </Card>
    </>
  )
}
