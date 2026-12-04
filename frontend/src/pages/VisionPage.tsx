/* Automatic detection on an imported video file: players and ball, tracks, teams by shirt colour,
   and — after calibrating a fixed camera — positions in metres, distances, speeds, heatmaps, team shape. */
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { api, fmt, type Any } from '../api'
import { videoUrl } from '../engine'
import { HeatLayer, mx, my, Pitch } from '../pitch'
import { Card, Empty, Limits } from '../ui'
import { analyseVideo, loadDetector, MODELS, type Detector, type ModelName, type RunResult } from '../vision/run'
import { assignTeams, homography, LANDMARKS, occupancy, PITCH_L, PITCH_W, possession, project, teamStats, trackStats, type Box, type H, type TrackStats } from '../vision/track'

type Pair = { img: [number, number]; name: string }

function invert3(m: number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g
  const det = a * A + b * B + c * C
  if (Math.abs(det) < 1e-12) return null
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det)
}

export default function VisionPage() {
  const [videos, setVideos] = useState<Any[]>([])
  const [vid, setVid] = useState<number | null>(null)
  const [local, setLocal] = useState<{ id: number; file: File } | null>(null)
  const [err, setErr] = useState('')
  const [importMsg, setImportMsg] = useState<{ text: string; clubs?: Record<string, number> } | null>(null)
  useEffect(() => { api.get('/videos').then((v: Any[]) => setVideos(v.filter((x) => !x.url && !x.meta?.local_file))) }, [])
  const pickLocal = async (file: File | undefined) => {
    setErr('')
    if (!file) return
    try {
      const r = await api.post('/videos/local', { title: file.name, size_bytes: file.size })
      setVid(null); setLocal({ id: r.id, file })
    } catch (e) { setErr(String(e)) }
  }
  return (
    <div className="grid">
      <Card title="Détection automatique" span={3}>
        <p className="small muted">Un modèle de vision libre (YOLOX, licence Apache-2.0) détecte les joueurs et le ballon image par image, directement dans votre navigateur : la vidéo n'est envoyée nulle part. Les joueurs sont suivis, répartis en deux équipes selon la couleur du maillot et, si vous calibrez une caméra fixe, placés sur le terrain en mètres (distances, vitesses, heatmaps, bloc équipe). Toutes ces valeurs sont des <b>estimations</b>.</p>
        <div className="form-row">
          <select value={vid ?? ''} onChange={(e) => { setLocal(null); setVid(e.target.value ? +e.target.value : null) }}>
            <option value="">{videos.length ? 'Choisir une vidéo importée…' : 'Aucune vidéo importée'}</option>
            {videos.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
          <label className="btn ghost file-btn">Analyser un fichier de mon ordinateur
            <input type="file" accept="video/*" onChange={(e) => pickLocal(e.target.files?.[0])} /></label>
        </div>
        <div className="form-row">
          <label className="btn ghost file-btn">Importer une analyse (.json)
            <input type="file" accept="application/json,.json" onChange={(e) => importAnalysis(e.target.files?.[0], setImportMsg)} /></label>
        </div>
        {importMsg && <p className="small">{importMsg.text} {importMsg.clubs && Object.entries(importMsg.clubs).map(([name, id]) => (
          <button key={name} className="chip" onClick={() => window.dispatchEvent(new CustomEvent('fi:open-club', { detail: id }))}>Ouvrir {name} dans Club Intelligence</button>))}</p>}
        <p className="small muted">Un fichier de l'ordinateur est lu sur place, sans être copié dans l'application : idéal pour un match entier (plusieurs centaines de Mo). Seuls les résultats sont enregistrés. Les liens YouTube ne peuvent pas être analysés automatiquement (téléchargement interdit) : utilisez l'onglet « Codage vidéo ».</p>
        {err && <div className="error">{err}</div>}
      </Card>
      {local ? <Workspace key={`l${local.id}`} vid={local.id} file={local.file} /> : vid ? <Workspace key={vid} vid={vid} /> : null}
    </div>
  )
}

function Workspace({ vid, file }: { vid: number; file?: File }) {
  const video = useRef<HTMLVideoElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [duration, setDuration] = useState(0)
  const [model, setModel] = useState<ModelName>('yolox_tiny')
  const [fps, setFps] = useState(2)
  const [range, setRange] = useState<[number, number]>([0, 0])
  const [pairs, setPairs] = useState<Pair[]>([])
  const [calib, setCalib] = useState<HTMLCanvasElement | null>(null)
  const [landmark, setLandmark] = useState(Object.keys(LANDMARKS)[0])
  const [status, setStatus] = useState('')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; ms: number } | null>(null)
  const [result, setResult] = useState<RunResult | null>(null)
  const [saved, setSaved] = useState<Any>(null)
  const stop = useRef(false)
  const preview = useRef<HTMLCanvasElement>(null)
  const calibView = useRef<HTMLCanvasElement>(null)
  const det = useRef<Detector | null>(null)

  useEffect(() => {
    let url: string | null = null
    if (file) { url = URL.createObjectURL(file); setSrc(url) } else videoUrl(vid).then((u) => { url = u; setSrc(u) })
    api.get(`/videos/${vid}/vision`).then((v) => setSaved(v.available === false ? null : v))
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [vid, file])

  const H: H | null = pairs.length >= 4 ? homography(pairs.map((p) => p.img), pairs.map((p) => LANDMARKS[p.name])) : null

  // Calibration frame with the projected pitch lines drawn back on it (visual check of the calibration).
  useEffect(() => {
    const cv = calibView.current
    if (!cv || !calib) return
    cv.width = calib.width; cv.height = calib.height
    const ctx = cv.getContext('2d')!
    ctx.drawImage(calib, 0, 0)
    ctx.lineWidth = Math.max(2, calib.width / 500)
    const inv = H ? invert3(H) : null
    if (inv) {
      ctx.strokeStyle = 'rgba(245,228,0,.9)'
      const seg = (a: [number, number], b: [number, number]) => {
        ctx.beginPath()
        for (let k = 0; k <= 20; k++) {
          const [x, y] = project(inv, a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20)
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
        }
        ctx.stroke()
      }
      seg([0, 0], [PITCH_L, 0]); seg([PITCH_L, 0], [PITCH_L, PITCH_W]); seg([PITCH_L, PITCH_W], [0, PITCH_W]); seg([0, PITCH_W], [0, 0])
      seg([52.5, 0], [52.5, 68]); seg([0, 13.84], [16.5, 13.84]); seg([16.5, 13.84], [16.5, 54.16]); seg([16.5, 54.16], [0, 54.16])
      seg([105, 13.84], [88.5, 13.84]); seg([88.5, 13.84], [88.5, 54.16]); seg([88.5, 54.16], [105, 54.16])
    }
    ctx.fillStyle = '#ff3b30'
    for (const p of pairs) { ctx.beginPath(); ctx.arc(p.img[0], p.img[1], ctx.lineWidth * 3, 0, 7); ctx.fill() }
  }, [calib, pairs, H])

  const grabFrame = () => {
    const v = video.current
    if (!v || !v.videoWidth) return
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight
    c.getContext('2d')!.drawImage(v, 0, 0)
    setCalib(c); setPairs([])
  }
  const clickCalib = (e: MouseEvent<HTMLCanvasElement>) => {
    const cv = e.currentTarget, r = cv.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * cv.width, y = ((e.clientY - r.top) / r.height) * cv.height
    const next = [...pairs.filter((p) => p.name !== landmark), { img: [x, y] as [number, number], name: landmark }]
    setPairs(next)
    const n = Object.keys(LANDMARKS).find((k) => !next.some((p) => p.name === k))
    if (n) setLandmark(n)
  }

  const run = async () => {
    const v = video.current
    if (!v) return
    setResult(null); stop.current = false; setRunning(true); setProgress(null)
    try {
      if (!det.current || det.current.model !== model) {
        setStatus(`Chargement du modèle ${MODELS[model].label} (${MODELS[model].mb} Mo, mis en cache ensuite)…`)
        det.current = await loadDetector(model)
      }
      setStatus(`Analyse en cours (${det.current.backend === 'webgpu' ? 'carte graphique, WebGPU' : 'processeur, WebAssembly'})…`)
      const t0 = performance.now()
      const res = await analyseVideo(v, det.current, { from: range[0], to: range[1] || v.duration, fps, h: H }, (done, total, pv) => {
        setProgress({ done, total, ms: (performance.now() - t0) / done })
        drawPreview(preview.current, pv.frame, pv.boxes)
      }, () => stop.current)
      assignTeams(res.tracks)
      setResult(res)
      setStatus(`Terminé : ${res.frames} images analysées en ${((performance.now() - t0) / 1000).toFixed(1)} s (${res.msPerFrame} ms de détection par image).`)
    } catch (e) { setStatus(`Échec : ${(e as Error).message}`) }
    setRunning(false)
  }
  const frames = Math.max(0, Math.floor((range[1] - range[0]) * fps) + 1)

  return (
    <>
      <Card title="Vidéo" span={2}>
        {src ? <video ref={video} src={src} controls className="yt" onLoadedMetadata={(e) => { const d = e.currentTarget.duration; setDuration(d); setRange([0, Math.floor(d)]) }} /> : <div className="loading">…</div>}
        <canvas ref={preview} className="vision-preview" />
      </Card>
      <Card title="Réglages">
        <label className="small">Modèle</label>
        <select value={model} onChange={(e) => setModel(e.target.value as ModelName)}>
          {Object.entries(MODELS).map(([k, m]) => <option key={k} value={k}>{m.label} · {m.mb} Mo</option>)}
        </select>
        <label className="small">Images analysées par seconde de vidéo</label>
        <select value={fps} onChange={(e) => setFps(+e.target.value)}>{[1, 2, 4, 5].map((f) => <option key={f} value={f}>{f}</option>)}</select>
        <label className="small">Plage en secondes (durée : {fmt(duration, 0)} s)</label>
        <div className="form-row">
          <input type="number" min={0} value={range[0]} onChange={(e) => setRange([+e.target.value, range[1]])} />
          <input type="number" min={0} value={range[1]} onChange={(e) => setRange([range[0], +e.target.value])} />
        </div>
        <p className="small muted">{frames} images à analyser{progress ? ` · ≈ ${fmt((frames * progress.ms) / 60000, 1)} min au rythme mesuré` : ''}.</p>
        <div className="actions">
          <button className="btn" disabled={!src || running} onClick={run}>{running ? 'Analyse…' : 'Lancer la détection'}</button>
          <button className="btn ghost" disabled={!running} onClick={() => { stop.current = true }}>Arrêter</button>
        </div>
        {progress && <div className="pbar" style={{ width: '100%' }}><span className="pbar-track"><span className="pbar-fill" style={{ width: `${(progress.done / progress.total) * 100}%` }} /></span><span className="pbar-n" style={{ width: 'auto' }}>{progress.done}/{progress.total}</span></div>}
        {status && <p className="small">{status}</p>}
        <p className="small">Calibrage : {H ? <span className="good-t">actif ({pairs.length} points)</span> : <span className="warn">non calibré ({pairs.length}/4 points) : pas de positions en mètres</span>}</p>
      </Card>

      <Card title="Calibrage du terrain (caméra fixe)" span={3}>
        <p className="small muted">Mettez la vidéo sur une image où des repères du terrain sont visibles et cliquez « Utiliser cette image ». Pour chaque repère choisi dans la liste, cliquez son emplacement exact sur l'image (au moins 4, idéalement 6 ou plus, bien répartis). Les lignes du terrain recalculées s'affichent en jaune : si elles tombent sur les vraies lignes, le calibrage est bon. Valable uniquement si la caméra ne bouge pas (ni zoom ni panoramique).</p>
        <div className="form-row">
          <button className="btn ghost" disabled={!src} onClick={grabFrame}>Utiliser cette image</button>
          <select value={landmark} onChange={(e) => setLandmark(e.target.value)}>{Object.keys(LANDMARKS).map((n) => <option key={n} value={n}>{pairs.some((p) => p.name === n) ? '✓ ' : ''}{n}</option>)}</select>
          <button className="btn ghost" disabled={!pairs.length} onClick={() => setPairs(pairs.slice(0, -1))}>Retirer le dernier point</button>
        </div>
        {calib ? <canvas ref={calibView} className="vision-calib" onClick={clickCalib} /> : <Empty>Aucune image de calibrage.</Empty>}
      </Card>

      {result && <Results vid={vid} res={result} onSaved={setSaved} />}
      {!result && saved && <SavedSummary s={saved} />}
      {saved && <PublishMatch vid={vid} s={saved} />}
    </>
  )
}

function drawPreview(cv: HTMLCanvasElement | null, frame: HTMLCanvasElement, boxes: Box[]) {
  if (!cv) return
  cv.width = frame.width; cv.height = frame.height
  const ctx = cv.getContext('2d')!
  ctx.drawImage(frame, 0, 0)
  ctx.lineWidth = Math.max(2, frame.width / 400)
  for (const b of boxes) {
    ctx.strokeStyle = b.cls === 'ball' ? '#f5e400' : b.color ? `rgb(${b.color.map(Math.round).join(',')})` : '#fff'
    ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1)
  }
}

const TEAM_LABEL = (t: number | null | undefined) => (t === 0 ? 'Équipe A' : t === 1 ? 'Équipe B' : 'Autre (arbitre, gardien…)')

function Results({ vid, res, onSaved }: { vid: number; res: RunResult; onSaved: (s: Any) => void }) {
  const minSamples = Math.max(3, Math.round(res.fps * 3))
  const kept = res.tracks.filter((t) => t.samples.length >= minSamples)
  const stats: TrackStats[] = kept.map((t) => trackStats(t)).sort((a, b) => b.seconds - a.seconds)
  const [names, setNames] = useState<Record<number, string>>({})
  const [msg, setMsg] = useState('')
  const colors = [0, 1].map((team) => {
    const cs = kept.filter((t) => t.team === team).flatMap((t) => t.samples.map((s) => s.box.color).filter(Boolean)) as number[][]
    return cs.length ? `rgb(${[0, 1, 2].map((i) => Math.round(cs.reduce((a, c) => a + c[i], 0) / cs.length)).join(',')})` : '#888'
  })
  const heat = [0, 1].map((team) => occupancy(kept.filter((t) => t.team === team).flatMap((t) => t.samples)))
  const tstats = teamStats(res.tracks, res.frames, res.fps)
  const poss = possession(res.tracks, res.balls)
  // Per 10-minute block: players visible per frame for each team, ball seen, estimated possession.
  const blocks: { label: string; a: number; b: number; ball: number; possA: number | null; possB: number | null }[] = []
  {
    const span = 600, start = res.from
    const nb = Math.max(1, Math.ceil((res.to - res.from) / span))
    const byTeam = new Map(kept.map((t) => [t, t.team]))
    for (let i = 0; i < nb; i++) {
      const lo = start + i * span, hi = lo + span
      const frames = Math.max(1, Math.round(Math.min(span, res.to - lo) * res.fps))
      let a = 0, b = 0
      for (const [t, team] of byTeam) for (const sm of t.samples) if (sm.t >= lo && sm.t < hi) { if (team === 0) a++; else if (team === 1) b++ }
      const ball = res.balls.filter((x) => x.t >= lo && x.t < hi).length
      const pp = possession(res.tracks, res.balls, lo, hi)
      blocks.push({ label: `${Math.floor(lo / 60)}–${Math.floor(Math.min(hi, res.to) / 60)} min`, a: a / frames, b: b / frames, ball: Math.round((ball / frames) * 100), possA: pp.pctA, possB: pp.pctB })
    }
  }
  const summary = () => ({
    model: res.model, backend: res.backend, from_s: res.from, to_s: res.to, fps: res.fps, frames: res.frames, ms_per_frame: res.msPerFrame,
    calibrated: res.calibrated,
    teams: { A: { color: colors[0], tracks: stats.filter((s) => s.team === 0).length, stats: tstats.A }, B: { color: colors[1], tracks: stats.filter((s) => s.team === 1).length, stats: tstats.B }, possession: poss },
    // The 1000 longest tracks are kept with the result (a full match produces thousands of short fragments).
    tracks: stats.slice(0, 1000).map((s) => ({ ...s, player: names[s.id] || null })), tracks_total: stats.length,
    heat: res.calibrated ? { A: heat[0], B: heat[1] } : {}, ball_detections: res.balls.length, timeline: blocks,
  })
  const save = async (auto = false) => {
    try {
      await api.put(`/videos/${vid}/vision`, summary())
      setMsg(auto ? 'Résultats enregistrés automatiquement avec la vidéo.' : 'Résultats enregistrés avec la vidéo.'); onSaved(summary())
    } catch (e) { setMsg(String(e)) }
  }
  useEffect(() => { save(true) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const csv = () => {
    const rows = [['piste', 'equipe', 'joueur', 'duree_s', 'detections', 'distance_m', 'vmax_kmh', 'x_moyen_m', 'y_moyen_m'],
      ...stats.map((s) => [s.id, TEAM_LABEL(s.team), names[s.id] ?? '', s.seconds.toFixed(1), s.samples, s.distance_m ?? '', s.max_kmh ?? '', s.mean_x ?? '', s.mean_y ?? ''])]
    const blob = new Blob(['﻿' + rows.map((r) => r.join(';')).join('\n')], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `detection_video_${vid}.csv`; a.click()
  }
  return (
    <>
      <Card title="Résultats de la détection" span={2}>
        <div className="stats">
          <div className="stat"><div className="stat-l">Images analysées</div><div className="stat-v">{res.frames}</div><div className="stat-s">{res.msPerFrame} ms/image · {res.backend === 'webgpu' ? 'WebGPU' : 'WebAssembly'}</div></div>
          <div className="stat"><div className="stat-l">Pistes retenues</div><div className="stat-v">{kept.length}</div><div className="stat-s">sur {res.tracks.length} (≥ {minSamples} détections)</div></div>
          <div className="stat"><div className="stat-l">Équipes</div><div className="stat-v">{stats.filter((s) => s.team === 0).length} · {stats.filter((s) => s.team === 1).length}</div>
            <div className="stat-s"><i className="sw" style={{ background: colors[0] }} />A <i className="sw" style={{ background: colors[1] }} />B · {stats.filter((s) => s.team == null).length} autre(s)</div></div>
          <div className="stat"><div className="stat-l">Ballon détecté</div><div className="stat-v">{res.balls.length}</div><div className="stat-s">image(s)</div></div>
        </div>
        {res.calibrated ? (
          <div className="heat-row">
            {[0, 1].map((team) => (
              <div key={team}>
                <h4 className="block-t">{TEAM_LABEL(team)} : occupation estimée</h4>
                <Pitch title={`Occupation ${TEAM_LABEL(team)}`} onExport><HeatLayer grid={heat[team]} title={(v) => `${v} détection(s)`} /></Pitch>
              </div>))}
            <div>
              <h4 className="block-t">Positions moyennes (pistes retenues)</h4>
              <Pitch title="Positions moyennes estimées" onExport>
                {stats.filter((s) => s.mean_x != null && s.team != null).map((s) => (
                  <circle key={s.id} cx={mx(((s.mean_x as number) / PITCH_L) * 100)} cy={my(((s.mean_y as number) / PITCH_W) * 100)} r={1.6} fill={colors[s.team as number]} stroke="#000" strokeWidth={0.3}>
                    <title>{`${names[s.id] || `Piste ${s.id}`} — suivie ${fmt(s.seconds, 0)} s`}</title></circle>))}
              </Pitch>
            </div>
          </div>) : <p className="small warn">Sans calibrage, les positions restent en pixels : pas de heatmap terrain, de distance ni de vitesse.</p>}
        <TeamTable A={tstats.A} B={tstats.B} poss={poss} colors={colors} />
        {blocks.length > 1 && (
          <div style={{ overflowX: 'auto' }}>
            <h4 className="block-t">Déroulé par tranches de 10 minutes</h4>
            <table className="tbl"><thead><tr><th>Tranche (temps vidéo)</th><th>Joueurs A visibles / image</th><th>Joueurs B visibles / image</th><th>Ballon vu (% des images)</th><th>Possession estimée A / B</th></tr></thead>
              <tbody>{blocks.map((b) => <tr key={b.label}><td>{b.label}</td><td>{fmt(b.a, 1)}</td><td>{fmt(b.b, 1)}</td><td>{b.ball} %</td><td>{b.possA != null ? `${b.possA} % / ${b.possB} %` : '—'}</td></tr>)}</tbody></table>
          </div>)}
        <Limits items={[
          'Estimations par vision : une piste peut changer de joueur lors d\'un croisement ou d\'une occlusion, et un joueur peut être découpé en plusieurs pistes.',
          'Équipes déduites de la couleur moyenne du maillot : gardiens et arbitres sont classés « autre » quand leur couleur diffère.',
          'Distances et vitesses : sauts physiquement impossibles (> 36 km/h) écartés ; valables uniquement pour une caméra fixe calibrée.',
          'Une réalisation TV (zooms, panoramiques, ralentis) fausse les positions : préférez une caméra tactique fixe.',
        ]} />
      </Card>
      <Card title={`Pistes (${stats.length}${stats.length > 200 ? ', 200 plus longues affichées' : ''})`}>
        <div className="actions"><button className="btn" onClick={() => save()}>Enregistrer les noms</button><button className="btn ghost" onClick={csv}>Exporter CSV</button></div>
        {msg && <p className="small">{msg}</p>}
        <div className="coded-list">
          {stats.slice(0, 200).map((s) => (
            <div key={s.id} className="track-row">
              <i className="sw" style={{ background: s.team != null ? colors[s.team] : '#888' }} />
              <span className="small">#{s.id} · {fmt(s.seconds, 0)} s{s.distance_m != null ? ` · ${s.distance_m} m · ${s.max_kmh} km/h` : ''}</span>
              <input className="sm" placeholder="Nom du joueur" value={names[s.id] ?? ''} onChange={(e) => setNames({ ...names, [s.id]: e.target.value })} />
            </div>))}
        </div>
      </Card>
    </>
  )
}

function SavedSummary({ s }: { s: Any }) {
  const tracks: Any[] = s.tracks ?? []
  const teamCount = (t: number | null) => tracks.filter((x) => (t === null ? x.team == null : x.team === t)).length
  return (
    <>
      <Card title="Dernière détection enregistrée" span={3}>
        <div className="stats">
          <div className="stat"><div className="stat-l">Images analysées</div><div className="stat-v">{s.frames}</div><div className="stat-s">{s.fps}/s · {fmt(s.from_s / 60, 0)}–{fmt(s.to_s / 60, 0)} min · {s.ms_per_frame} ms/image · {s.backend === 'webgpu' ? 'WebGPU' : 'WebAssembly'}</div></div>
          <div className="stat"><div className="stat-l">Pistes</div><div className="stat-v">{s.tracks_total || tracks.length}</div><div className="stat-s">{tracks.length} plus longues conservées</div></div>
          <div className="stat"><div className="stat-l">Équipes (pistes conservées)</div><div className="stat-v">{teamCount(0)} · {teamCount(1)}</div>
            <div className="stat-s"><i className="sw" style={{ background: s.teams?.A?.color }} />A <i className="sw" style={{ background: s.teams?.B?.color }} />B · {teamCount(null)} autre(s)</div></div>
          <div className="stat"><div className="stat-l">Ballon détecté</div><div className="stat-v">{s.ball_detections}</div><div className="stat-s">image(s) sur {s.frames}</div></div>
        </div>
        {s.teams?.A?.stats && <TeamTable A={s.teams.A.stats} B={s.teams.B.stats} poss={s.teams.possession} colors={[s.teams.A.color, s.teams.B.color]} />}
        {!!s.timeline?.length && (
          <div style={{ overflowX: 'auto' }}>
            <h4 className="block-t">Déroulé par tranches de 10 minutes</h4>
            <table className="tbl"><thead><tr><th>Tranche (temps vidéo)</th><th>Joueurs A visibles / image</th><th>Joueurs B visibles / image</th><th>Ballon vu (% des images)</th><th>Possession estimée A / B</th></tr></thead>
              <tbody>{s.timeline.map((b: Any) => <tr key={b.label}><td>{b.label}</td><td>{fmt(b.a, 1)}</td><td>{fmt(b.b, 1)}</td><td>{b.ball} %</td><td>{b.possA != null ? `${b.possA} % / ${b.possB} %` : '—'}</td></tr>)}</tbody></table>
          </div>)}
        <p className="small muted">{s.method} · {s.calibrated ? 'calibré' : 'non calibré : positions en pixels uniquement'} · enregistré le {String(s.saved_at ?? '').slice(0, 16).replace('T', ' ')}</p>
      </Card>
      {!!tracks.length && (
        <Card title="Pistes les plus longues" span={3}>
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl"><thead><tr><th>Piste</th><th>Équipe</th><th>Joueur</th><th>Suivie (s)</th><th>Détections</th><th>Distance (m)</th><th>Vmax (km/h)</th></tr></thead>
              <tbody>{tracks.slice(0, 25).map((t) => (
                <tr key={t.id}><td>#{t.id}</td><td><i className="sw" style={{ background: t.team === 0 ? s.teams?.A?.color : t.team === 1 ? s.teams?.B?.color : '#888' }} />{TEAM_LABEL(t.team)}</td>
                  <td>{t.player ?? '—'}</td><td>{fmt(t.seconds, 0)}</td><td>{t.samples}</td><td>{t.distance_m ?? '—'}</td><td>{t.max_kmh ?? '—'}</td></tr>))}</tbody></table>
          </div>
        </Card>)}
    </>
  )
}

function TeamTable({ A, B, poss, colors }: { A: Any; B: Any; poss?: Any; colors: string[] }) {
  const rows: [string, (x: Any) => string][] = [
    ['Pistes (≥ 3 détections)', (x) => String(x.tracks)],
    ['Joueurs visibles par image (moyenne)', (x) => fmt(x.visible_per_frame, 1)],
    ['Temps de suivi cumulé (joueur × secondes)', (x) => `${x.player_seconds} s`],
    ['Durée moyenne d\'une piste', (x) => `${fmt(x.mean_track_s, 1)} s`],
    ['Durée médiane d\'une piste', (x) => `${fmt(x.median_track_s, 1)} s`],
    ['Piste la plus longue', (x) => `${x.longest_track_s} s`],
  ]
  return (
    <div style={{ overflowX: 'auto' }}>
      <h4 className="block-t">Statistiques des deux équipes (estimations par vision)</h4>
      <table className="tbl">
        <thead><tr><th>Indicateur</th><th><i className="sw" style={{ background: colors[0] }} />Équipe A</th><th><i className="sw" style={{ background: colors[1] }} />Équipe B</th></tr></thead>
        <tbody>
          {rows.map(([label, f]) => <tr key={label}><td>{label}</td><td>{f(A)}</td><td>{f(B)}</td></tr>)}
          {poss && <tr><td>Possession estimée (joueur le plus proche du ballon)</td><td>{poss.pctA != null ? `${poss.pctA} %` : '—'}</td><td>{poss.pctB != null ? `${poss.pctB} %` : '—'}</td></tr>}
        </tbody>
      </table>
      {poss && <p className="small muted">Possession calculée sur {poss.A + poss.B} image(s) où le ballon est détecté près d'un joueur ({poss.contested} disputée(s), {poss.free} sans joueur proche, sur {poss.frames_with_ball} images avec ballon). Distance mesurée dans l'image, sans correction de perspective : ordre de grandeur, pas une statistique officielle.</p>}
    </div>
  )
}

function PublishMatch({ vid, s }: { vid: number; s: Any }) {
  const pub = s.published
  const [f, setF] = useState<Any>({ home: '', away: '', a_is: 'home', date: '', competition: '', season: '', home_score: '', away_score: '' })
  const [msg, setMsg] = useState<{ text: string; clubs?: Any } | null>(null)
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  const go = async () => {
    setMsg(null)
    const num = (v: string) => (v === '' ? null : +v)
    try {
      const r = await api.post(`/videos/${vid}/vision/publish`, { ...f, home_score: num(f.home_score), away_score: num(f.away_score), competition: f.competition || null, season: f.season || null })
      setMsg({ text: `Données publiées : match ${f.home} – ${f.away} du ${f.date}, possession estimée et statistiques de suivi rattachées aux deux clubs.`, clubs: { [f.home]: r.club_ids.home, [f.away]: r.club_ids.away } })
    } catch (e) { setMsg({ text: String(e) }) }
  }
  const sw = (k: 'A' | 'B') => <i className="sw" style={{ background: s.teams?.[k]?.color }} />
  return (
    <Card title="Publier dans l'application" span={3}>
      <p className="small muted">La vidéo reste ici ; les données de l'analyse vont dans les parties concernées : le match est créé entre les deux clubs (possession estimée importée comme statistique d'équipe, source « Détection vidéo automatique »), et les statistiques de suivi s'affichent dans Club Intelligence pour chaque club, vues de son côté.{pub ? ' Republier remplace la publication précédente.' : ''}</p>
      <div className="form-row">
        <input placeholder="Équipe à domicile" value={f.home} onChange={set('home')} />
        <input placeholder="Équipe à l'extérieur" value={f.away} onChange={set('away')} />
        <select value={f.a_is} onChange={set('a_is')} title="Quelle couleur détectée est l'équipe à domicile ?">
          <option value="home">Équipe A (1re couleur) = domicile</option>
          <option value="away">Équipe A (1re couleur) = extérieur</option>
        </select>
        <span className="small">{sw('A')}A {sw('B')}B</span>
      </div>
      <div className="form-row">
        <input type="date" value={f.date} onChange={set('date')} title="Date du match" />
        <input placeholder="Compétition" value={f.competition} onChange={set('competition')} />
        <input placeholder="Saison ex. 2022-2023" value={f.season} onChange={set('season')} />
        <input type="number" min={0} placeholder="Buts domicile (si connu)" value={f.home_score} onChange={set('home_score')} />
        <input type="number" min={0} placeholder="Buts extérieur (si connu)" value={f.away_score} onChange={set('away_score')} />
      </div>
      <p className="small muted">Le score n'est pas détecté par la vidéo : renseignez-le seulement si vous le connaissez (il permet aux pages club de calculer résultats et classement).</p>
      <div className="actions">
        <button className="btn" disabled={!f.home || !f.away || !f.date} onClick={go}>Publier dans l'application</button>
        <button className="btn ghost" onClick={() => exportAnalysis(vid, s)}>Exporter l'analyse (JSON)</button>
      </div>
      {msg && <p className="small">{msg.text} {msg.clubs && Object.entries(msg.clubs).map(([name, id]) => (
        <button key={name} className="chip" onClick={() => window.dispatchEvent(new CustomEvent('fi:open-club', { detail: id }))}>Ouvrir {name} dans Club Intelligence</button>))}</p>}
    </Card>
  )
}

/** Analysis exchange file: moves a detection (and its publication) to another browser or device. */
async function exportAnalysis(vid: number, s: Any) {
  const v = (await api.get('/videos')).find((x: Any) => x.id === vid)
  const { published, ...vision } = s
  const pub = published ? (({ home, away, a_is, date, competition, season, home_score, away_score }) => ({ home, away, a_is, date, competition, season, home_score, away_score }))(published) : null
  const doc = { format: 'fi-vision-v1', exported_at: new Date().toISOString(), video: { title: v?.title ?? `video_${vid}`, size_bytes: v?.meta?.size_bytes ?? null }, vision, publication: pub }
  const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
  a.download = `analyse_${(doc.video.title as string).replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60)}.json`; a.click()
}

async function importAnalysis(file: File | undefined, setMsg: (m: { text: string; clubs?: Record<string, number> } | null) => void) {
  setMsg(null)
  if (!file) return
  try {
    const doc = JSON.parse(await file.text())
    if (doc?.format !== 'fi-vision-v1' || !doc.vision || !doc.video?.title) throw new Error("Ce fichier n'est pas une analyse exportée par Football Intelligence.")
    const { id } = await api.post('/videos/local', { title: doc.video.title, size_bytes: doc.video.size_bytes })
    await api.put(`/videos/${id}/vision`, doc.vision)
    if (doc.publication) {
      const p = doc.publication
      const r = await api.post(`/videos/${id}/vision/publish`, p)
      setMsg({ text: `Analyse importée et publiée : ${p.home} – ${p.away} du ${p.date}.`, clubs: { [p.home]: r.club_ids.home, [p.away]: r.club_ids.away } })
    } else setMsg({ text: `Analyse importée (${doc.vision.frames} images, ${doc.vision.tracks_total ?? doc.vision.tracks?.length ?? 0} pistes). Publiez-la depuis la vidéo pour l'envoyer dans Club Intelligence.` })
  } catch (e) { setMsg({ text: String((e as Error).message ?? e) }) }
}
