/* Manual video coding: watch a YouTube link (official embedded player) or a stored video, code actions
   on a pitch, publish them as real located events + player match statistics. */
import { useEffect, useRef, useState, type MouseEvent, type MutableRefObject } from 'react'
import { api, fmt, type Any } from '../api'
import { videoUrl } from '../engine'
import { mx, my, Pitch } from '../pitch'
import { Card, Empty } from '../ui'
import { checks, KEY_HELP, KEYMAP, liveStats, matchMinute, parseRoster, shotsXg, type XgModel } from '../analyst/coding-assist'

type Side = 'home' | 'away'
type Player = { name: string; number: number | null; position: string | null; starter: boolean; in_min: number | null; out_min: number | null }
type Coding = { video: Any; action_types: Record<string, string>; setup: Any; roster: Record<Side, Player[]>; actions: Any[]; published: Any }
/** One interface over the YouTube player and a native <video>. */
type Clock = { now: () => number; seek: (t: number) => void; playing: () => boolean; play: () => void; pause: () => void }

const OUTCOMES: Record<string, { v: string; label: string }[]> = {
  pass: [{ v: 'complete', label: 'réussie' }, { v: 'incomplete', label: 'ratée' }],
  shot: [{ v: 'goal', label: 'but' }, { v: 'on_target', label: 'cadré' }, { v: 'off_target', label: 'non cadré' }, { v: 'blocked', label: 'contré' }],
  dribble: [{ v: 'won', label: 'réussi' }, { v: 'lost', label: 'raté' }],
  tackle: [{ v: 'won', label: 'gagné' }, { v: 'lost', label: 'perdu' }],
  interception: [{ v: 'won', label: 'gagnée' }, { v: 'lost', label: 'perdue' }],
}
const STAT_LABELS: Record<string, string> = {
  'Passes Attempted': 'passes tentées', 'Passes Completed': 'passes réussies', KP: 'passes clés', Ast: 'passes décisives',
  PrgP: 'passes progressives', 'Crosses Attempted': 'centres tentés', 'Crosses Completed': 'centres réussis', Sh: 'tirs',
  SoT: 'tirs cadrés', Gls: 'buts', PK: 'penalties marqués', PrgC: 'conduites progressives', 'Dribbles Attempted': 'dribbles tentés',
  'Dribbles Completed': 'dribbles réussis', Tackles: 'tacles', 'Tackles Won': 'tacles gagnés', Int: 'interceptions',
  Recoveries: 'récupérations', Pressures: 'pressings', Blocks: 'contres',
}
const NEEDS_END = new Set(['pass', 'carry'])
const POSITIONS = ['GK', 'RB', 'CB', 'LB', 'RWB', 'LWB', 'DM', 'CM', 'AM', 'RM', 'LM', 'RW', 'LW', 'ST']
const hhmmss = (s: number) => `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const now10 = (clock: MutableRefObject<Clock | null>) => Math.round((clock.current?.now() ?? 0) * 10) / 10

/** Public title of a YouTube video through YouTube's own oEmbed endpoint (no key, no download). */
async function youtubeTitle(url: string): Promise<string | null> {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(4000) })
    return r.ok ? ((await r.json()).title ?? null) : null
  } catch { return null }
}

declare global { interface Window { YT?: Any; onYouTubeIframeAPIReady?: () => void } }
function loadYouTubeApi(): Promise<Any> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  return new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT) }
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.appendChild(s)
    }
  })
}

export default function VideoCoding() {
  const [videos, setVideos] = useState<Any[]>([])
  const [vid, setVid] = useState<number | null>(null)
  const [link, setLink] = useState('')
  const [err, setErr] = useState('')
  const load = () => api.get('/videos').then((v: Any[]) => setVideos(v))
  useEffect(() => { load() }, [])

  const addLink = async () => {
    setErr('')
    try {
      const url = link.trim()
      const title = /youtu/.test(url) ? await youtubeTitle(url) : null
      const v = await api.post('/videos/link', { url, title })
      setLink(''); await load(); setVid(v.id)
    } catch (e) { setErr(String(e)) }
  }
  return (
    <div className="grid">
      <Card title="Codage vidéo" span={3}>
        <p className="small muted">Collez un lien YouTube ou choisissez une vidéo importée. La vidéo est lue avec le lecteur officiel ; vous codez chaque action (joueur, type, position) pendant la lecture. Une fois publiées, les actions deviennent de vrais événements localisés : heatmaps, cartes de passes et de tirs, notes, AI Football Analyst.</p>
        <div className="form-row">
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" style={{ flex: '3 1 260px' }} />
          <button className="btn" disabled={!link.trim()} onClick={addLink}>Ajouter le lien</button>
          <select value={vid ?? ''} onChange={(e) => setVid(e.target.value ? +e.target.value : null)}>
            <option value="">Choisir une vidéo…</option>
            {videos.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
        </div>
        {err && <div className="error">{err}</div>}
      </Card>
      {vid ? <CodingWorkspace key={vid} vid={vid} /> : null}
    </div>
  )
}

function CodingWorkspace({ vid }: { vid: number }) {
  const [c, setC] = useState<Coding | null>(null)
  const [step, setStep] = useState<'match' | 'roster' | 'code'>('match')
  const [msg, setMsg] = useState('')
  const clock = useRef<Clock | null>(null)
  const [title, setTitle] = useState<string | null>(null)
  useEffect(() => {
    if (c?.video.youtube_id && /^https?:/.test(c.video.title)) youtubeTitle(c.video.url).then(setTitle)
  }, [c?.video.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const reload = () => api.get(`/videos/${vid}/coding`).then((d: Coding) => {
    setC(d)
    if (d.setup && d.roster.home.length + d.roster.away.length) setStep((s) => (s === 'match' ? 'code' : s))
  })
  useEffect(() => { reload() }, [vid]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return <Card span={3}><div className="loading">…</div></Card>

  return (
    <>
      <Card title={title ?? c.video.title} span={2}>
        <VideoPlayer c={c} clockRef={clock} />
        {c.video.youtube_id && <p className="small muted">Lecture par le lecteur YouTube intégré, conformément aux conditions de YouTube : la vidéo n'est ni téléchargée ni copiée.</p>}
      </Card>
      <Card title="Étapes">
        <div className="chips">
          {(['match', 'roster', 'code'] as const).map((s, i) => (
            <button key={s} className={`chip ${step === s ? 'on' : ''}`} onClick={() => setStep(s)} disabled={s !== 'match' && !c.setup}>
              {i + 1}. {s === 'match' ? 'Match' : s === 'roster' ? 'Effectifs' : 'Codage'}</button>))}
        </div>
        <ul className="limits">
          <li>Match : {c.setup ? `${c.setup.home} – ${c.setup.away}, ${c.setup.date}` : 'à renseigner'}</li>
          <li>Coup d'envoi 1re MT : {c.setup?.kickoff1_s != null ? hhmmss(c.setup.kickoff1_s) : 'non marqué'} · 2e MT : {c.setup?.kickoff2_s != null ? hhmmss(c.setup.kickoff2_s) : 'non marqué'}</li>
          <li>Effectifs : {c.roster.home.length} + {c.roster.away.length} joueur(s)</li>
          <li>Actions codées : {c.actions.length}</li>
          <li>Publication : {c.published ? `${c.published.actions} action(s) publiée(s) le ${String(c.published.at).slice(0, 10)}` : 'aucune'}</li>
        </ul>
        <Publish vid={vid} c={c} onDone={reload} setMsg={setMsg} />
        {msg && <p className="small">{msg}</p>}
      </Card>
      {step === 'match' && <SetupForm vid={vid} c={c} clock={clock} onSaved={() => { reload(); setStep('roster') }} />}
      {step === 'roster' && c.setup && <RosterForm vid={vid} c={c} onSaved={() => { reload(); setStep('code') }} />}
      {step === 'code' && c.setup && <CodePanel vid={vid} c={c} clock={clock} onChange={reload} />}
    </>
  )
}

function VideoPlayer({ c, clockRef }: { c: Coding; clockRef: MutableRefObject<Clock | null> }) {
  const host = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [fail, setFail] = useState('')
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    if (c.video.youtube_id || !c.video.has_file) return
    let url: string | null = null
    videoUrl(c.video.id).then((u) => { url = u; setSrc(u); if (!u) setFail('Fichier vidéo introuvable dans le stockage.') })
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [c.video.id, c.video.youtube_id, c.video.has_file])
  useEffect(() => {
    if (!c.video.youtube_id) {
      clockRef.current = {
        now: () => video.current?.currentTime ?? 0, seek: (t) => { if (video.current) video.current.currentTime = t },
        playing: () => !!video.current && !video.current.paused, play: () => { video.current?.play() }, pause: () => video.current?.pause(),
      }
      return
    }
    let player: Any = null
    let alive = true
    loadYouTubeApi().then((YT) => {
      if (!alive || !host.current) return
      const el = document.createElement('div'); host.current.innerHTML = ''; host.current.appendChild(el)
      player = new YT.Player(el, {
        videoId: c.video.youtube_id, host: 'https://www.youtube-nocookie.com', width: '100%', height: '100%',
        playerVars: { rel: 0, playsinline: 1 },
        events: { onError: (e: Any) => setFail(e.data === 101 || e.data === 150
          ? 'Le propriétaire de cette vidéo interdit sa lecture hors de YouTube : ouvrez-la dans un autre onglet et codez en reportant le temps affiché.'
          : `Erreur du lecteur YouTube (${e.data}).`) },
      })
      clockRef.current = {
        now: () => player?.getCurrentTime?.() ?? 0, seek: (t) => player?.seekTo?.(t, true),
        playing: () => player?.getPlayerState?.() === 1, play: () => player?.playVideo?.(), pause: () => player?.pauseVideo?.(),
      }
    }).catch(() => setFail('Lecteur YouTube indisponible (connexion ?).'))
    return () => { alive = false; player?.destroy?.() }
  }, [c.video.youtube_id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!c.video.youtube_id && !c.video.has_file) return <Empty>Lien non lisible dans l'application : seuls les liens YouTube et les fichiers importés le sont.</Empty>
  return (
    <>
      {c.video.youtube_id ? <div className="yt" ref={host} /> : <video ref={video} src={src ?? undefined} controls className="yt" />}
      {fail && <div className="error small">{fail}</div>}
    </>
  )
}

function SetupForm({ vid, c, clock, onSaved }: { vid: number; c: Coding; clock: MutableRefObject<Clock | null>; onSaved: () => void }) {
  const [f, setF] = useState<Any>(c.setup ?? { home: '', away: '', date: '', competition: '', season: '', home_score: null, away_score: null,
    kickoff1_s: null, kickoff2_s: null, scope: 'targeted', home_formation: '', away_formation: '' })
  const [err, setErr] = useState('')
  const set = (k: string, num = false) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF({ ...f, [k]: num ? (e.target.value === '' ? null : +e.target.value) : e.target.value })
  const save = async () => {
    setErr('')
    try { await api.put(`/videos/${vid}/coding/setup`, f); onSaved() } catch (e) { setErr(String(e)) }
  }
  return (
    <Card title="1. Le match" span={3}>
      <div className="form-row">
        <input placeholder="Équipe à domicile" value={f.home} onChange={set('home')} />
        <input placeholder="Équipe à l'extérieur" value={f.away} onChange={set('away')} />
        <input type="date" value={f.date} onChange={set('date')} title="Date du match" />
        <input placeholder="Compétition" value={f.competition ?? ''} onChange={set('competition')} />
        <input placeholder="Saison ex. 2024-2025" value={f.season ?? ''} onChange={set('season')} />
      </div>
      <div className="form-row">
        <input type="number" min={0} placeholder="Buts domicile (si connu)" value={f.home_score ?? ''} onChange={set('home_score', true)} />
        <input type="number" min={0} placeholder="Buts extérieur (si connu)" value={f.away_score ?? ''} onChange={set('away_score', true)} />
        <input placeholder="Système domicile ex. 4-3-3" value={f.home_formation ?? ''} onChange={set('home_formation')} />
        <input placeholder="Système extérieur" value={f.away_formation ?? ''} onChange={set('away_formation')} />
      </div>
      <div className="form-row">
        <button className="btn ghost" onClick={() => setF({ ...f, kickoff1_s: now10(clock) })}>Coup d'envoi 1re MT = maintenant {f.kickoff1_s != null ? `(${hhmmss(f.kickoff1_s)})` : ''}</button>
        <button className="btn ghost" onClick={() => setF({ ...f, kickoff2_s: now10(clock) })}>Coup d'envoi 2e MT = maintenant {f.kickoff2_s != null ? `(${hhmmss(f.kickoff2_s)})` : ''}</button>
        <select value={f.scope} onChange={set('scope')}>
          <option value="targeted">Codage ciblé (certains joueurs ou actions)</option>
          <option value="complete">Codage complet (toutes les actions des types codés)</option>
        </select>
      </div>
      <p className="small muted">Placez la vidéo sur le coup d'envoi puis cliquez sur le bouton : le temps vidéo est converti en minute de match. En codage ciblé, seules les statistiques des joueurs codés sont publiées (pas de totaux d'équipe, qui seraient incomplets).</p>
      {err && <div className="error">{err}</div>}
      <button className="btn" disabled={!f.home || !f.away || !f.date} onClick={save}>Enregistrer et passer aux effectifs</button>
    </Card>
  )
}

function RosterForm({ vid, c, onSaved }: { vid: number; c: Coding; onSaved: () => void }) {
  const [r, setR] = useState<Record<Side, Player[]>>(c.roster)
  const [err, setErr] = useState('')
  const empty: Player = { name: '', number: null, position: '', starter: true, in_min: null, out_min: null }
  const upd = (side: Side, i: number, patch: Partial<Player>) => setR({ ...r, [side]: r[side].map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  const num = (v: string) => (v === '' ? null : +v)
  const [paste, setPaste] = useState<Record<Side, string>>({ home: '', away: '' })
  const [pasteMsg, setPasteMsg] = useState<Record<Side, string>>({ home: '', away: '' })
  const addPasted = (side: Side) => {
    const { players, errors } = parseRoster(paste[side])
    const byName = new Map(players.map((p) => [p.name.toLowerCase(), p]))
    let completed = 0
    // Existing players keep what was entered; empty fields are filled from the pasted line.
    const merged = r[side].filter((p) => p.name.trim()).map((p) => {
      const q = byName.get(p.name.toLowerCase())
      if (!q) return p
      byName.delete(p.name.toLowerCase()); completed++
      return { ...p, number: p.number ?? q.number, position: p.position || q.position, in_min: p.in_min ?? q.in_min, out_min: p.out_min ?? q.out_min }
    })
    const fresh = [...byName.values()]
    setR({ ...r, [side]: [...merged, ...fresh] })
    setPaste({ ...paste, [side]: '' })
    setPasteMsg({ ...pasteMsg, [side]: `${fresh.length} joueur(s) ajouté(s)${completed ? `, ${completed} déjà présent(s) complété(s)` : ''}.${errors.length ? ' ' + errors.join(' ') : ''}` })
  }
  const save = async () => {
    setErr('')
    const clean = { home: r.home.filter((p) => p.name.trim()), away: r.away.filter((p) => p.name.trim()) }
    try { await api.put(`/videos/${vid}/coding/roster`, clean); onSaved() } catch (e) { setErr(String(e)) }
  }
  return (
    <Card title="2. Effectifs" span={3}>
      <p className="small muted">Ajoutez au moins les joueurs que vous allez coder. Titulaire, entrée et sortie servent à calculer les minutes jouées (statistiques par 90 minutes).</p>
      <div className="roster-cols">
        {(['home', 'away'] as Side[]).map((side) => (
          <div key={side}>
            <h4>{side === 'home' ? c.setup.home : c.setup.away}</h4>
            {r[side].map((p, i) => (
              <div key={i} className="roster-row">
                <input placeholder="Nom" value={p.name} onChange={(e) => upd(side, i, { name: e.target.value })} />
                <input type="number" placeholder="N°" value={p.number ?? ''} onChange={(e) => upd(side, i, { number: num(e.target.value) })} />
                <select value={p.position ?? ''} onChange={(e) => upd(side, i, { position: e.target.value })}>
                  <option value="">Poste</option>{POSITIONS.map((x) => <option key={x}>{x}</option>)}
                </select>
                <label className="small"><input type="checkbox" checked={p.starter} onChange={(e) => upd(side, i, { starter: e.target.checked })} /> titulaire</label>
                {!p.starter && <input type="number" placeholder="Entrée (min)" value={p.in_min ?? ''} onChange={(e) => upd(side, i, { in_min: num(e.target.value) })} />}
                <input type="number" placeholder="Sortie (min)" value={p.out_min ?? ''} onChange={(e) => upd(side, i, { out_min: num(e.target.value) })} />
                <button className="btn ghost sm" onClick={() => setR({ ...r, [side]: r[side].filter((_, j) => j !== i) })} title="Retirer">✕</button>
              </div>))}
            <button className="chip" onClick={() => setR({ ...r, [side]: [...r[side], { ...empty }] })}>+ joueur</button>
            <details className="paste" open={!r[side].length}>
              <summary className="small">Coller une liste (une ligne par joueur)</summary>
              <textarea rows={6} value={paste[side]} onChange={(e) => setPaste({ ...paste, [side]: e.target.value })}
                placeholder={'31 Ederson GK\n9 Erling Haaland ST 85\n10 Jack Grealish LW R 70'} />
              <p className="small muted">Format : numéro, nom, poste (GK, CB, CM, ST… ou DC, MC, BU…), « R » pour un remplaçant, puis minute d'entrée et de sortie.</p>
              <button className="btn ghost sm" disabled={!paste[side].trim()} onClick={() => addPasted(side)}>Ajouter la liste</button>
              {pasteMsg[side] && <p className="small">{pasteMsg[side]}</p>}
            </details>
          </div>))}
      </div>
      {err && <div className="error">{err}</div>}
      <button className="btn" onClick={save} style={{ marginTop: 12 }}>Enregistrer et commencer le codage</button>
    </Card>
  )
}


function CodePanel({ vid, c, clock, onChange }: { vid: number; c: Coding; clock: MutableRefObject<Clock | null>; onChange: () => void }) {
  const [team, setTeam] = useState<Side>('home')
  const [player, setPlayer] = useState('')
  const [type, setType] = useState('')
  const [outcome, setOutcome] = useState('')
  const [t, setT] = useState<number | null>(null)
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)
  const [opts, setOpts] = useState<Any>({ key_pass: false, assist: false, body_part: 'right_foot', situation: 'open_play' })
  const [err, setErr] = useState('')
  const [digits, setDigits] = useState('')
  const [autoPause, setAutoPause] = useState(true)
  const [lastId, setLastId] = useState<string | null>(null)
  const resume = useRef(false)
  const digitsRef = useRef('')
  const typeRef = useRef('')
  const outcomeRef = useRef('')
  const setDigitsBoth = (d: string) => { digitsRef.current = d; setDigits(d) }
  const roster = c.roster[team]
  const teamName = team === 'home' ? c.setup.home : c.setup.away
  const stats = liveStats(c.actions)
  const issues = checks(c.actions, c.roster, c.setup)
  const [xgModel, setXgModel] = useState<XgModel | null>(null)
  useEffect(() => { api.get('/xg/model').then(setXgModel).catch(() => setXgModel(null)) }, [])

  const chooseType = (k: string) => {
    typeRef.current = k; outcomeRef.current = OUTCOMES[k]?.[0]?.v ?? ''
    setType(k); setOutcome(outcomeRef.current); setStart(null); setT(now10(clock)); setErr('')
    if (autoPause && clock.current?.playing()) { resume.current = true; clock.current.pause() }
  }
  const reset = (andResume = false) => {
    typeRef.current = ''; setType(''); setStart(null); setT(null); setOpts((o: Any) => ({ ...o, key_pass: false, assist: false }))
    if (andResume && resume.current) clock.current?.play()
    resume.current = false
  }
  const pickByNumber = (n: number) => {
    const p = roster.find((r) => r.number === n)
    if (p) { setPlayer(p.name); setErr('') } else setErr(`Aucun joueur n°${n} chez ${teamName}.`)
  }
  const removeLast = async () => {
    const id = lastId ?? c.actions.at(-1)?.id
    if (!id) return
    await api.del(`/videos/${vid}/coding/actions/${id}`); setLastId(null); onChange()
  }

  // Keyboard shortcuts (ignored while typing in a field).
  const state = useRef({ team })
  state.current = { team }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return
      const st = state.current
      const k = e.key.toLowerCase()
      if (e.key === ' ') { e.preventDefault(); if (clock.current?.playing()) clock.current.pause(); else clock.current?.play(); return }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault(); const d = (e.shiftKey ? 10 : 2) * (e.key === 'ArrowLeft' ? -1 : 1)
        clock.current?.seek(Math.max(0, (clock.current?.now() ?? 0) + d)); return
      }
      if (/^[0-9]$/.test(e.key)) { setDigitsBoth((digitsRef.current + e.key).slice(-2)); return }
      if (e.key === 'Enter' && digitsRef.current) { pickByNumber(+digitsRef.current); setDigitsBoth(''); return }
      if (e.key === 'Tab') { e.preventDefault(); setTeam(st.team === 'home' ? 'away' : 'home'); setPlayer(''); setDigitsBoth(''); return }
      if (e.key === 'Escape') { reset(true); setDigitsBoth(''); return }
      if (k === 'o' && typeRef.current && OUTCOMES[typeRef.current]) {
        const list = OUTCOMES[typeRef.current]; const i = list.findIndex((o) => o.v === outcomeRef.current)
        outcomeRef.current = list[(i + 1) % list.length].v; setOutcome(outcomeRef.current); return
      }
      if (k === 'z') { removeLast(); return }
      if (KEYMAP[k] && !e.ctrlKey && !e.metaKey && !e.altKey) chooseType(KEYMAP[k])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // re-bound each render: handlers read the latest roster and options

  const click = async (e: MouseEvent<SVGRectElement>) => {
    if (!type || !player) { setErr('Choisissez un joueur et un type d\'action, puis cliquez sur le terrain.'); return }
    const svg = e.currentTarget.ownerSVGElement
    const ctm = svg?.getScreenCTM()
    if (!svg || !ctm) return
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY
    const p = pt.matrixTransform(ctm.inverse())
    const x = Math.min(100, Math.max(0, (p.x / 105) * 100)), y = Math.min(100, Math.max(0, (p.y / 68) * 100))
    if (NEEDS_END.has(type) && !start) { setStart({ x, y }); return }
    const body: Any = { t: t ?? now10(clock), team, player, type, outcome: outcome || null, ...(start ? { x: start.x, y: start.y, end_x: x, end_y: y } : { x, y }) }
    if (type === 'pass') Object.assign(body, { key_pass: opts.key_pass, assist: opts.assist })
    if (type === 'shot') Object.assign(body, { body_part: opts.body_part, situation: opts.situation })
    setErr('')
    try { const a = await api.post(`/videos/${vid}/coding/actions`, body); setLastId(a.id); reset(true); onChange() } catch (er) { setErr(String(er)) }
  }
  const mine = c.actions.filter((a) => a.team === team)
  const minute = t != null ? matchMinute(t, c.setup) : null
  return (
    <>
      <Card title="3. Codage" span={2}>
        <div className="chips" style={{ alignItems: 'center' }}>
          {(['home', 'away'] as Side[]).map((s) => <button key={s} className={`chip ${team === s ? 'on' : ''}`} onClick={() => { setTeam(s); setPlayer('') }}>{s === 'home' ? c.setup.home : c.setup.away}</button>)}
          <label className="small"><input type="checkbox" checked={autoPause} onChange={(e) => setAutoPause(e.target.checked)} /> pause automatique pendant la saisie</label>
          {digits && <span className="badge">n° {digits} + Entrée</span>}
        </div>
        <div className="chips" style={{ marginTop: 8 }}>
          {roster.length ? roster.map((p) => <button key={p.name} className={`chip ${player === p.name ? 'on' : ''}`} onClick={() => setPlayer(p.name)}>{p.number != null ? `${p.number} · ` : ''}{p.name}</button>)
            : <span className="small muted">Aucun joueur dans cet effectif (étape 2).</span>}
        </div>
        <div className="chips" style={{ marginTop: 8 }}>
          {Object.entries(c.action_types).map(([k, v]) => {
            const key = Object.entries(KEYMAP).find(([, tp]) => tp === k)?.[0]
            return <button key={k} className={`chip ${type === k ? 'on' : ''}`} onClick={() => chooseType(k)}>{v}{key ? <kbd>{key.toUpperCase()}</kbd> : null}</button>
          })}
        </div>
        {type && (
          <div className="chips" style={{ marginTop: 8, alignItems: 'center' }}>
            {(OUTCOMES[type] ?? []).map((o) => <button key={o.v} className={`chip ${outcome === o.v ? 'on' : ''}`} onClick={() => { outcomeRef.current = o.v; setOutcome(o.v) }}>{o.label}</button>)}
            {type === 'pass' && <>
              <label className="small"><input type="checkbox" checked={opts.key_pass} onChange={(e) => setOpts({ ...opts, key_pass: e.target.checked })} /> passe clé</label>
              <label className="small"><input type="checkbox" checked={opts.assist} onChange={(e) => setOpts({ ...opts, assist: e.target.checked })} /> passe décisive</label></>}
            {type === 'shot' && <>
              <select className="sm" value={opts.body_part} onChange={(e) => setOpts({ ...opts, body_part: e.target.value })}>
                <option value="right_foot">pied droit</option><option value="left_foot">pied gauche</option><option value="head">tête</option><option value="other">autre</option></select>
              <select className="sm" value={opts.situation} onChange={(e) => setOpts({ ...opts, situation: e.target.value })}>
                <option value="open_play">jeu ouvert</option><option value="penalty">penalty</option><option value="free_kick">coup franc</option><option value="corner">corner</option></select></>}
            <span className="small muted">moment : {t != null ? `${hhmmss(t)} (${minute?.minute}e min, ${minute?.period === 1 ? '1re' : '2e'} MT)` : '—'}</span>
            <button className="chip" onClick={() => reset(true)}>annuler (Échap)</button>
          </div>)}
        <p className="small">
          {!player ? 'Choisissez un joueur (clic ou numéro de maillot + Entrée).' : !type ? 'Au moment de l\'action, choisissez son type (clic ou touche) : le temps vidéo est relevé et la vidéo se met en pause.'
            : NEEDS_END.has(type) && !start ? 'Cliquez le point de départ sur le terrain.' : NEEDS_END.has(type) ? 'Cliquez le point d\'arrivée.' : 'Cliquez l\'endroit de l\'action sur le terrain.'}
          {' '}<span className="muted">Terrain orienté avec {teamName} attaquant vers la droite.</span>
        </p>
        <Pitch title={`Codage ${teamName}`}>
          {mine.map((a) => (
            <g key={a.id} opacity={0.55}>
              {a.end_x != null && <line x1={mx(a.x)} y1={my(a.y)} x2={mx(a.end_x)} y2={my(a.end_y)} stroke="var(--series-1)" strokeWidth={0.35} />}
              <circle cx={mx(a.x)} cy={my(a.y)} r={0.9} fill={a.type === 'shot' ? 'var(--accent)' : 'var(--series-1)'} />
            </g>))}
          {start && <circle cx={mx(start.x)} cy={my(start.y)} r={1.3} fill="var(--accent)" />}
          <rect x={0} y={0} width={105} height={68} fill="transparent" style={{ cursor: type && player ? 'crosshair' : 'default' }} onClick={click} />
        </Pitch>
        {err && <div className="error">{err}</div>}
        <details className="small"><summary>Raccourcis clavier</summary>
          <table className="tbl"><tbody>{KEY_HELP.map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}</tbody></table>
        </details>
      </Card>
      <Card title={`Actions codées (${c.actions.length})`}>
        {!c.actions.length ? <Empty>Aucune action.</Empty> : (
          <div className="coded-list">
            {[...c.actions].reverse().map((a) => (
              <div key={a.id} className="coded">
                <button className="chip" onClick={() => clock.current?.seek(Math.max(0, a.t - 3))} title="Revoir ce moment">▶ {hhmmss(a.t)}</button>
                <span className="small"><b>{a.player}</b> · {c.action_types[a.type]}{a.outcome ? ` (${(OUTCOMES[a.type] ?? []).find((o) => o.v === a.outcome)?.label ?? a.outcome})` : ''}</span>
                <button className="btn ghost sm" onClick={async () => { await api.del(`/videos/${vid}/coding/actions/${a.id}`); onChange() }} title="Supprimer">✕</button>
              </div>))}
          </div>)}
      </Card>
      <Card title="Statistiques en direct" span={2}>
        <div className="stats">
          {(['home', 'away'] as Side[]).map((s) => {
            const tm = stats.teams[s]
            return (
              <div key={s} className="stat">
                <div className="stat-l">{s === 'home' ? c.setup.home : c.setup.away}</div>
                <div className="stat-v">{tm.total} actions</div>
                <div className="stat-s">{tm.passes} passes ({tm.passes ? Math.round((tm.passes_ok / tm.passes) * 100) : 0} % réussies) · {tm.shots} tirs · {tm.goals} but(s)</div>
              </div>)
          })}
        </div>
        {stats.players.length ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl">
              <thead><tr><th>Joueur</th><th>Équipe</th><th>Actions</th><th>Passes (réussies)</th><th>Tirs</th><th>Buts</th><th>Déf.</th><th>Pressings</th></tr></thead>
              <tbody>{stats.players.map((p) => (
                <tr key={`${p.team}${p.player}`}><td>{p.player}</td><td className="small">{p.team === 'home' ? c.setup.home : c.setup.away}</td><td>{p.total}</td>
                  <td>{p.passes} ({p.passes_ok})</td><td>{p.shots}</td><td>{p.goals}</td><td>{p.def}</td><td>{p.pressures}</td></tr>))}</tbody>
            </table>
          </div>) : <Empty>Les comptages apparaissent dès la première action codée.</Empty>}
        <p className="small muted">Comptages des seules actions codées : ce ne sont des totaux de match que si le codage est complet.</p>
      </Card>
      {xgModel && <ChancesCard c={c} m={xgModel} onSeek={(t) => clock.current?.seek(Math.max(0, t - 4))} />}
      <Card title={`Contrôles (${issues.length})`}>
        {!issues.length ? <p className="small good-t">Aucune incohérence détectée.</p> : (
          <ul className="alerts">{issues.map((i, k) => (
            <li key={k} className={i.level === 'error' ? 'bad-t' : i.level === 'warning' ? 'warn' : 'muted'}>
              {i.message}{i.t != null && <> <button className="chip" onClick={() => clock.current?.seek(Math.max(0, i.t! - 3))}>▶ {hhmmss(i.t)}</button></>}
            </li>))}</ul>)}
      </Card>
    </>
  )
}

const SHOT_COLOR: Record<string, string> = { goal: 'var(--accent)', on_target: 'var(--series-1)', off_target: 'var(--text-muted)', blocked: 'var(--fail)' }

function ChancesCard({ c, m, onSeek }: { c: Coding; m: XgModel; onSeek: (t: number) => void }) {
  const r = shotsXg(c.actions, m, c.setup)
  const goals = (side: Side) => r.shots.filter((x) => x.team === side && x.outcome === 'goal').length
  const onT = (side: Side) => r.shots.filter((x) => x.team === side && (x.outcome === 'goal' || x.outcome === 'on_target')).length
  const name = (side: Side) => (side === 'home' ? c.setup.home : c.setup.away)
  return (
    <Card title="Occasions & xG" span={3}>
      {!r.shots.length ? <Empty>Codez les tirs (touche T) : chacun reçoit son xG et apparaît ici.</Empty> : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl">
              <thead><tr><th>Équipe</th><th>xG</th><th>Tirs</th><th>Cadrés</th><th>Buts</th><th>Grosses occasions (xG ≥ 0,3)</th><th>xG par tir</th></tr></thead>
              <tbody>{(['home', 'away'] as Side[]).map((side) => {
                const n = r.shots.filter((x) => x.team === side).length
                const tot = side === 'home' ? r.home : r.away
                return <tr key={side}><td>{name(side)}</td><td><b>{fmt(tot, 2)}</b></td><td>{n}</td><td>{onT(side)}</td><td>{goals(side)}</td>
                  <td>{side === 'home' ? r.bigHome : r.bigAway}</td><td>{n ? fmt(tot / n, 2) : '—'}</td></tr>
              })}</tbody>
            </table>
          </div>
          <div className="heat-row">
            {(['home', 'away'] as Side[]).map((side) => (
              <div key={side}>
                <h4 className="block-t">{name(side)} : occasions (attaque vers la droite)</h4>
                <Pitch title={`Occasions ${name(side)}`} onExport>
                  {r.shots.filter((x) => x.team === side).map((x, i) => (
                    <circle key={i} cx={mx(x.x)} cy={my(x.y)} r={0.8 + 5 * Math.sqrt(x.xg)} fill={SHOT_COLOR[x.outcome ?? 'off_target'] ?? 'var(--text-muted)'}
                      fillOpacity={0.75} stroke="#000" strokeWidth={0.2} className="hit" onClick={() => onSeek(x.t)}>
                      <title>{`${x.minute}' ${x.player} — xG ${fmt(x.xg, 2)} (${x.outcome ?? '?'})`}</title></circle>))}
                </Pitch>
              </div>))}
            <div>
              <h4 className="block-t">xG par quart d'heure</h4>
              <table className="tbl"><thead><tr><th>Période</th><th>{c.setup.home}</th><th>{c.setup.away}</th></tr></thead>
                <tbody>{r.blocks.map((b) => <tr key={b.label}><td>{b.label}</td><td>{fmt(b.home, 2)}</td><td>{fmt(b.away, 2)}</td></tr>)}</tbody></table>
            </div>
          </div>
          <div className="legend-row small">
            <span><i className="sw" style={{ background: 'var(--accent)' }} />But</span><span><i className="sw" style={{ background: 'var(--series-1)' }} />Cadré</span>
            <span><i className="sw" style={{ background: 'var(--text-muted)' }} />Non cadré</span><span><i className="sw" style={{ background: 'var(--fail)' }} />Contré</span>
            <span className="muted">Taille = xG · clic = revoir le tir</span>
          </div>
        </>)}
      <p className="small muted">xG estimé par un modèle ouvert (régression logistique sur la distance, l'angle, la surface de contact et la situation), entraîné sur {m.n_shots} tirs réels de {m.n_matches} matchs StatsBomb Open Data ({(m.sources ?? []).join(', ')}). AUC {String((m.metrics as Any)?.auc)} en validation croisée, contre {String((m.metrics as Any)?.statsbomb_ref?.auc)} pour le xG StatsBomb, qui utilise aussi la position des défenseurs. Il ne connaît ni le placement du gardien ni la pression : c'est une estimation.</p>
    </Card>
  )
}

function Publish({ vid, c, onDone, setMsg }: { vid: number; c: Coding; onDone: () => void; setMsg: (m: string) => void }) {
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true); setMsg('')
    try {
      const r = await api.post(`/videos/${vid}/coding/publish`, {})
      setMsg(`Publié : ${r.rows.events ?? 0} événement(s), ${r.rows.players ?? 0} ligne(s) joueur${r.rows.team ? `, ${r.rows.team} ligne(s) équipe` : ''}. `
        + (r.inferred_recipients ? `${r.inferred_recipients} receveur(s) de passe déduit(s) de l'action suivante du coéquipier. ` : '')
        + `Statistiques publiées : ${r.stats.map((k: string) => STAT_LABELS[k] ?? k).join(', ') || 'aucune (événements uniquement)'}. Pas d'xG : il n'est pas mesurable par codage.`)
      onDone()
    } catch (e) { setMsg(String(e)) }
    setBusy(false)
  }
  return <button className="btn" disabled={busy || !c.actions.length} onClick={go}>{busy ? 'Publication…' : c.published ? 'Republier dans l\'application' : 'Publier dans l\'application'}</button>
}
