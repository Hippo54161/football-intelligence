import { useEffect, useState } from 'react'
import { api, fmt, type Any } from '../api'
import { Card, Empty } from '../ui'

const STATUS: Record<string, string> = {
  processed: 'Traité', partial: 'Partiel', failed: 'Échec', not_analyzed: 'Non analysé', pending: 'En attente',
}

export default function DataCenter() {
  const [files, setFiles] = useState<File[]>([])
  const [form, setForm] = useState<Record<string, string>>({ source_reliability: 'user' })
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Any[] | null>(null)
  const [preview, setPreview] = useState<Any | null>(null)
  const [history, setHistory] = useState<Any>({ files: [], tree: {} })
  const [videos, setVideos] = useState<Any[]>([])
  const [connectors, setConnectors] = useState<Any[]>([])
  const [link, setLink] = useState('')
  const [err, setErr] = useState('')

  const refresh = () => {
    api.get('/files').then(setHistory)
    api.get('/videos').then(setVideos)
  }
  useEffect(() => { refresh(); api.get('/connectors').then(setConnectors) }, [])

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value })

  async function doImport() {
    setBusy(true); setErr('')
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f))
    Object.entries(form).forEach(([k, v]) => v && fd.append(k, v))
    try { setResults((await api.upload('/import', fd)).results); setFiles([]); refresh() } catch (e) { setErr(String(e)) }
    setBusy(false)
  }
  async function doPreview() {
    setBusy(true); setErr('')
    const fd = new FormData(); fd.append('file', files[0])
    try { setPreview(await api.upload('/import/preview', fd)) } catch (e) { setErr(String(e)) }
    setBusy(false)
  }
  async function addLink() {
    try { await api.post('/videos/link', { url: link }); setLink(''); refresh() } catch (e) { setErr(String(e)) }
  }
  async function del(id: number) {
    if (!confirm('Supprimer ce fichier et toutes les données qui en sont issues ? Action irréversible.')) return
    await api.del(`/files/${id}`); refresh()
  }

  return (
    <div className="grid">
      <Card title="Importer des fichiers" span={2}>
        <p className="muted small">Statistiques (CSV, Excel, JSON), événements, GPS (CSV/Excel/JSON des fabricants, GPX, TCX, FIT) et vidéos (MP4, MOV, MKV, WebM). La catégorie et le format sont détectés automatiquement.</p>
        <label className="drop">
          <input type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          {files.length ? files.map((f) => f.name).join(', ') : 'Cliquez pour choisir un ou plusieurs fichiers'}
        </label>
        <div className="form-row">
          <input placeholder="Club (si absent du fichier)" onChange={set('club')} />
          <input placeholder="Joueur (fichier GPS individuel)" onChange={set('player')} />
          <input placeholder="Saison ex. 2025-2026" onChange={set('season')} />
          <select onChange={set('session_type')} defaultValue="">
            <option value="">Type de séance (auto)</option><option value="match">Match</option><option value="training">Entraînement</option>
          </select>
          <input type="date" onChange={set('session_date')} title="Date de séance si absente du fichier" />
          <select onChange={set('source_reliability')} value={form.source_reliability}>
            <option value="provider">Source : fournisseur licencié</option>
            <option value="user">Source : fichier utilisateur</option>
            <option value="unknown">Source : inconnue</option>
            <option value="synthetic">Source : données synthétiques</option>
          </select>
        </div>
        <div className="actions">
          <button className="btn" disabled={!files.length || busy} onClick={doImport}>{busy ? 'Traitement…' : `Importer ${files.length || ''}`}</button>
          <button className="btn ghost" disabled={files.length !== 1 || busy} onClick={doPreview}>Aperçu avant import</button>
        </div>
        {err && <div className="error">{err}</div>}
        {preview && <Preview p={preview} />}
        {results && (
          <table className="tbl">
            <thead><tr><th>Fichier</th><th>Catégorie</th><th>Statut</th><th>Détail</th></tr></thead>
            <tbody>{results.map((r) => (
              <tr key={r.file_id}><td>{r.filename}</td><td>{r.category}{r.vendor ? ` · ${r.vendor}` : ''}</td>
                <td><span className={`badge s-${r.status}`}>{STATUS[r.status] ?? r.status}</span></td>
                <td className="small">{r.error ?? (r.imported !== undefined ? `${r.imported}/${r.rows} lignes` : r.sessions ? `${r.sessions.length} séance(s)` : '')}
                  {r.issues?.length ? ` · ${r.issues.length} remarque(s)` : ''}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Card>

      <Card title="Ajouter une vidéo par lien">
        <div className="form-row"><input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" style={{ flex: 1 }} />
          <button className="btn" onClick={addLink} disabled={!link}>Enregistrer</button></div>
        <p className="muted small">Un lien n'est jamais considéré comme analysé : importez le fichier pour une analyse.</p>
        {videos.map((v) => <VideoRow key={v.id} v={v} onChange={refresh} />)}
      </Card>

      <Card title="Historique des importations" span={3}>
        {!history.files.length ? <Empty>Aucun fichier importé.</Empty> : (
          <table className="tbl">
            <thead><tr><th>Fichier</th><th>Catégorie</th><th>Clubs</th><th>Source</th><th>Date</th><th>Statut</th><th>Remarques</th><th /></tr></thead>
            <tbody>{history.files.map((f: Any) => (
              <tr key={f.id}>
                <td>{f.filename}<div className="muted small">{f.meta?.vendor ? `fabricant : ${f.meta.vendor}` : ''}{f.meta?.kind ? `type : ${f.meta.kind}` : ''}{f.meta?.imported_rows !== undefined ? ` · ${f.meta.imported_rows} lignes` : ''}</div></td>
                <td>{f.category}</td><td className="small">{f.clubs.join(', ') || '—'}</td>
                <td className="small">{f.source}<br /><span className="muted">{f.source_reliability}</span></td>
                <td className="small">{new Date(f.uploaded_at).toLocaleString('fr-FR')}</td>
                <td><span className={`badge s-${f.status}`}>{STATUS[f.status] ?? f.status}</span></td>
                <td className="small">{f.issues?.length ? (
                  <details><summary>{f.issues.length} remarque(s)</summary>
                    <ul className="issues">{f.issues.slice(0, 20).map((i: Any, k: number) => <li key={k} className={i.level}>{i.row ? `L${i.row} · ` : ''}{i.message}</li>)}</ul>
                  </details>) : '—'}</td>
                <td><button className="btn ghost sm" onClick={() => del(f.id)}>Supprimer</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>

      <Card title="Arborescence GPS : club → saison → match → joueur → séance" span={2}>
        <Tree node={history.tree} />
      </Card>

      <Card title="Connecteurs de données externes">
        <ul className="connectors">{connectors.map((c) => (
          <li key={c.id}><b>{c.name}</b> <span className="badge">{c.status}</span><div className="muted small">{c.access}</div></li>
        ))}</ul>
        <p className="muted small">Connecteurs préparés mais non implémentés : chacun nécessite un contrat ou une clé API, et la vérification des droits d'usage.</p>
      </Card>
    </div>
  )
}

function Preview({ p }: { p: Any }) {
  return (
    <div className="preview">
      <h4>Aperçu — catégorie détectée : {p.category}{p.vendor ? ` · fabricant ${p.vendor}` : ''}{p.kind ? ` · ${p.kind}` : ''}</h4>
      {p.stat_columns && <div className="small">Colonnes reconnues : {Object.entries(p.stat_columns).map(([c, v]: Any) => `${c} → ${v.label}`).join(' · ')}
        {p.unmapped_columns?.length ? <div className="muted">Non reconnues : {p.unmapped_columns.join(', ')}</div> : null}</div>}
      {p.recognised_columns && <div className="small">Variables : {Object.entries(p.recognised_columns).map(([k, c]) => `${k} ← ${c}`).join(' · ')}</div>}
      {p.assumptions?.map((a: string) => <div key={a} className="warn small">⚠ {a}</div>)}
      {p.metrics_preview && <div className="small">Distance {fmt(p.metrics_preview.total_distance_m, 0)} m · Vmax {fmt(p.metrics_preview.max_speed_kmh, 1)} km/h · {fmt(p.metrics_preview.sprints)} sprints · {fmt(p.metrics_preview.sample_rate_hz)} Hz</div>}
    </div>
  )
}

function VideoRow({ v, onChange }: { v: Any; onChange: () => void }) {
  const [t, setT] = useState(''); const [a, setA] = useState(''); const [msg, setMsg] = useState('')
  return (
    <div className="video">
      <div><b>{v.title}</b> <span className="badge">{v.status}</span></div>
      <div className="muted small">{v.detail}</div>
      {v.tags.map((g: Any) => <div key={g.id} className="small">⏱ {fmt(g.t, 0)} s — {g.action} {g.description ? `· ${g.description}` : ''} <span className="muted">(manuel)</span></div>)}
      <div className="form-row">
        <input placeholder="secondes" value={t} onChange={(e) => setT(e.target.value)} style={{ width: 80 }} />
        <input placeholder="action (ex. appel en profondeur)" value={a} onChange={(e) => setA(e.target.value)} />
        <button className="btn ghost sm" disabled={!t || !a} onClick={async () => { await api.post(`/videos/${v.id}/tags`, { timestamp_s: +t, action_type: a }); setT(''); setA(''); onChange() }}>Taguer</button>
        <button className="btn ghost sm" onClick={async () => setMsg((await api.post(`/videos/${v.id}/analyze`, {})).detail)}>Analyse auto</button>
      </div>
      {msg && <div className="warn small">{msg}</div>}
    </div>
  )
}

function Tree({ node }: { node: Any }) {
  if (Array.isArray(node)) return <ul>{node.map((s: Any) => <li key={s.session_id} className="small">Séance #{s.session_id} · {s.type}</li>)}</ul>
  const keys = Object.keys(node ?? {})
  if (!keys.length) return <Empty>Aucune séance GPS.</Empty>
  return <ul className="tree">{keys.map((k) => <li key={k}><details><summary>{k}</summary><Tree node={node[k]} /></details></li>)}</ul>
}
