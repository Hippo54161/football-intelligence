import { useEffect, useMemo, useRef, useState } from 'react'
import { api, fmt, type Any } from '../api'
import { execute, type Answer, type Block } from '../analyst/executor'
import { INTENT_LABEL, parseQuestion, type Entity } from '../analyst/intents'
import { chooseModels, detectHardware, detectOllama, interpret, llmReady, loadWebLLM, planWithLlm, selectOllama, type Hardware, type LlmStatus, type ModelChoice } from '../analyst/llm'
import { GroupedBars, PercentileRadar, SeriesLine } from '../charts'
import { DefensiveMapView, HeatLayer, mx, my, PassMapView, Pitch, ShotMapView } from '../pitch'
import { Card, Empty, Limits } from '../ui'
import { ensurePhotos } from '../photos'

type Turn = { q: string; a?: Answer; text?: string | null; error?: string; pending?: boolean }

export default function AnalystPage() {
  const [players, setPlayers] = useState<Entity[]>([])
  const [clubs, setClubs] = useState<Entity[]>([])
  const [turns, setTurns] = useState<Turn[]>([])
  const [q, setQ] = useState('')
  const [llm, setLlm] = useState<LlmStatus>({ state: 'none', reason: 'Mode règles : aucun modèle chargé.' })
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.get('/players?limit=20000').then((p) => setPlayers(p.map((x: Any) => ({ id: x.id, name: x.short_name ?? x.name, names: [x.short_name, x.name].filter(Boolean) }))))
    api.get('/clubs').then((c) => setClubs(c.map((x: Any) => ({ id: x.id, name: x.name }))))
  }, [])
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [turns])

  const names = useMemo(() => new Map(players.map((p) => [p.id, p.name])), [players])
  const clubNames = useMemo(() => new Map(clubs.map((c) => [c.id, c.name])), [clubs])
  // Suggestions from the most recent match: its two best-rated players and its two teams.
  const [recent, setRecent] = useState<{ p1?: string; p2?: string; c1?: string; c2?: string } | null>(null)
  useEffect(() => {
    api.get('/match-center/matches').then(async (l: Any[]) => {
      if (!l.length) { setRecent({}); return }
      const d = await api.get(`/matches/${l[0].id}/center`)
      const best = (side: string) => [...(d.lineups?.[side] ?? [])].sort((a: Any, b: Any) => (b.rating ?? 0) - (a.rating ?? 0))[0]?.name
      setRecent({ p1: best('home'), p2: best('away'), c1: d.match?.home?.name, c2: d.match?.away?.name })
    }).catch(() => setRecent({}))
  }, [])
  const suggestions = useMemo(() => {
    if (recent?.p1 || recent?.c1) {
      const { p1, p2, c1, c2 } = recent
      return [p1 && `Heatmap de ${p1} sur ses 5 derniers matchs`, p1 && p2 && `Compare ${p1} et ${p2}`, p1 && `Évolution de ${p1}`,
        p2 && `Zones de pressing de ${p2}`, c1 && `Quels sont les points faibles ${/^[aeiouyéèêàâîïôûAEIOUYÉ]/.test(c1) ? 'd’' : 'de '}${c1} ?`, c2 && `Schéma tactique de ${c2}`].filter(Boolean) as string[]
    }
    if (recent === null) return []   // latest match still loading: no placeholder names
    const p = players[0]?.name, p2 = players[1]?.name, c = clubs[0]?.name
    return [p && `Heatmap de ${p} sur ses 5 derniers matchs`, p && `Zones de pressing de ${p}`, p && p2 && `Compare ${p} et ${p2}`,
      p && `Évolution de ${p}`, c && `Quels sont les points faibles de ${c} ?`, c && `Schéma tactique de ${c}`].filter(Boolean) as string[]
  }, [players, clubs, recent])

  async function ask(question: string) {
    if (!question.trim()) return
    setQ('')
    const idx = turns.length
    setTurns((t) => [...t, { q: question, pending: true }])
    const update = (patch: Partial<Turn>) => setTurns((t) => t.map((x, i) => (i === idx ? { ...x, ...patch } : x)))
    try {
      let plan = parseQuestion(question, players, clubs)
      if (plan.confidence < 0.6 && llmReady()) {
        const p2 = await planWithLlm(question, players, clubs).catch(() => null)
        if (p2 && (p2.players.length || p2.clubs.length) && p2.intent !== 'help') plan = p2
      }
      if (plan.intent === 'help') {
        update({ pending: false, error: 'Je n’ai reconnu aucun joueur ni club importé dans la question. Citez un nom tel qu’il apparaît dans vos données (voir les suggestions).' })
        return
      }
      const a = await execute(plan, names, clubNames)
      update({ a, pending: false })
      if (llmReady() && a.facts.length) {
        const text = await interpret(question, a.facts, a.limits).catch(() => null)
        update({ text: text ?? null })
      }
    } catch (e) {
      update({ pending: false, error: (e as Error).message })
    }
  }

  return (
    <div className="grid">
      <Card title="Analyste IA" span={2}>
        <p className="small muted">Posez une question en français. Elle est convertie en opérations analytiques sur vos données importées ; chaque chiffre provient du moteur de calcul, jamais du modèle de langage.</p>
        <div className="chat">
          {!turns.length && <Empty>{players.length ? 'Aucune question pour l’instant.' : 'Aucune donnée importée : importez des fichiers ou des matchs StatsBomb (Données → Matchs StatsBomb) pour commencer.'}</Empty>}
          {turns.map((t, i) => <TurnView key={i} t={t} />)}
          <div ref={end} />
        </div>
        <form className="ask" onSubmit={(e) => { e.preventDefault(); ask(q) }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex. Montre-moi les zones de pressing de … sur ses 5 derniers matchs" aria-label="Question" />
          <button className="btn" disabled={!q.trim()}>Analyser</button>
        </form>
        {!!suggestions.length && <div className="chips" style={{ marginTop: 8 }}>{suggestions.map((s) => <button key={s} className="chip" onClick={() => ask(s)}>{s}</button>)}</div>}
      </Card>
      <ModelCard status={llm} setStatus={setLlm} />
    </div>
  )
}

function TurnView({ t }: { t: Turn }) {
  return (
    <div className="turn">
      <div className="turn-q">{t.q}</div>
      {t.pending && <div className="loading" style={{ padding: 12 }}>Calcul en cours…</div>}
      {t.error && <div className="error">{t.error}</div>}
      {t.a && <AnswerView a={t.a} text={t.text} />}
    </div>
  )
}

function AnswerView({ a, text }: { a: Answer; text?: string | null }) {
  return (
    <div className="answer">
      <div className="legend-row small">
        <span className="badge">{INTENT_LABEL[a.plan.intent]}</span>
        <span className="badge" title="Comment la question a été comprise">Compris par : {a.plan.source === 'règles' ? 'règles (sans IA)' : 'modèle local'}</span>
        {a.plan.lastN && <span className="badge">{a.plan.lastN} derniers matchs</span>}
        {a.plan.period && <span className="badge">{a.plan.period === 1 ? '1re' : '2e'} mi-temps</span>}
        <span className="badge">Indice de confiance {a.confidence.label} ({fmt(a.confidence.score, 0)}/100)</span>
        <span className="muted">{a.ms} ms</span>
      </div>
      {text && <p className="interp"><span className="kind k-int">interprétation · modèle local</span>{text}</p>}
      {a.blocks.map((b, i) => <BlockView key={i} b={b} />)}
      {a.why && <p className="small muted">Pourquoi cette visualisation : {a.why}</p>}
      {!!a.facts.length && (
        <details className="small"><summary>Faits calculés ({a.facts.length})</summary>
          <ul className="claims">{a.facts.map((f, i) => <li key={i}><span className="kind k-calc">calculé</span>{f}</li>)}</ul>
        </details>
      )}
      <Limits items={[...a.limits, ...a.confidence.reasons]} />
      {!!a.sources.length && <p className="small muted">Sources : {a.sources.join(' · ')}</p>}
    </div>
  )
}

const KIND_CLS: Record<string, string> = { observé: 'k-obs', calculé: 'k-calc', interprétation: 'k-int', hypothèse: 'k-hyp' }

function BlockView({ b }: { b: Block }) {
  const head = <h4 className="block-t">{b.title}</h4>
  switch (b.kind) {
    case 'missing': return <div className="block">{head}<Empty>{b.text}</Empty></div>
    case 'heat': return <div className="block">{head}<Pitch title={b.title} onExport><HeatLayer grid={b.grid} title={(v) => `${v} action(s)`} /></Pitch><p className="small muted">{b.n} actions · {b.method}</p></div>
    case 'passes': return <div className="block">{head}<PassMapView data={b.data} /></div>
    case 'shots': return <div className="block">{head}<ShotMapView data={b.data} /></div>
    case 'defensive': return <div className="block">{head}<DefensiveMapView data={b.data} /></div>
    case 'radar': return <div className="block">{head}<PercentileRadar data={b.data} /></div>
    case 'line': return <div className="block">{head}<SeriesLine data={b.data} x={b.x} y={b.y} name={b.name} /></div>
    case 'bars': return <div className="block">{head}{b.data.length ? <GroupedBars data={b.data} keys={b.keys} /> : <Empty>Aucun indicateur commun disponible.</Empty>}</div>
    case 'table': return (
      <div className="block">{head}
        <div style={{ overflowX: 'auto' }}><table className="tbl"><thead><tr>{b.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table></div>
      </div>)
    case 'claims': return (
      <div className="block">{head}
        {b.claims.length ? <ul className="claims">{b.claims.map((c, i) => <li key={i}><span className={`kind ${KIND_CLS[c.kind]}`}>{c.kind}</span>{c.text}</li>)}</ul> : <Empty>Données insuffisantes.</Empty>}
      </div>)
    case 'shape': return (
      <div className="block">{head}
        <Pitch title={b.title} onExport>
          {b.data.nodes.map((n: Any) => (
            <g key={n.player_id}>
              <circle cx={mx(n.x)} cy={my(n.y)} r={2.2} fill="var(--accent)" stroke="var(--surface-1)" strokeWidth={0.4}><title>{`${n.name} — ${n.n} actions`}</title></circle>
              <text x={mx(n.x)} y={my(n.y) + 4.6} className="pn-label">{n.name.split(' ').slice(-1)[0]}</text>
            </g>
          ))}
        </Pitch>
        <p className="small"><span className="badge">{b.data.provenance === 'real' ? 'Réel (un match)' : 'Reconstruit (agrégé)'}</span> <span className="muted">{b.data.method}</span></p>
      </div>)
  }
}

function ModelCard({ status, setStatus }: { status: LlmStatus; setStatus: (s: LlmStatus) => void }) {
  const [hw, setHw] = useState<Hardware | null>(null)
  const [models, setModels] = useState<ModelChoice[]>([])
  const [ollama, setOllama] = useState<string[] | null | undefined>(undefined)
  useEffect(() => {
    detectHardware().then(async (h) => { setHw(h); setModels(await chooseModels(h).catch(() => [])) })
  }, [])
  const load = async (m: ModelChoice) => {
    setStatus({ state: 'loading', progress: 0, text: 'Initialisation…', model: m.label })
    try {
      const ms = await loadWebLLM(m.id, (p, text) => setStatus({ state: 'loading', progress: p, text, model: m.label }))
      setStatus({ state: 'ready', backend: 'webllm', model: m.label, loadMs: ms })
    } catch (e) { setStatus({ state: 'error', reason: (e as Error).message }) }
  }
  return (
    <Card title="Modèle local (optionnel)">
      <p className="small">
        {status.state === 'none' && <><b>Mode règles</b> : l’analyste fonctionne sans modèle (analyse déterministe des questions).</>}
        {status.state === 'loading' && <>Chargement de {status.model} : {Math.round(status.progress * 100)} %<br /><span className="muted">{status.text}</span></>}
        {status.state === 'ready' && <>{status.model} prêt ({status.backend === 'webllm' ? `WebGPU, chargé en ${(status.loadMs / 1000).toFixed(1)} s` : 'Ollama local'}).</>}
        {status.state === 'error' && <span className="error">Échec : {status.reason}. L’analyste continue en mode règles.</span>}
      </p>
      {hw && (
        <ul className="limits">
          <li>WebGPU : {hw.webgpu ? `oui${hw.adapter ? ` (${hw.adapter})` : ''}${hw.f16 ? ', f16' : ''}` : 'non disponible dans ce navigateur'}</li>
          <li>Mémoire signalée : {hw.memoryGB ? `${hw.memoryGB} Go (valeur plafonnée par le navigateur)` : 'inconnue'}</li>
          <li>Stockage disponible : {hw.freeDiskMB ? `${fmt(hw.freeDiskMB / 1000, 1)} Go` : 'inconnu'}</li>
        </ul>
      )}
      {status.state !== 'loading' && status.state !== 'ready' && (
        <div className="actions" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          {models.map((m) => (
            <button key={m.id} className={`btn ${m.tier === 'standard' ? '' : 'ghost'}`} onClick={() => load(m)} title={m.id}>
              Télécharger {m.label}<br /><span className="small">{m.reason}</span>
            </button>
          ))}
          {hw && !models.length && <p className="small muted">Aucun modèle compatible avec ce matériel : le mode règles reste actif.</p>}
          <button className="btn ghost" onClick={async () => setOllama(await detectOllama())}>Détecter Ollama (localhost:11434)</button>
          {ollama === null && <p className="small muted">Ollama introuvable. Installez-le (gratuit, MIT), lancez <code>ollama pull qwen2.5:1.5b</code> puis démarrez-le avec <code>OLLAMA_ORIGINS={location.origin}</code>.</p>}
          {ollama?.map((m) => <button key={m} className="chip" onClick={() => { selectOllama(m); setStatus({ state: 'ready', backend: 'ollama', model: m, loadMs: 0 }) }}>Utiliser {m}</button>)}
        </div>
      )}
      <p className="small muted">Les poids sont téléchargés une fois depuis Hugging Face (dépôt mlc-ai) puis mis en cache par le navigateur. Le modèle tourne sur votre machine : aucune donnée n’est envoyée à un service externe. Modèles Qwen2.5 0.5B / 1.5B / 7B Instruct (Apache-2.0) ; moteur WebLLM (Apache-2.0).</p>
    </Card>
  )
}

export function SourcesPage() {
  return <div className="grid"><BulkProfiles /><SourcesCard /></div>
}

/** Données → Sources : fill every player's photo, birth date, height and foot from Wikidata / Commons in one go. */
function BulkProfiles() {
  const [list, setList] = useState<Any[] | null>(null)
  const [prog, setProg] = useState<{ done: number; total: number; failed: number } | null>(null)
  const [msg, setMsg] = useState('')
  const load = () => api.get('/players?limit=20000').then(setList)
  useEffect(() => { load() }, [])
  const todo = (list ?? []).filter((p) => !String(p.photo_checked ?? '').startsWith('3:'))
  const run = async () => {
    setMsg(''); setProg({ done: 0, total: todo.length, failed: 0 })
    const r = await ensurePhotos(todo, () => undefined, 2, (done, total, failed) => setProg({ done, total, failed }))
    setProg(null); await load()
    setMsg(r.failed ? `${r.done - r.failed} fiche(s) vérifiée(s), ${r.failed} non joignable(s) pour l'instant (Wikimedia limite les requêtes) : relancez dans quelques minutes, seules les restantes seront traitées.`
      : 'Terminé. Les joueurs sans correspondance sûre gardent leurs initiales et « non renseigné ».')
  }
  return (
    <Card title="Compléter les fiches joueurs (Wikidata)" span={3}
      sub="Photo libre, date de naissance (donc âge), taille et pied fort, lus sur la fiche Wikidata du joueur quand il n'y a aucun doute sur son identité (même nom, footballeur, même nationalité).">
      {!list ? <div className="loading">…</div> : <>
        <p className="small">{list.length - todo.length} joueur(s) déjà vérifiés sur {list.length} · {todo.length} restant(s).</p>
        {prog ? <><div className="boot-bar"><i style={{ width: `${Math.max(3, (prog.done / Math.max(1, prog.total)) * 100)}%` }} /></div>
          <p className="small">{prog.done}/{prog.total} joueurs…{prog.failed ? ` (${prog.failed} à reprendre)` : ''}</p></>
          : <div className="actions"><button className="btn" disabled={!todo.length} onClick={run}>{todo.length ? `Compléter ${todo.length} fiche(s)` : 'Toutes les fiches sont à jour'}</button></div>}
        {msg && <p className="small">{msg}</p>}
        <p className="muted small">Seuls le nom public et la nationalité de chaque joueur sont envoyés à Wikidata. Une valeur déjà présente dans vos données importées n'est jamais remplacée. Wikidata est sous licence CC0 ; les photos de Wikimedia Commons gardent leur auteur et leur licence. Environ 1 à 2 secondes par joueur.</p>
      </>}
    </Card>
  )
}

function SourcesCard() {
  const [s, setS] = useState<Any[] | null>(null)
  useEffect(() => { api.get('/sources').then(setS).catch(() => setS([])) }, [])
  return (
    <Card title="Registre des sources de données" span={3}>
      {!s ? <div className="loading">…</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead><tr><th>Source</th><th>Licence</th><th>Conditions d’accès</th><th>Limites</th><th>Intégrée</th><th>Utilisation</th></tr></thead>
            <tbody>{s.map((x) => (
              <tr key={x.id}>
                <td>{x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.name}</a> : x.name}<div className="small muted">{x.data}</div></td>
                <td className="small">{x.license}</td><td className="small">{x.access}</td><td className="small">{x.limits}</td>
                <td>{x.integrated ? <span className="badge s-processed">oui</span> : <span className="badge">non</span>}</td>
                <td className="small">{x.usage ? `${x.usage.files} fichier(s), dernier ${String(x.usage.last).slice(0, 10)}` : '—'}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
