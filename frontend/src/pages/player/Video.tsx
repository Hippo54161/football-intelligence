import { useEffect, useRef, useState } from 'react'
import { api, fmt, type Any } from '../../api'
import { videoUrl } from '../../engine'
import { Card, Empty } from '../../ui'

const STAT_LABEL: Record<string, string> = {
  goals: 'Buts', assists: 'Passes décisives', key_passes: 'Passes clés', shots: 'Tirs', dribbles_attempted: 'Dribbles',
  tackles: 'Tacles', interceptions: 'Interceptions', recoveries: 'Récupérations', duels: 'Duels', aerials: 'Duels aériens',
  losses: 'Pertes de balle', progressive_carries: 'Conduites', clearances: 'Dégagements', blocks: 'Contres', pressures: 'Pressings',
}

export default function VideoTab({ playerId, clubId, statKey, setStatKey }: { playerId: number; clubId: number | null; statKey: string; setStatKey: (s: string) => void }) {
  const [clips, setClips] = useState<Any[]>([])
  const [validated, setValidated] = useState('')
  const [current, setCurrent] = useState<Any | null>(null)
  const [videos, setVideos] = useState<Any[]>([])
  const [matches, setMatches] = useState<Any[]>([])
  const [form, setForm] = useState<Any>({ k1: '', k2: '' })
  const [msg, setMsg] = useState('')
  const ref = useRef<HTMLVideoElement>(null)
  const [src, setSrc] = useState<string | null>(null)

  const load = () => {
    const q = new URLSearchParams({ ...(statKey ? { stat_key: statKey } : {}), ...(validated ? { validated } : {}) }).toString()
    api.get(`/players/${playerId}/clips${q ? `?${q}` : ''}`).then(setClips)
  }
  useEffect(load, [playerId, statKey, validated]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.get('/videos').then(setVideos); if (clubId) api.get(`/matches?club_id=${clubId}`).then(setMatches) }, [clubId])

  const play = async (c: Any) => {
    setCurrent(c)
    if (c.playable && (!current || current.video_id !== c.video_id)) setSrc(await videoUrl(c.video_id))
    setTimeout(() => { if (ref.current) { ref.current.currentTime = c.start_s; ref.current.play().catch(() => undefined) } }, 150)
  }
  const review = async (c: Any, ok: boolean) => { await api.put(`/videos/tags/${c.id}`, { validated: ok }); load() }
  const build = async () => {
    setMsg('')
    try {
      await api.put(`/videos/${form.video}`, { match_id: +form.match, kickoff_offsets: { 1: +form.k1, 2: +form.k2 } })
      const r = await api.post(`/videos/${form.video}/build-clips`, { player_id: playerId })
      setMsg(`${r.created} séquence(s) créée(s). ${r.detail}`); load()
    } catch (e) { setMsg(String(e)) }
  }
  return (
    <div className="grid">
      <Card title="Bibliothèque de séquences" sub="Séquences vidéo liées aux actions du joueur ; cliquez pour les revoir." span={2} right={<span className="muted small">{clips.length} séquence(s)</span>}>
        <div className="chips">
          <button className={`chip ${!statKey ? 'on' : ''}`} onClick={() => setStatKey('')}>Toutes</button>
          {Object.entries(STAT_LABEL).map(([k, l]) => <button key={k} className={`chip ${statKey === k ? 'on' : ''}`} onClick={() => setStatKey(k)}>{l}</button>)}
        </div>
        <div className="toolbar"><select value={validated} onChange={(e) => setValidated(e.target.value)}>
          <option value="">Toutes validations</option><option value="pending">À valider</option><option value="true">Validées</option><option value="false">Rejetées</option></select></div>
        {current && (current.playable
          ? <video ref={ref} className="player-video" controls src={src ?? undefined} onTimeUpdate={(e) => { if (current.end_s && e.currentTarget.currentTime > current.end_s) e.currentTarget.pause() }} />
          : <div className="warn small">« {current.video} » est un lien non téléchargé : la séquence ({fmt(current.start_s, 0)}–{fmt(current.end_s, 0)} s) ne peut pas être lue ici.</div>)}
        {!clips.length ? <Empty>Aucune séquence pour ce filtre. Les séquences sont créées en synchronisant une vidéo de match avec les événements (panneau de droite) ou par marquage manuel dans le Data Center.</Empty> : (
          <table className="tbl"><thead><tr><th>Temps vidéo</th><th>Action</th><th>Statistique</th><th>Origine</th><th>Validation</th><th /></tr></thead>
            <tbody>{clips.map((c) => (
              <tr key={c.id} className={current?.id === c.id ? 'hl' : ''}>
                <td className="num">{fmt(c.start_s, 0)}–{fmt(c.end_s, 0)} s</td><td>{c.description}</td><td>{STAT_LABEL[c.stat_key] ?? '—'}</td>
                <td><span className={`dc dc-${c.origin === 'manual' ? 'measured' : 'estimated'}`}>{c.origin === 'event_sync' ? 'synchro événements' : c.origin}</span> <span className="muted small">conf. {fmt(c.confidence * 100, 0)} %</span></td>
                <td>{c.validated === null ? <span className="badge s-partial">à valider</span> : c.validated ? <span className="badge s-processed">validée</span> : <span className="badge s-failed">rejetée</span>}</td>
                <td style={{ whiteSpace: 'nowrap' }}><button className="btn ghost sm" onClick={() => play(c)}>▶</button> <button className="btn ghost sm" onClick={() => review(c, true)}>✓</button> <button className="btn ghost sm" onClick={() => review(c, false)}>✕</button></td>
              </tr>))}</tbody></table>)}
      </Card>
      <Card title="Indexer une vidéo de match" sub="Associez une vidéo à un match pour retrouver chaque action du joueur.">
        <p className="muted small">Associez une vidéo importée à un match, indiquez à quelle seconde de la vidéo démarre chaque mi-temps : les actions du joueur sont découpées automatiquement à partir des événements (± 1-2 s), puis à valider.</p>
        <div className="form-col">
          <label>Vidéo<select value={form.video ?? ''} onChange={(e) => setForm({ ...form, video: e.target.value })}><option value="">—</option>{videos.map((v) => <option key={v.id} value={v.id}>{v.title} ({v.status})</option>)}</select></label>
          <label>Match<select value={form.match ?? ''} onChange={(e) => setForm({ ...form, match: e.target.value })}><option value="">—</option>{matches.map((m) => <option key={m.id} value={m.id}>{m.date} · {m.home} – {m.away}</option>)}</select></label>
          <label>Coup d'envoi 1re MT (s)<input type="number" value={form.k1} onChange={(e) => setForm({ ...form, k1: e.target.value })} /></label>
          <label>Coup d'envoi 2e MT (s)<input type="number" value={form.k2} onChange={(e) => setForm({ ...form, k2: e.target.value })} /></label>
        </div>
        <div className="actions"><button className="btn" disabled={!form.video || !form.match || form.k1 === '' || form.k2 === ''} onClick={build}>Générer les séquences</button></div>
        {msg && <div className="small">{msg}</div>}
        <div className="muted small">Détection automatique par vision par ordinateur : non installée sur ce serveur (voir l'accueil). Aucune action n'est inventée à partir d'une vidéo non traitée.</div>
      </Card>
    </div>
  )
}
