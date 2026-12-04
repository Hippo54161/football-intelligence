import { useEffect, useState } from 'react'
import { api, fmt, type Any } from '../api'
import { Card, Empty } from '../ui'

const STATUS: Record<string, string> = {
  processed: 'Traité', partial: 'Partiel', failed: 'Échec', not_analyzed: 'Non analysé', pending: 'En attente',
  skipped: 'Ignoré', used: 'Utilisé', already_imported: 'Déjà importé', stored_not_analyzed: 'Vidéo stockée',
}

const CATEGORIES: Record<string, string> = {
  stats: 'Statistiques', events: 'Événements localisés', gps: 'GPS', video: 'Vidéo', document: 'Document (PDF)',
  statsbomb_events: 'StatsBomb — événements', statsbomb_lineups: 'StatsBomb — compositions', statsbomb_matches: 'StatsBomb — calendrier',
  image: 'Image', unknown: 'Non reconnu',
}

function FileAnalysis({ a, decisions, setDecisions }: { a: Any; decisions: Record<string, Any>; setDecisions: (d: Record<string, Any>) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const upd = (name: string, patch: Any) => setDecisions({ ...decisions, [name]: { ...decisions[name], ...patch } })
  return (
    <div className="analysis">
      <p className="small"><b>Analyse :</b> {a.summary.files} fichier(s) → {a.summary.units} élément(s), {a.summary.importable} importable(s) tel(s) quel(s).{' '}
        <span className="muted">{Object.entries(a.summary.by_category).map(([k, v]) => `${CATEGORIES[k] ?? k} ${v}`).join(' · ')}</span></p>
      {a.units.map((u: Any) => {
        const d = decisions[u.name] ?? {}
        const unmapped = u.columns.filter((c: Any) => c.status === 'unmapped')
        const recognised = u.columns.filter((c: Any) => c.status !== 'unmapped')
        return (
          <div key={u.name} className={`unit${d.skip ? ' off' : ''}`}>
            <div className="unit-h">
              <label className="unit-check"><input type="checkbox" checked={!d.skip} onChange={(e) => upd(u.name, { skip: !e.target.checked })} /> <b>{u.name}</b></label>
              <span className="badge">{CATEGORIES[u.category] ?? u.category}</span>
              <span className="muted small">{u.format} · {fmt(u.size_kb, 1)} Ko{u.rows !== null && u.rows !== undefined ? ` · ${u.rows} ligne(s)` : ''}</span>
              {['stats', 'events'].includes(u.category) && (
                <select className="sm" value={d.category ?? u.category} onChange={(e) => upd(u.name, { category: e.target.value })} title="Corriger la catégorie">
                  <option value="stats">Statistiques</option><option value="events">Événements</option><option value="gps">GPS</option>
                </select>)}
            </div>
            <p className="small">{u.detail}</p>
            {!!u.issues.length && <ul className="issues small">{u.issues.map((i: Any, k: number) => <li key={k} className={i.level === 'error' ? 'bad-t' : i.level === 'warning' ? 'warn' : 'muted'}>{i.message}</li>)}</ul>}
            {!!u.columns.length && (
              <button className="chip" onClick={() => setOpen(open === u.name ? null : u.name)}>
                {recognised.length} colonne(s) reconnue(s){unmapped.length ? ` · ${unmapped.length} à associer` : ''} {open === u.name ? '▲' : '▼'}
              </button>)}
            {open === u.name && (
              <div className="mapping">
                {unmapped.map((c: Any) => (
                  <div key={c.name} className="map-row">
                    <span className="small">{c.name}{u.sample?.[0]?.[c.name] !== undefined && <span className="muted"> (ex. {String(u.sample[0][c.name]).slice(0, 18)})</span>}</span>
                    <select className="sm" value={d.mapping?.[c.name] ?? ''} onChange={(e) => upd(u.name, { skip: false, mapping: { ...d.mapping, [c.name]: e.target.value || null } })}>
                      <option value="">— ignorer —</option>
                      {Object.entries(u.targets ?? {}).map(([k, v]) => <option key={k} value={k}>{String(v)}</option>)}
                    </select>
                    {c.suggestion && d.mapping?.[c.name] === c.suggestion && <span className="badge">suggestion</span>}
                  </div>))}
                {recognised.map((c: Any) => (
                  <div key={c.name} className="map-row"><span className="small">{c.name}</span><span className="small good-t">→ {c.label ?? u.targets?.[c.target] ?? c.target}</span></div>))}
              </div>)}
          </div>)
      })}
    </div>
  )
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
  const [analysis, setAnalysis] = useState<Any | null>(null)
  const [decisions, setDecisions] = useState<Record<string, Any>>({})
  const [drag, setDrag] = useState(false)

  const refresh = () => {
    api.get('/files').then(setHistory)
    api.get('/videos').then(setVideos)
  }
  useEffect(() => { refresh(); api.get('/connectors').then(setConnectors) }, [])

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value })

  async function choose(list: File[]) {
    setFiles(list); setResults(null); setPreview(null); setAnalysis(null); setDecisions({}); setErr('')
    if (!list.length) return
    setBusy(true)
    const fd = new FormData()
    list.forEach((f) => fd.append('files', f))
    try {
      const a = await api.upload('/import/analyse', fd)
      // Suggested column matches are pre-selected; the user can change or clear each one.
      const init: Record<string, Any> = {}
      for (const u of a.units) {
        const mapping = Object.fromEntries(u.columns.filter((c: Any) => c.status === 'unmapped').map((c: Any) => [c.name, c.suggestion ?? null]))
        init[u.name] = { skip: !u.importable && !['statsbomb_lineups', 'statsbomb_matches'].includes(u.category), mapping }
      }
      setAnalysis(a); setDecisions(init)
    } catch (e) { setErr(String(e)) }
    setBusy(false)
  }

  async function doImport() {
    setBusy(true); setErr('')
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f))
    Object.entries(form).forEach(([k, v]) => v && fd.append(k, v))
    if (analysis) fd.append('decisions', JSON.stringify(decisions))
    try { setResults((await api.upload('/import', fd)).results); setFiles([]); setAnalysis(null); refresh() } catch (e) { setErr(String(e)) }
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
      <Card title="Importer des fichiers" sub="Déposez des fichiers CSV, Excel, JSON, GPS ou vidéo : l'application reconnaît les colonnes et vérifie les incohérences." span={2}>
        <p className="muted small">Déposez n'importe quels fichiers : statistiques (CSV, Excel — toutes les feuilles, JSON, XML), événements, fichiers StatsBomb bruts (events / lineups / matches), GPS (exports fabricants, GPX, TCX, FIT), vidéos, PDF, ou une archive ZIP qui les contient. Chaque fichier est analysé avant l'import : vous voyez ce qui a été reconnu et pouvez corriger.</p>
        <label className={`drop${drag ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); choose(Array.from(e.dataTransfer.files)) }}>
          <input type="file" multiple onChange={(e) => choose(Array.from(e.target.files ?? []))} />
          {files.length ? `${files.length} fichier(s) : ${files.map((f) => f.name).join(', ')}` : 'Glissez vos fichiers ici ou cliquez pour les choisir'}
        </label>
        {analysis && <FileAnalysis a={analysis} decisions={decisions} setDecisions={setDecisions} />}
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
          <button className="btn" disabled={!files.length || busy || (!!analysis && !analysis.units.some((u: Any) => !decisions[u.name]?.skip))} onClick={doImport}>
            {busy ? 'Traitement…' : analysis ? `Importer ${analysis.units.filter((u: Any) => !decisions[u.name]?.skip).length} élément(s)` : 'Importer'}</button>
          <button className="btn ghost" disabled={files.length !== 1 || busy} onClick={doPreview}>Aperçu avant import</button>
        </div>
        {err && <div className="error">{err}</div>}
        {preview && <Preview p={preview} />}
        {results && (
          <table className="tbl">
            <thead><tr><th>Fichier</th><th>Catégorie</th><th>Statut</th><th>Détail</th></tr></thead>
            <tbody>{results.map((r, i) => (
              <tr key={i}><td>{r.filename}</td><td>{r.category}{r.vendor ? ` · ${r.vendor}` : ''}</td>
                <td><span className={`badge s-${r.status}`}>{STATUS[r.status] ?? r.status}</span></td>
                <td className="small">{r.error ?? r.detail ?? (r.rows && typeof r.rows === 'object' ? Object.entries(r.rows).map(([k, v]) => `${k} : ${v}`).join(' · ') : r.imported !== undefined ? `${r.imported}/${r.rows} lignes` : r.sessions ? `${r.sessions.length} séance(s)` : '')}
                  {r.issues?.length ? ` · ${r.issues.length} remarque(s)` : ''}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Card>

      <Card title="Ajouter une vidéo par lien" sub="Associez une vidéo en ligne à un match pour la coder ensuite.">
        <div className="form-row"><input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" style={{ flex: 1 }} />
          <button className="btn" onClick={addLink} disabled={!link}>Enregistrer</button></div>
        <p className="muted small">Un lien n'est jamais considéré comme analysé : importez le fichier pour une analyse.</p>
        {videos.map((v) => <VideoRow key={v.id} v={v} onChange={refresh} />)}
      </Card>

      <Card title="Historique des importations" sub="Tous les fichiers importés, leur statut et les problèmes détectés ; vous pouvez en supprimer un et toutes ses données." span={3}>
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

      <Card title="Arborescence GPS : club → saison → match → joueur → séance" sub="Navigation dans les séances GPS importées, du club jusqu'à la séance d'un joueur." span={2}>
        <Tree node={history.tree} />
      </Card>

      <Card title="Connecteurs de données externes" sub="Sources de données disponibles, gratuites ou sous licence.">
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
