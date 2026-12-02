import { useEffect, useState } from 'react'
import { api, fmt, getKey, setKey, type Any } from './api'
import ClubPage from './pages/ClubPage'
import DataCenter from './pages/DataCenter'
import PlayerPage from './pages/PlayerPage'
import ScoutingPage from './pages/ScoutingPage'
import { Card } from './ui'

type Tab = 'home' | 'club' | 'player' | 'scouting' | 'data'
const ICONS: Record<Tab, string> = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  club: 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z',
  player: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0',
  scouting: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 17l-4.3-4.3',
  data: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
}
const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: 'home', label: 'Accueil', hint: 'Vue d\'ensemble' }, { id: 'club', label: 'Club Intelligence', hint: 'Performance collective' },
  { id: 'player', label: 'Player Intelligence', hint: 'Performance individuelle' }, { id: 'scouting', label: 'Scouting', hint: 'Recrutement' },
  { id: 'data', label: 'Data Center', hint: 'Imports & sources' },
]

const ROLE_LABEL: Record<string, string> = { admin: 'Administrateur', analyst: 'Analyste', viewer: 'Lecteur', public: 'Consultation publique' }

function AccessKey() {
  const [role, setRole] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [edit, setEdit] = useState(false)
  const refresh = () => api.get('/whoami').then((w) => setRole(w.role)).catch(() => setRole(null))
  useEffect(() => { refresh() }, [])
  const save = () => { setKey(draft.trim()); setDraft(''); setEdit(false); refresh(); setTimeout(() => location.reload(), 150) }
  return (
    <div className="side-card access">
      <b>Accès : {role ? ROLE_LABEL[role] ?? role : 'clé invalide'}</b>
      {role === 'public' && <span>Lecture seule. Une clé est nécessaire pour importer ou modifier.</span>}
      {edit ? <div className="key-row"><input type="password" placeholder="Clé d'accès" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} autoFocus />
        <button className="btn sm" onClick={save}>OK</button></div>
        : <button className="btn ghost sm" onClick={() => setEdit(true)}>{getKey() ? 'Changer de clé' : 'Saisir une clé'}</button>}
      {getKey() && !edit && <button className="btn ghost sm" onClick={() => { setKey(''); location.reload() }}>Se déconnecter</button>}
    </div>
  )
}

function Icon({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
}

export default function App() {
  const [tab, setTab] = useState<Tab>((location.hash.slice(1) as Tab) || 'home')
  const [clubId, setClubId] = useState<number | null>(null)
  const [playerId, setPlayerId] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => { location.hash = tab }, [tab])

  const go = (t: Tab) => { setTab(t); setOpen(false); window.scrollTo(0, 0) }
  const openPlayer = (id: number) => { setPlayerId(id); go('player') }
  const openClub = (id: number) => { setClubId(id); go('club') }

  return (
    <div className={`app shell ${open ? 'menu-open' : ''}`}>
      <header className="mobilebar">
        <button className="burger" aria-label="Ouvrir le menu" aria-expanded={open} onClick={() => setOpen(!open)}><span /><span /><span /></button>
        <div className="brand-mini"><i className="logo-dot" />FI</div>
        <span className="mobilebar-title">{TABS.find((t) => t.id === tab)?.label}</span>
      </header>
      <aside className="sidebar" aria-label="Navigation principale">
        <div className="brand"><i className="logo-dot" /><div><b>Football</b><span>Intelligence</span></div></div>
        <nav className="side-nav">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => go(t.id)}>
              <Icon d={ICONS[t.id]} /><span className="sn-text"><span>{t.label}</span><small>{t.hint}</small></span>
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <AccessKey />
          <div className="side-card"><b>Données de démo</b><span>Ligue fictive, aucune valeur réelle.</span></div>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <main>
        {tab === 'home' && <Home go={setTab} />}
        {tab === 'club' && <ClubPage clubId={clubId} setClubId={setClubId} openPlayer={openPlayer} />}
        {tab === 'player' && <PlayerPage playerId={playerId} setPlayerId={setPlayerId} openClub={openClub} />}
        {tab === 'scouting' && <ScoutingPage openPlayer={openPlayer} />}
        {tab === 'data' && <DataCenter />}
      </main>
    </div>
  )
}

function Home({ go }: { go: (t: Tab) => void }) {
  const [health, setHealth] = useState<Any | null>(null)
  const [hist, setHist] = useState<Any[]>([])
  const [counts, setCounts] = useState<Record<string, number | null>>({ clubs: null, players: null, matches: null, files: null })
  useEffect(() => {
    api.get('/health').then(setHealth); api.get('/analyses?limit=8').then(setHist)
    Promise.all([api.get('/clubs'), api.get('/players'), api.get('/matches'), api.get('/files')])
      .then(([c, p, m, f]) => setCounts({ clubs: c.length, players: p.length, matches: m.length, files: f.files.length }))
  }, [])
  const tiles: { t: Tab; title: string; text: string }[] = [
    { t: 'club', title: 'Club Intelligence', text: 'Offensive, défense, tactique, effectif, physique collectif' },
    { t: 'player', title: 'Player Intelligence', text: 'Cartes, notes par poste, GPS, vidéo, rapport' },
    { t: 'scouting', title: 'Scouting', text: 'Shortlist, adéquation tactique, profils similaires' },
    { t: 'data', title: 'Data Center', text: 'Stats, événements, GPS, vidéos' },
  ]
  return (
    <div className="bento">
      <section className="tile tile-hero b-w8 b-h2">
        <span className="eyebrow">Football Intelligence</span>
        <h1>Analyse footballistique<br /><em>traçable</em>.</h1>
        <p>Statistiques, GPS, événements et vidéo croisés dans un moteur de calcul. Chaque résultat indique sa nature, son indice de confiance et ses limites.</p>
        <div className="actions">
          <button className="btn" onClick={() => go('player')}>Ouvrir un joueur →</button>
          <button className="btn ghost" onClick={() => go('data')}>Importer des données</button>
        </div>
      </section>
      {(['clubs', 'players', 'matches', 'files'] as const).map((k, i) => (
        <div key={k} className={`tile tile-stat b-w2 b-h1 ${i === 0 ? 'tile-accent' : ''}`}>
          <span className="eyebrow">{{ clubs: 'Clubs', players: 'Joueurs', matches: 'Matchs', files: 'Fichiers importés' }[k]}</span>
          <b className="big-num">{counts[k] ?? '—'}</b>
        </div>))}
      {tiles.map((x) => (
        <button key={x.t} className="tile tile-link b-w3 b-h2" onClick={() => go(x.t)}>
          <span className="tl-arrow">↗</span><b>{x.title}</b><span>{x.text}</span>
        </button>))}
      <Card title="État des moteurs" span={2}>
        <table className="tbl"><tbody>
          <tr><td>Statistical Intelligence</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">CSV / Excel / JSON, reconnaissance des colonnes, contrôles d'incohérence</td></tr>
          <tr><td>GPS & Performance Tracking</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">OpenField-like, résumés STATSports-like, Polar, GPX, TCX, FIT ; zones, sprints, acc/déc, ACWR, alertes</td></tr>
          <tr><td>Data Fusion Engine</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">Synchronisation événements ↔ GPS par horodatage des coups d'envoi</td></tr>
          <tr><td>Video Intelligence</td><td><span className="badge s-partial">partiel</span></td><td className="small muted">Ingestion, chronologie manuelle. Vision par ordinateur : {health ? (health.video_runtime.opencv ? 'OpenCV présent' : 'non installée') : '…'}</td></tr>
          <tr><td>Connecteurs (Opta, StatsBomb…)</td><td><span className="badge">préparés</span></td><td className="small muted">Nécessitent licences et clés API</td></tr>
          <tr><td>Authentification</td><td><span className="badge">{health?.auth ?? '…'}</span></td><td className="small muted">Clés API avec rôles ; isolation multi-clubs à venir</td></tr>
        </tbody></table>
      </Card>
      <Card title="Analyses récentes">
        {hist.length ? <ul className="hist">{hist.map((h) => <li key={h.id}><span className="badge">{h.kind}</span> {h.title ?? `#${h.target_id ?? ''}`} <span className="muted small">confiance {fmt(h.confidence, 0)} · {new Date(h.created_at).toLocaleString('fr-FR')}</span></li>)}</ul>
          : <div className="muted small">Aucune analyse pour l'instant.</div>}
      </Card>
    </div>
  )
}
