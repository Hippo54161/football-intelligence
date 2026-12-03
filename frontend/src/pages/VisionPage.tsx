/* Automatic detection on an imported video file: players and ball, tracks, teams by shirt colour,
   and — after calibrating a fixed camera — positions in metres, distances, speeds, heatmaps, team shape. */
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { api, fmt, type Any } from '../api'
import { videoUrl } from '../engine'
import { HeatLayer, mx, my, Pitch } from '../pitch'
import { Card, Empty, Limits } from '../ui'
import { analyseVideo, loadDetector, MODELS, type Detector, type ModelName, type RunResult } from '../vision/run'
import { assignTeams, homography, LANDMARKS, occupancy, PITCH_L, PITCH_W, project, trackStats, type Box, type H, type TrackStats } from '../vision/track'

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
  useEffect(() => { api.get('/videos').then((v: Any[]) => setVideos(v.filter((x) => !x.url))) }, [])
  return (
    <div className="grid">
      <Card title="Détection automatique" span={3}>
        <p className="small muted">Un modèle de vision libre (YOLOX, licence Apache-2.0) détecte les joueurs et le ballon image par image, directement dans votre navigateur : la vidéo n'est envoyée nulle part. Les joueurs sont suivis, répartis en deux équipes selon la couleur du maillot et, si vous calibrez une caméra fixe, placés sur le terrain en mètres (distances, vitesses, heatmaps, bloc équipe). Toutes ces valeurs sont des <b>estimations</b>.</p>
        {!videos.length
          ? <Empty>Aucun fichier vidéo importé. Importez un MP4, MOV ou WebM dans le Data Center. Les liens YouTube ne peuvent pas être analysés automatiquement (téléchargement interdit) : utilisez l'onglet « Codage vidéo ».</Empty>
          : <div className="form-row"><select value={vid ?? ''} onChange={(e) => setVid(e.target.value ? +e.target.value : null)}>
              <option value="">Choisir une vidéo importée…</option>
              {videos.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
            </select></div>}
      </Card>
      {vid && <Workspace key={vid} vid={vid} />}
    </div>
  )
}

function Workspace({ vid }: { vid: number }) {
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
    videoUrl(vid).then((u) => { url = u; setSrc(u) })
    api.get(`/videos/${vid}/vision`).then((v) => setSaved(v.available === false ? null : v))
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [vid])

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
        {src ? <video ref={video} src={src} controls className="yt" onLoadedMetadata={(e) => { const d = e.currentTarget.duration; setDuration(d); setRange([0, Math.min(Math.floor(d), 600)]) }} /> : <div className="loading">…</div>}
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
  const summary = () => ({
    model: res.model, backend: res.backend, from_s: res.from, to_s: res.to, fps: res.fps, frames: res.frames, ms_per_frame: res.msPerFrame,
    calibrated: res.calibrated,
    teams: { A: { color: colors[0], tracks: stats.filter((s) => s.team === 0).length }, B: { color: colors[1], tracks: stats.filter((s) => s.team === 1).length } },
    tracks: stats.map((s) => ({ ...s, player: names[s.id] || null })), heat: res.calibrated ? { A: heat[0], B: heat[1] } : {}, ball_detections: res.balls.length,
  })
  const save = async () => {
    try { await api.put(`/videos/${vid}/vision`, summary()); setMsg('Résultats enregistrés avec la vidéo.'); onSaved(summary()) } catch (e) { setMsg(String(e)) }
  }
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
        <Limits items={[
          'Estimations par vision : une piste peut changer de joueur lors d\'un croisement ou d\'une occlusion, et un joueur peut être découpé en plusieurs pistes.',
          'Équipes déduites de la couleur moyenne du maillot : gardiens et arbitres sont classés « autre » quand leur couleur diffère.',
          'Distances et vitesses : sauts physiquement impossibles (> 36 km/h) écartés ; valables uniquement pour une caméra fixe calibrée.',
          'Une réalisation TV (zooms, panoramiques, ralentis) fausse les positions : préférez une caméra tactique fixe.',
        ]} />
      </Card>
      <Card title={`Pistes (${stats.length})`}>
        <div className="actions"><button className="btn" onClick={save}>Enregistrer</button><button className="btn ghost" onClick={csv}>Exporter CSV</button></div>
        {msg && <p className="small">{msg}</p>}
        <div className="coded-list">
          {stats.map((s) => (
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
  return (
    <Card title="Dernière détection enregistrée" span={3}>
      <p className="small">{s.frames} images ({s.fps}/s, {fmt(s.from_s, 0)}–{fmt(s.to_s, 0)} s) · modèle {s.model} · {s.ms_per_frame} ms/image · {s.tracks?.length ?? 0} pistes · {s.calibrated ? 'calibré' : 'non calibré'} · {String(s.saved_at ?? '').slice(0, 16).replace('T', ' ')}</p>
      <p className="small muted">{s.method}</p>
    </Card>
  )
}
