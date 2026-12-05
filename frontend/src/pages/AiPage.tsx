import { useEffect, useMemo, useRef, useState } from 'react'
import { analyseVideo, estimate, type AnalysisResult } from '../ai/video'
import { friendlyError, getAnthropicKey, hasKey, setAnthropicKey, testKey } from '../ai/claude'
import { api, fmt, type Any } from '../api'
import { videoUrl } from '../engine'
import { Card, Empty } from '../ui'

const SB = 'https://raw.githubusercontent.com/statsbomb/open-data/master/data'
const ROLE_OF: Record<string, string> = { GK: 'GK', CB: 'CB', LB: 'FB', RB: 'FB', LWB: 'FB', RWB: 'FB', DM: 'DM', CM: 'CM', AM: 'AM', LW: 'W', RW: 'W', LM: 'W', RM: 'W', ST: 'ST', CF: 'ST', SS: 'ST' }
const roleOf = (pos?: string | null) => (pos ? ROLE_OF[pos.split(/[,/ ]/)[0].toUpperCase()] : undefined)

/** Données → Matchs StatsBomb (free, no AI key). */
export function StatsBombPage() {
  return <div className="grid"><StatsBombUpdater /></div>
}

/** Analyste IA → Clé Claude: optional paid key, what it unlocks. */
export function ClaudePage() {
  return (
    <div className="grid">
      <ApiKey onChange={() => undefined} />
      <Card title="À quoi sert la clé Claude" span={2} sub="Tout le reste de l'application fonctionne sans elle, gratuitement.">
        <ul className="limits">
          <li><b>Analyse vidéo par Claude</b> (Vidéo → Analyse par Claude) : description d'images extraites de vos vidéos, actions horodatées à valider.</li>
          <li><b>Compétences non mesurables par les statistiques</b> (appels, placement, jeu dos au but…) : estimées à partir de la vidéo, affichées à part de la note.</li>
          <li><b>Rapport rédigé</b> : onglet « Scouting Report » d'une fiche joueur.</li>
        </ul>
        <p className="small warn">Facturé à l'usage par Anthropic sur votre clé. La clé est enregistrée en clair dans ce navigateur : ne l'utilisez pas sur un ordinateur partagé.</p>
        <p className="muted small">Claude ne voit que ce que vous lui envoyez (images et faits calculés). Tout résultat IA est étiqueté « IA » et peut être validé ou rejeté.</p>
      </Card>
    </div>
  )
}

/** Vidéo → Analyse par Claude. */
export function VideoAiPage() {
  const [keyed] = useState(hasKey())
  return <div className="grid"><VideoAnalysis keyed={keyed} /></div>
}

function ApiKey({ onChange }: { onChange: (k: boolean) => void }) {
  const [draft, setDraft] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const k = getAnthropicKey()
  return (
    <Card title="Clé API Claude (optionnel, payant)">
      <p className="small">{k ? <>Clé enregistrée : <code>{k.slice(0, 10)}…{k.slice(-4)}</code></> : 'Aucune clé enregistrée.'}</p>
      <div className="key-row"><input id="ai-key" type="password" placeholder="sk-ant-…" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button className="btn sm" disabled={!draft} onClick={() => { setAnthropicKey(draft); setDraft(''); onChange(true); setMsg('Clé enregistrée dans ce navigateur.') }}>Enregistrer</button></div>
      <div className="actions">
        <button className="btn ghost sm" disabled={!k || busy} onClick={async () => { setBusy(true); try { setMsg(await testKey()) } catch (e) { setMsg(friendlyError(e)) } setBusy(false) }}>Tester la clé</button>
        {k && <button className="btn ghost sm danger" onClick={() => { setAnthropicKey(''); onChange(false); setMsg('Clé supprimée.') }}>Supprimer la clé</button>}
      </div>
      {msg && <div className="small">{msg}</div>}
      <p className="muted small">Créez une clé sur console.anthropic.com (facturation à l'usage). Elle reste dans ce navigateur et n'est envoyée qu'à api.anthropic.com. Ne l'utilisez pas sur un ordinateur partagé.</p>
    </Card>
  )
}

/** Downloads one StatsBomb Open Data match (events + lineups) and imports it into the engine. */
export async function importStatsBombMatch(m: Any, competition: string, season: string, eventTeams: string[] | null = null, force = false) {
  const [events, lineups] = await Promise.all([
    fetch(`${SB}/events/${m.match_id}.json`).then((r) => r.json()), fetch(`${SB}/lineups/${m.match_id}.json`).then((r) => r.json())])
  for (const e of events) { if (e.tactics) delete e.tactics.lineup; delete e.related_events }
  return api.post('/connectors/statsbomb/match', { match: m, events, lineups, competition, season, event_teams: eventTeams, force })
}

/** One-click demo content: the 64 matches of the 2022 FIFA World Cup (StatsBomb Open Data, free). */
export async function importWorldCup2022(onProgress: (done: number, total: number, label: string) => void, stop?: { current: boolean }) {
  const matches: Any[] = await fetch(`${SB}/matches/43/106.json`).then((r) => r.json())
  matches.sort((a, b) => a.match_date.localeCompare(b.match_date))
  let failed = 0
  for (let i = 0; i < matches.length; i++) {
    if (stop?.current) break
    const m = matches[i]
    const label = `${m.home_team.home_team_name} ${m.home_score}-${m.away_score} ${m.away_team.away_team_name}`
    try { await importStatsBombMatch(m, 'FIFA World Cup', '2022') } catch { failed++ }
    onProgress(i + 1, matches.length, label)
  }
  return { total: matches.length, failed }
}

function StatsBombUpdater() {
  const [comps, setComps] = useState<Any[]>([])
  const [sel, setSel] = useState('')
  const [matches, setMatches] = useState<Any[]>([])
  const [team, setTeam] = useState('')
  const [eventsFor, setEventsFor] = useState<'team' | 'all'>('all')
  const [force, setForce] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [pct, setPct] = useState(0)
  const [busy, setBusy] = useState(false)
  const stop = useRef(false)
  useEffect(() => { fetch(`${SB}/competitions.json`).then((r) => r.json()).then(setComps).catch(() => setLog(['Impossible de joindre StatsBomb Open Data (connexion ?).'])) }, [])
  const comp = comps.find((c) => `${c.competition_id}/${c.season_id}` === sel)
  useEffect(() => {
    setMatches([]); setTeam('')
    if (sel) fetch(`${SB}/matches/${sel}.json`).then((r) => r.json()).then((m) => setMatches(m.sort((a: Any, b: Any) => a.match_date.localeCompare(b.match_date))))
  }, [sel])
  const teams = useMemo(() => [...new Set(matches.flatMap((m) => [m.home_team.home_team_name, m.away_team.away_team_name]))].sort(), [matches])
  const chosen = team ? matches.filter((m) => m.home_team.home_team_name === team || m.away_team.away_team_name === team) : matches
  const run = async () => {
    setBusy(true); stop.current = false; setLog([]); setPct(0)
    let ok = 0, skipped = 0
    for (let i = 0; i < chosen.length; i++) {
      if (stop.current) { setLog((l) => [...l, 'Interrompu.']); break }
      const m = chosen[i]
      const label = `${m.match_date} ${m.home_team.home_team_name} ${m.home_score}-${m.away_score} ${m.away_team.away_team_name}`
      try {
        const r = await importStatsBombMatch(m, comp.competition_name, comp.season_name, eventsFor === 'team' && team ? [team] : null, force)
        if (r.status === 'already_imported') { skipped++; setLog((l) => [...l, `= ${label} (déjà importé)`]) } else { ok++; setLog((l) => [...l, `${force ? '↻' : '✓'} ${label}`]) }
      } catch (e) { setLog((l) => [...l, `✗ ${label} : ${String(e)}`]) }
      setPct(Math.round(((i + 1) / chosen.length) * 100))
    }
    setLog((l) => [...l, `Terminé : ${ok} match(s) importé(s), ${skipped} déjà présent(s).`])
    setBusy(false)
  }
  return (
    <Card title="Mettre à jour les statistiques — StatsBomb Open Data" span={3}>
      <div className="form-col">
        <label>Compétition et saison<select id="sb-comp" value={sel} onChange={(e) => setSel(e.target.value)}><option value="">Choisir…</option>
          {comps.map((c) => <option key={`${c.competition_id}/${c.season_id}`} value={`${c.competition_id}/${c.season_id}`}>{c.competition_name} — {c.season_name} ({c.country_name})</option>)}</select></label>
        <label>Équipe (conseillé : limite le volume)<select id="sb-team" value={team} onChange={(e) => setTeam(e.target.value)} disabled={!matches.length}><option value="">Toutes les équipes</option>
          {teams.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>Événements localisés (cartes)<select id="sb-events" value={eventsFor} onChange={(e) => setEventsFor(e.target.value as 'team' | 'all')}>
          <option value="all">Pour les deux équipes (Match Center complet)</option><option value="team">Seulement pour l'équipe choisie</option></select></label>
        <label className="check"><input id="sb-force" type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Réimporter les matchs déjà présents (remplace leurs données par la version détaillée : pression, positions au moment des tirs, fautes, arrêts)</label>
      </div>
      <div className="actions">
        <button className="btn" disabled={!chosen.length || busy} onClick={run}>{busy ? `Import… ${pct} %` : `Importer ${chosen.length || ''} match(s)`}</button>
        {busy && <button className="btn ghost" onClick={() => { stop.current = true }}>Interrompre</button>}
      </div>
      {busy && <div className="boot-bar"><i style={{ width: `${pct}%` }} /></div>}
      {log.length > 0 && <pre className="log">{log.slice(-12).join('\n')}</pre>}
      <p className="muted small">Données fournies par StatsBomb (Hudl) sous licence Open Data, à créditer en cas de publication. Couverture partielle (compétitions et saisons choisies par StatsBomb, pas de saison en cours). Un match déjà importé n'est pas dupliqué. Environ 3 Mo téléchargés par match.</p>
    </Card>
  )
}

function VideoAnalysis({ keyed }: { keyed: boolean }) {
  const [videos, setVideos] = useState<Any[]>([])
  const [players, setPlayers] = useState<Any[]>([])
  const [roles, setRoles] = useState<Any>({})
  const [f, setF] = useState<Any>({ from: '0:00', to: '2:00', step: 3, batch: 10, shirt: '', color: '' })
  const [progress, setProgress] = useState<{ msg: string; pct: number } | null>(null)
  const [res, setRes] = useState<AnalysisResult | null>(null)
  const [err, setErr] = useState('')
  const signal = useRef({ cancelled: false })
  useEffect(() => { api.get('/videos').then((v) => setVideos(v.filter((x: Any) => x.meta?.size_bytes))); api.get('/players?limit=20000').then((l: Any[]) => setPlayers([...l].sort((a, b) => (a.short_name ?? a.name).localeCompare(b.short_name ?? b.name, 'fr')))); api.get('/ratings/roles').then(setRoles) }, [])
  const sec = (s: string) => { const [m, ss] = String(s).split(':').map(Number); return (m || 0) * 60 + (ss || 0) }
  const player = players.find((p) => String(p.id) === String(f.player))
  const role = roleOf(player?.position)
  const comps: string[] = role && roles[role] ? roles[role].video_competences : []
  const est = estimate(Math.max(0, sec(f.to) - sec(f.from)), +f.step || 3, +f.batch || 10)
  const run = async () => {
    setErr(''); setRes(null); signal.current = { cancelled: false }
    try {
      const src = await videoUrl(+f.video)
      if (!src) throw new Error('Fichier vidéo introuvable dans ce navigateur.')
      const r = await analyseVideo({ src, from: sec(f.from), to: sec(f.to), step: +f.step, batch: +f.batch, signal: signal.current,
        target: { name: player?.name ?? '', shirt: f.shirt, teamColor: f.color, role: player?.position ?? '', competences: comps },
        onProgress: (msg, pct) => setProgress({ msg, pct }) })
      await api.post('/ai/video-analysis', { video_id: +f.video, player_id: player ? player.id : null, match_id: null,
        model: r.model, actions: r.actions, competences: r.competences })
      setRes(r)
    } catch (e) { setErr(friendlyError(e)) }
    setProgress(null)
  }
  return (
    <Card title="Analyse vidéo par IA" span={3}>
      {!keyed && <div className="warn small">Ajoutez votre clé Claude dans « Analyste IA → Clé Claude » pour activer l'analyse vidéo.</div>}
      {!videos.length ? <Empty>Importez d'abord une vidéo (MP4, MOV, WebM) dans « Données → Importer des fichiers ».</Empty> : <>
        <div className="form-col">
          <label>Vidéo<select id="v-video" value={f.video ?? ''} onChange={(e) => setF({ ...f, video: e.target.value })}><option value="">—</option>{videos.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}</select></label>
          <label>Joueur ciblé<select id="v-player" value={f.player ?? ''} onChange={(e) => setF({ ...f, player: e.target.value })}><option value="">Aucun (analyse collective)</option>{players.map((p) => <option key={p.id} value={p.id} title={p.name}>{p.short_name ?? p.name} ({p.position ?? '?'})</option>)}</select></label>
          <label>Numéro de maillot<input id="v-shirt" value={f.shirt} onChange={(e) => setF({ ...f, shirt: e.target.value })} placeholder="ex. 7" /></label>
          <label>Couleur du maillot de son équipe<input id="v-color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} placeholder="ex. rouge et blanc" /></label>
          <label>Début (min:s)<input id="v-from" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label>Fin (min:s)<input id="v-to" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label>Une image toutes les (s)<input id="v-step" type="number" min={1} value={f.step} onChange={(e) => setF({ ...f, step: e.target.value })} /></label>
          <label>Images par requête<input id="v-batch" type="number" min={2} max={20} value={f.batch} onChange={(e) => setF({ ...f, batch: e.target.value })} /></label>
        </div>
        <div className="small">Compétences évaluées : {comps.length ? comps.join(', ') : 'aucune (choisissez un joueur dont le poste est connu)'}.</div>
        <div className="small">Estimation : {est.frames} images, {est.requests} requête(s), environ <b>{fmt(est.costUsd, 2)} $</b> (tarif Claude Opus 5.5).</div>
        <div className="actions">
          <button className="btn" disabled={!keyed || !f.video || !!progress} onClick={run}>Lancer l'analyse</button>
          {progress && <button className="btn ghost" onClick={() => { signal.current.cancelled = true }}>Interrompre</button>}
        </div>
        {progress && <><div className="small">{progress.msg}</div><div className="boot-bar"><i style={{ width: `${progress.pct}%` }} /></div></>}
        {err && <div className="error">{err}</div>}
        {res && <div className="ai-result">
          <div className="small"><span className="dc dc-ai_generated">IA</span> {res.actions.length} action(s) ajoutée(s) à la bibliothèque vidéo (à valider dans l'onglet Video du joueur) · {res.frames} images · coût réel {fmt(res.usage.costUsd, 3)} $</div>
          <table className="tbl"><thead><tr><th>Compétence</th><th className="num">Estimation IA</th><th className="num">Situations</th><th>Justification</th></tr></thead>
            <tbody>{res.competences.map((c) => <tr key={c.competence}><td>{c.competence}</td><td className="num">{c.score ?? 'non observable'}</td><td className="num">{c.observations}</td><td className="small">{c.rationale}</td></tr>)}</tbody></table>
          {res.limits.map((l) => <div key={l} className="warn small">ⓘ {l}</div>)}
        </div>}
        <p className="muted small">L'IA analyse des instantanés, pas un suivi continu : un appel ou un placement entre deux images peut lui échapper. Les estimations sont rangées à part des notes statistiques et marquées « IA ».</p>
      </>}
    </Card>
  )
}
