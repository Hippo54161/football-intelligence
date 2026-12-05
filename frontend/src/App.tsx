import { useEffect, useRef, useState } from 'react'
import { api, fmt, type Any } from './api'
import { backupWorkspace, onEngineStatus, restoreWorkspace, saveBlob, startEngine, wipeWorkspace, type EngineStatus } from './engine'
import ClubPage from './pages/ClubPage'
import { ClaudePage, StatsBombPage, VideoAiPage, importWorldCup2022 } from './pages/AiPage'
import AnalystPage, { SourcesPage } from './pages/AnalystPage'
import MatchCenter from './pages/MatchCenter'
import VideoCoding from './pages/VideoCoding'
import VisionPage from './pages/VisionPage'
import DataCenter from './pages/DataCenter'
import PlayerPage from './pages/PlayerPage'
import ScoutingPage from './pages/ScoutingPage'
import { Card } from './ui'
import { GlossaryDrawer } from './glossary'

/** Pages (one per URL hash). Sections group them in the side menu; a section with several pages shows sub-tabs. */
type Tab = 'home' | 'match' | 'club' | 'player' | 'scouting' | 'coding' | 'vision' | 'videoai' | 'analyst' | 'claude' | 'data' | 'statsbomb' | 'sources'
type SectionId = 'home' | 'match' | 'club' | 'players' | 'video' | 'ia' | 'donnees'
const SECTIONS: { id: SectionId; label: string; hint: string; icon: string; pages: { id: Tab; label: string }[] }[] = [
  { id: 'home', label: 'Accueil', hint: 'Vue d\'ensemble', icon: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', pages: [{ id: 'home', label: 'Accueil' }] },
  { id: 'match', label: 'Match Center', hint: 'Un match, les deux équipes', icon: 'M3 5h18v14H3zM12 5v14M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM3 9h3v6H3M21 9h-3v6h3', pages: [{ id: 'match', label: 'Match Center' }] },
  { id: 'club', label: 'Clubs', hint: 'Performance collective', icon: 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z', pages: [{ id: 'club', label: 'Clubs' }] },
  { id: 'players', label: 'Joueurs', hint: 'Fiches, comparaison, scouting', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0',
    pages: [{ id: 'player', label: 'Fiche joueur' }, { id: 'scouting', label: 'Scouting' }] },
  { id: 'video', label: 'Vidéo', hint: 'Codage, détection, analyse', icon: 'M4 5h16v14H4zM10 9l5 3-5 3z',
    pages: [{ id: 'coding', label: 'Codage manuel' }, { id: 'vision', label: 'Détection automatique' }, { id: 'videoai', label: 'Analyse par Claude (payant)' }] },
  { id: 'ia', label: 'Analyste IA', hint: 'Questions en français', icon: 'M4 5h16v11H8l-4 4zM8 13V10M12 13V8M16 13v-2',
    pages: [{ id: 'analyst', label: 'Poser une question' }, { id: 'claude', label: 'Clé Claude (optionnel)' }] },
  { id: 'donnees', label: 'Données', hint: 'Imports, StatsBomb, sources', icon: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
    pages: [{ id: 'data', label: 'Importer des fichiers' }, { id: 'statsbomb', label: 'Matchs StatsBomb (gratuit)' }, { id: 'sources', label: 'Sources' }] },
]
const PAGES = SECTIONS.flatMap((s) => s.pages.map((p) => p.id))
const sectionOf = (t: Tab) => SECTIONS.find((s) => s.pages.some((p) => p.id === t)) ?? SECTIONS[0]
/** Old addresses keep working. */
const ALIASES: Record<string, Tab> = { ai: 'statsbomb' }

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

function EngineProgress({ s }: { s: EngineStatus | null }) {
  return (
    <div className="side-card engine-card">
      <b>Moteur d'analyse</b>
      <span>{s?.text ?? 'Démarrage…'}</span>
      <div className="boot-bar"><i style={{ width: `${Math.max(4, s?.progress ?? 0)}%` }} /></div>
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
  const fromHash = (): Tab => { const h = location.hash.slice(1); return ALIASES[h] ?? (PAGES.includes(h as Tab) ? (h as Tab) : 'home') }
  const [tab, setTab] = useState<Tab>(fromHash)
  // Once opened, the detection page stays mounted (hidden) so a running analysis survives tab changes.
  const [visionOpened, setVisionOpened] = useState(false)
  useEffect(() => { if (tab === 'vision') setVisionOpened(true) }, [tab])
  const [clubId, setClubId] = useState<number | null>(null)
  const [playerId, setPlayerId] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [glossary, setGlossary] = useState(false)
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

  // The interface shows at once; pages fill in when the engine answers (their requests wait for it).
  if (engine?.fatal) return <Boot s={engine} />
  return (
    <div className={`app shell ${open ? 'menu-open' : ''}`}>
      <header className="mobilebar">
        <button className="burger" aria-label="Ouvrir le menu" aria-expanded={open} onClick={() => setOpen(!open)}><span /><span /><span /></button>
        <div className="brand-mini"><i className="logo-dot" />FI</div>
        <span className="mobilebar-title">{sectionOf(tab).label}</span>
      </header>
      <aside className="sidebar" aria-label="Navigation principale">
        <div className="brand"><i className="logo-dot" /><div><b>Football</b><span>Intelligence</span></div></div>
        <nav className="side-nav">
          {SECTIONS.map((sec) => {
            const on = sectionOf(tab).id === sec.id
            return (
              <button key={sec.id} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={() => go(on ? tab : sec.pages[0].id)}>
                <Icon d={sec.icon} /><span className="sn-text"><span>{sec.label}</span><small>{sec.hint}</small></span>
              </button>)
          })}
        </nav>
        <div className="side-foot">
          <button className="btn ghost sm gl-open" onClick={() => { setGlossary(true); setOpen(false) }}>📖 Glossaire des indicateurs</button>
          {!engine?.ready && <EngineProgress s={engine} />}
          <Storage />
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      {glossary && <GlossaryDrawer onClose={() => setGlossary(false)} />}
      <main>
        {!engine?.ready && <div className="engine-pill" role="status"><i style={{ width: `${Math.max(6, engine?.progress ?? 0)}%` }} /><span>Démarrage du moteur d'analyse… {engine?.progress ?? 0} %</span></div>}
        {sectionOf(tab).pages.length > 1 && (
          <nav className="section-tabs" aria-label={sectionOf(tab).label}>
            <span className="eyebrow">{sectionOf(tab).label}</span>
            {sectionOf(tab).pages.map((p) => <button key={p.id} className={tab === p.id ? 'on' : ''} aria-current={tab === p.id ? 'page' : undefined} onClick={() => go(p.id)}>{p.label}</button>)}
          </nav>)}
        {tab === 'home' && <Home go={setTab} />}
        {tab === 'match' && <MatchCenter />}
        {tab === 'club' && <ClubPage clubId={clubId} setClubId={setClubId} openPlayer={openPlayer} />}
        {tab === 'player' && <PlayerPage playerId={playerId} setPlayerId={setPlayerId} openClub={openClub} />}
        {tab === 'scouting' && <ScoutingPage openPlayer={openPlayer} />}
        {tab === 'data' && <DataCenter />}
        {tab === 'coding' && <VideoCoding />}
        {(visionOpened || tab === 'vision') && <div hidden={tab !== 'vision'}><VisionPage /></div>}
        {tab === 'videoai' && <VideoAiPage />}
        {tab === 'analyst' && <AnalystPage />}
        {tab === 'claude' && <ClaudePage />}
        {tab === 'statsbomb' && <StatsBombPage />}
        {tab === 'sources' && <SourcesPage />}
      </main>
    </div>
  )
}

function Home({ go }: { go: (t: Tab) => void }) {
  const [health, setHealth] = useState<Any | null>(null)
  const [hist, setHist] = useState<Any[]>([])
  const [counts, setCounts] = useState<Record<string, number | null>>({ clubs: null, players: null, matches: null, files: null })
  const loadCounts = () => Promise.all([api.get('/clubs'), api.get('/players?limit=20000'), api.get('/matches'), api.get('/files')])
    .then(([c, p, m, f]) => setCounts({ clubs: c.length, players: p.length, matches: m.length, files: f.files.length }))
  useEffect(() => {
    api.get('/health').then(setHealth); api.get('/analyses?limit=8').then(setHist)
    loadCounts()
  }, [])
  const tiles: { t: Tab; title: string; text: string }[] = [
    { t: 'match', title: 'Match Center', text: 'Un match, les deux équipes : xG, tirs, momentum, notes, joueur par joueur' },
    { t: 'club', title: 'Clubs', text: 'Offensive, défense, tactique, effectif, physique collectif' },
    { t: 'player', title: 'Joueurs', text: 'Cartes, notes par poste, GPS, vidéo, rapport' },
    { t: 'scouting', title: 'Scouting', text: 'Shortlist, adéquation tactique, profils similaires' },
    { t: 'statsbomb', title: 'Matchs StatsBomb', text: 'Importer gratuitement de vrais matchs (Coupe du monde, Euro, ligues…)' },
  ]
  return (
    <div className="bento">
      <section className="tile tile-hero b-w8 b-h2">
        <span className="eyebrow">Football Intelligence</span>
        <h1>Analyse footballistique<br /><em>traçable</em>.</h1>
        <p>Statistiques, GPS, événements et vidéo croisés dans un moteur de calcul qui tourne dans votre navigateur. Chaque résultat indique sa nature, son indice de confiance et ses limites.</p>
        <div className="actions">
          {counts.files === 0
            ? <button className="btn" onClick={() => document.getElementById('wc-loader')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Charger la Coupe du monde 2022 →</button>
            : <button className="btn" onClick={() => go('player')}>Ouvrir un joueur →</button>}
          <button className="btn ghost" onClick={() => go('statsbomb')}>Importer des matchs StatsBomb</button>
        </div>
      </section>
      {(['clubs', 'players', 'matches', 'files'] as const).map((k, i) => (
        <div key={k} className={`tile tile-stat b-w2 b-h1 ${i === 0 ? 'tile-accent' : ''}`}>
          <span className="eyebrow">{{ clubs: 'Clubs', players: 'Joueurs', matches: 'Matchs', files: 'Fichiers importés' }[k]}</span>
          <b className="big-num">{counts[k] ?? '—'}</b>
        </div>))}
      {counts.files === 0 && <WorldCupLoader onDone={loadCounts} go={go} />}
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
          <tr><td>StatsBomb Open Data</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">Import gratuit de vrais matchs (Données → Matchs StatsBomb)</td></tr>
          <tr><td>Analyste IA</td><td><span className="badge s-processed">opérationnel</span></td><td className="small muted">Questions en français → analyses ; modèle local optionnel (WebGPU / Ollama)</td></tr>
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

/** One click to fill an empty app with real data: the 64 matches of the 2022 World Cup (StatsBomb Open Data). */
function WorldCupLoader({ onDone, go }: { onDone: () => void; go: (t: Tab) => void }) {
  const [state, setState] = useState<{ done: number; total: number; label: string } | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const stop = useRef({ current: false }).current
  const run = async () => {
    setResult(null); stop.current = false; setState({ done: 0, total: 64, label: 'Liste des matchs…' })
    try {
      const r = await importWorldCup2022((done, total, label) => setState({ done, total, label }), stop)
      setResult(stop.current ? 'Chargement interrompu : relancez-le pour reprendre (les matchs déjà chargés ne sont pas refaits).'
        : r.failed ? `${r.total - r.failed} matchs chargés, ${r.failed} en échec (connexion ?) : relancez pour les compléter.` : '')
    } catch (e) { setResult(`Chargement impossible : ${String(e)}`) }
    setState(null); onDone()
  }
  const pct = state ? Math.round((state.done / state.total) * 100) : 0
  return (
    <section id="wc-loader" className="tile b-w12 b-h2 wc-loader">
      <span className="eyebrow">Démarrer en un clic</span>
      <h2>Charger la Coupe du monde 2022</h2>
      <p>Les 64 matchs, avec toutes les actions localisées (tirs, passes, pressing), les compositions, les notes et les fiches des joueurs.
        Données gratuites StatsBomb Open Data, téléchargées directement depuis leur dépôt public, environ 3 Mo par match. Compter 3 à 5 minutes ; l'application reste utilisable pendant le chargement.</p>
      {state ? <>
        <div className="boot-bar"><i style={{ width: `${Math.max(3, pct)}%` }} /></div>
        <div className="actions"><span className="small">{state.done}/{state.total} · {state.label}</span>
          <button className="btn ghost sm" onClick={() => { stop.current = true }}>Interrompre</button></div>
      </> : <div className="actions"><button className="btn" onClick={run}>Charger les 64 matchs</button>
        <button className="btn ghost" onClick={() => go('statsbomb')}>Choisir une autre compétition</button></div>}
      {result && <p className="small warn">{result}</p>}
      <p className="muted small">Données StatsBomb (Hudl), licence Open Data : à créditer en cas de publication. Rien n'est envoyé ailleurs : tout reste dans ce navigateur.</p>
    </section>
  )
}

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
        <button className="link" onClick={() => go('data')}> Aller à Données →</button></p>
    </section>
  )
}
