import { useEffect, useState } from 'react'
import { api, fmt, type Any } from './api'
import { backupWorkspace, onEngineStatus, restoreWorkspace, saveBlob, startEngine, wipeWorkspace, type EngineStatus } from './engine'
import ClubPage from './pages/ClubPage'
import AiPage from './pages/AiPage'
import AnalystPage from './pages/AnalystPage'
import MatchCenter from './pages/MatchCenter'
import VideoCoding from './pages/VideoCoding'
import VisionPage from './pages/VisionPage'
import DataCenter from './pages/DataCenter'
import PlayerPage from './pages/PlayerPage'
import ScoutingPage from './pages/ScoutingPage'
import { Card } from './ui'

type Tab = 'home' | 'match' | 'club' | 'player' | 'scouting' | 'data' | 'coding' | 'vision' | 'analyst' | 'ai'
const ICONS: Record<Tab, string> = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  match: 'M3 5h18v14H3zM12 5v14M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM3 9h3v6H3M21 9h-3v6h3',
  club: 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z',
  player: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0',
  scouting: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 17l-4.3-4.3',
  coding: 'M4 5h16v14H4zM10 9l5 3-5 3z',
  vision: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  analyst: 'M4 5h16v11H8l-4 4zM8 13V10M12 13V8M16 13v-2',
  ai: 'M12 2l2.4 5.6L20 10l-5.6 2.4L12 18l-2.4-5.6L4 10l5.6-2.4z M19 15l1 2 2 1-2 1-1 2-1-2-2-1 2-1z',
  data: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
}
const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: 'home', label: 'Accueil', hint: 'Vue d\'ensemble' }, { id: 'match', label: 'Match Center', hint: 'Un match, les deux équipes' }, { id: 'club', label: 'Club Intelligence', hint: 'Performance collective' },
  { id: 'player', label: 'Player Intelligence', hint: 'Performance individuelle' }, { id: 'scouting', label: 'Scouting', hint: 'Recrutement' },
  { id: 'data', label: 'Data Center', hint: 'Imports & sources' },
  { id: 'coding', label: 'Codage vidéo', hint: 'YouTube ou fichier → événements' }, { id: 'vision', label: 'Détection auto', hint: 'Fichier vidéo → joueurs, équipes, positions' }, { id: 'analyst', label: 'AI Football Analyst', hint: 'Questions → analyses (gratuit, local)' },
  { id: 'ai', label: 'Assistant IA', hint: 'StatsBomb gratuit · Claude optionnel (payant)' },
]

function Storage() {
  const [msg, setMsg] = useState('')
  const [confirmWipe, setConfirmWipe] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<void>, ok: string, reload = false) => {
    setBusy(true); setMsg('')
    try { await f(); setMsg(ok); if (reload) setTimeout(() => location.reload(), 600) } catch (e) { setMsg(String(e)) } finally { setBusy(false) }
  }
  return (
    <div className="side-card access">
      <b>Vos données</b>
      <span>Stockées uniquement dans ce navigateur. Sauvegardez-les régulièrement.</span>
      <button className="btn ghost sm" disabled={busy} onClick={() => run(backupWorkspace, 'Sauvegarde téléchargée.')}>Sauvegarder</button>
      <label className="btn ghost sm file-btn">Restaurer une sauvegarde
        <input type="file" accept=".zip" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) run(() => restoreWorkspace(f), 'Sauvegarde restaurée.', true) }} />
      </label>
      {!confirmWipe ? <button className="btn ghost sm danger" disabled={busy} onClick={() => setConfirmWipe(true)}>Tout effacer…</button>
        : <div className="confirm"><span>Effacer définitivement toutes les données de ce navigateur ?</span>
          <div className="key-row"><button className="btn sm danger-solid" onClick={() => run(wipeWorkspace, 'Données effacées.', true)}>Effacer</button>
            <button className="btn ghost sm" onClick={() => setConfirmWipe(false)}>Annuler</button></div></div>}
      {msg && <span className="small">{msg}</span>}
    </div>
  )
}

function Boot({ s }: { s: EngineStatus }) {
  return (
    <div className="boot">
      <div className="boot-card">
        <i className="logo-dot" />
        <h1>Football Intelligence</h1>
        {s.fatal ? <>
          <p className="error">Le moteur d'analyse n'a pas pu démarrer : {s.fatal}</p>
          <p className="muted small">Vérifiez la connexion Internet (le premier chargement télécharge le moteur) puis rechargez la page. Navigateurs conseillés : Chrome, Edge, Firefox ou Safari récents.</p>
        </> : <>
          <p>{s.text}</p>
          <div className="boot-bar"><i style={{ width: `${Math.max(4, s.progress)}%` }} /></div>
          <p className="muted small">Tout s'exécute dans votre navigateur : aucune donnée n'est envoyée à un serveur.</p>
        </>}
      </div>
    </div>
  )
}

function Icon({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
}

export default function App() {
  const fromHash = (): Tab => (TABS.some((t) => t.id === location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : 'home')
  const [tab, setTab] = useState<Tab>(fromHash)
  // Once opened, the detection page stays mounted (hidden) so a running analysis survives tab changes.
  const [visionOpened, setVisionOpened] = useState(false)
  useEffect(() => { if (tab === 'vision') setVisionOpened(true) }, [tab])
  const [clubId, setClubId] = useState<number | null>(null)
  const [playerId, setPlayerId] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [engine, setEngine] = useState<EngineStatus | null>(null)
  useEffect(() => { location.hash = tab }, [tab])
  useEffect(() => { const h = () => setTab(fromHash()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h) }, [])
  useEffect(() => { const off = onEngineStatus(setEngine); startEngine(); return off }, [])

  const go = (t: Tab) => { setTab(t); setOpen(false); window.scrollTo(0, 0) }
  const openPlayer = (id: number) => { setPlayerId(id); go('player') }
  const openClub = (id: number) => { setClubId(id); go('club') }
  useEffect(() => {
    const h = (e: Event) => { const id = (e as CustomEvent<number>).detail; setClubId(id); setTab('club'); window.scrollTo(0, 0) }
    window.addEventListener('fi:open-club', h); return () => window.removeEventListener('fi:open-club', h)
  }, [])

  if (!engine?.ready) return <Boot s={engine ?? { text: 'Démarrage…', progress: 0, ready: false }} />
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
          <Storage />
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <main>
        {tab === 'home' && <Home go={setTab} />}
        {tab === 'match' && <MatchCenter />}
        {tab === 'club' && <ClubPage clubId={clubId} setClubId={setClubId} openPlayer={openPlayer} />}
        {tab === 'player' && <PlayerPage playerId={playerId} setPlayerId={setPlayerId} openClub={openClub} />}
        {tab === 'scouting' && <ScoutingPage openPlayer={openPlayer} />}
        {tab === 'data' && <DataCenter />}
        {tab === 'coding' && <VideoCoding />}
        {(visionOpened || tab === 'vision') && <div hidden={tab !== 'vision'}><VisionPage /></div>}
        {tab === 'analyst' && <AnalystPage />}
        {tab === 'ai' && <AiPage />}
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
    { t: 'match', title: 'Match Center', text: 'Un match, les deux équipes : xG, tirs, momentum, notes, joueur par joueur' },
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
        <p>Statistiques, GPS, événements et vidéo croisés dans un moteur de calcul qui tourne dans votre navigateur. Chaque résultat indique sa nature, son indice de confiance et ses limites.</p>
        <div className="actions">
          {counts.files === 0
            ? <button className="btn" onClick={() => go('data')}>Importer vos premiers fichiers →</button>
            : <button className="btn" onClick={() => go('player')}>Ouvrir un joueur →</button>}
          <button className="btn ghost" onClick={() => go('data')}>Data Center</button>
        </div>
      </section>
      {(['clubs', 'players', 'matches', 'files'] as const).map((k, i) => (
        <div key={k} className={`tile tile-stat b-w2 b-h1 ${i === 0 ? 'tile-accent' : ''}`}>
          <span className="eyebrow">{{ clubs: 'Clubs', players: 'Joueurs', matches: 'Matchs', files: 'Fichiers importés' }[k]}</span>
          <b className="big-num">{counts[k] ?? '—'}</b>
        </div>))}
      {counts.files === 0 && <GettingStarted go={go} />}
      {tiles.map((x) => (
        <button key={x.t} className={`tile tile-link ${x.t === 'match' ? 'b-w4' : 'b-w2'} b-h2`} onClick={() => go(x.t)}>
          <span className="tl-arrow">↗</span><b>{x.title}</b><span>{x.text}</span>
        </button>))}
      <Card title="État des moteurs" span={2} sub="Ce qui fonctionne aujourd'hui, ce qui est partiel et ce qui demande une licence.">
        <table className="tbl"><tbody>
          <tr><td>Statistical Intelligence</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">CSV / Excel / JSON, reconnaissance des colonnes, contrôles d'incohérence</td></tr>
          <tr><td>GPS & Performance Tracking</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">OpenField-like, résumés STATSports-like, Polar, GPX, TCX, FIT ; zones, sprints, acc/déc, ACWR, alertes</td></tr>
          <tr><td>Data Fusion Engine</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">Synchronisation événements ↔ GPS par horodatage des coups d'envoi</td></tr>
          <tr><td>Video Intelligence</td><td><span className="badge s-partial">partiel</span></td><td className="small muted">Ingestion, chronologie manuelle. Vision par ordinateur : {health ? (health.video_runtime.opencv ? 'OpenCV présent' : 'non installée') : '…'}</td></tr>
          <tr><td>StatsBomb Open Data</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">Import gratuit de vrais matchs (Assistant IA)</td></tr>
          <tr><td>AI Football Analyst</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">Questions en français → analyses ; modèle local optionnel (WebGPU / Ollama)</td></tr>
          <tr><td>Connecteurs (Opta, Wyscout…)</td><td><span className="badge">préparés</span></td><td className="small muted">Nécessitent licences et clés API</td></tr>
          <tr><td>Stockage</td><td><span className="badge s-processed">local</span></td><td className="small muted">Base de données et fichiers dans ce navigateur uniquement ; sauvegarde et restauration depuis la barre latérale</td></tr>
        </tbody></table>
      </Card>
      <Card title="Analyses récentes" sub="Derniers rapports générés, avec leur indice de confiance.">
        {hist.length ? <ul className="hist">{hist.map((h) => <li key={h.id}><span className="badge">{h.kind}</span> {h.title ?? `#${h.target_id ?? ''}`} <span className="muted small">confiance {fmt(h.confidence, 0)} · {new Date(h.created_at).toLocaleString('fr-FR')}</span></li>)}</ul>
          : <div className="muted small">Aucune analyse pour l'instant.</div>}
      </Card>
    </div>
  )
}

const TEMPLATES: { name: string; label: string; cols: string[]; note: string }[] = [
  { name: 'modele_stats_joueurs.csv', label: 'Statistiques joueurs (match par match)', note: 'Une ligne par joueur et par match',
    cols: ['Player', 'Squad', 'Pos', 'Age', 'Date', 'Opponent', 'Venue', 'Comp', 'Season', 'Starts', 'Min', 'Gls', 'Ast', 'PK', 'xG', 'npxG', 'xAG', 'Sh', 'SoT', 'KP',
      'PrgP', 'PrgC', 'Dribbles Completed', 'Dribbles Attempted', 'Touches in Box', 'Passes Completed', 'Passes Attempted', 'Tackles', 'Tackles Won', 'Int',
      'Recoveries', 'Duels', 'Duels Won', 'Aerials', 'Aerials Won', 'Pressures', 'Blocks', 'Errors', 'Yellow Cards', 'Red Cards'] },
  { name: 'modele_resultats_equipe.csv', label: 'Résultats et stats d\'équipe', note: 'Une ligne par équipe et par match',
    cols: ['Team', 'Opponent', 'Date', 'Venue', 'Competition', 'Season', 'Goals For', 'Goals Against', 'xG', 'xGA', 'Possession', 'Shots', 'SoT', 'Shots Against',
      'Passes Completed', 'Passes Attempted', 'Progressive Passes', 'Key Passes', 'Final Third Entries', 'Box Entries', 'Crosses', 'Set Piece Goals',
      'Tackles', 'Interceptions', 'Recoveries', 'Duels', 'Duels Won', 'Aerials', 'Aerials Won', 'Opp Passes', 'Def Actions', 'Formation', 'Coach'] },
  { name: 'modele_evenements.csv', label: 'Événements localisés (cartes)', note: 'x, y de 0 à 100, attaque vers la droite',
    cols: ['Date', 'Team', 'Opponent', 'Venue', 'Period', 'Minute', 'Second', 'Type', 'Player', 'Recipient', 'X', 'Y', 'End X', 'End Y', 'Outcome', 'xG',
      'Body Part', 'Situation', 'Key Pass', 'Assist'] },
  { name: 'modele_gps_resume.csv', label: 'GPS — résumé par séance', note: 'Les exports bruts Catapult, Polar, GPX, TCX, FIT sont aussi acceptés',
    cols: ['Player Name', 'Session Date', 'Session Title', 'Duration (min)', 'Total Distance (m)', 'Max Speed (km/h)', 'HSR Distance (m)',
      'Sprint Distance (m)', 'Sprints', 'Accelerations', 'Decelerations'] },
]

function GettingStarted({ go }: { go: (t: Tab) => void }) {
  return (
    <section className="tile b-w12 b-h3 start">
      <span className="eyebrow">Premiers pas</span>
      <h2>Votre espace est vide : importez vos vraies données</h2>
      <ol className="steps">
        <li><b>Résultats d'équipe</b> : construit le classement, les analyses de club et les prédictions.</li>
        <li><b>Statistiques joueurs</b> : profils, notes par poste, percentiles, comparaisons, scouting.</li>
        <li><b>Événements</b> (optionnel) : heatmaps, cartes de passes, de tirs, influence xT.</li>
        <li><b>GPS</b> (optionnel) : charge, vitesses, sprints, alertes.</li>
      </ol>
      <div className="templates">{TEMPLATES.map((t) => (
        <button key={t.name} className="btn ghost sm" title={t.note}
          onClick={() => saveBlob(new Blob(['\ufeff' + t.cols.join(',') + '\n'], { type: 'text/csv' }), t.name)}>⤓ {t.label}</button>))}
      </div>
      <p className="muted small">Modèles vides (en-têtes uniquement). Les noms de colonnes de FBref, StatsBomb, Wyscout ou en français sont aussi reconnus automatiquement.
        <button className="link" onClick={() => go('data')}> Aller au Data Center →</button></p>
    </section>
  )
}
