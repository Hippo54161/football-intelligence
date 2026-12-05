/* Runs a Plan against the local engine and returns typed blocks. Every number shown comes from an
   engine response; nothing here estimates or invents a value. */
import { fmtRating } from '../ui'
import { api, fmt, type Any } from '../api'
import { WHY, type Plan } from './intents'

export type ClaimKind = 'observé' | 'calculé' | 'interprétation' | 'hypothèse'
export type Claim = { kind: ClaimKind; text: string }
export type Block =
  | { kind: 'claims'; title: string; claims: Claim[] }
  | { kind: 'heat'; title: string; grid: number[][]; n: number; method: string }
  | { kind: 'passes' | 'shots' | 'defensive'; title: string; data: Any }
  | { kind: 'radar'; title: string; data: { label: string; percentile: number | null }[] }
  | { kind: 'line'; title: string; data: Any[]; x: string; y: string; name: string }
  | { kind: 'bars'; title: string; data: Any[]; keys: { key: string; name: string }[] }
  | { kind: 'table'; title: string; columns: string[]; rows: (string | number)[][] }
  | { kind: 'shape'; title: string; data: Any }
  | { kind: 'missing'; title: string; text: string }

export type Answer = {
  plan: Plan
  blocks: Block[]
  why: string
  sources: string[]
  limits: string[]
  confidence: { score: number; label: string; reasons: string[] }
  facts: string[]          // the only material an LLM may rephrase
  ms: number
}

const q = (o: Record<string, unknown>) => {
  const s = Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')
  return s ? `?${s}` : ''
}

function confidence(sample: number, unit: string, extra: string[] = []): Answer['confidence'] {
  const score = sample <= 0 ? 0 : Math.min(100, Math.round(25 + 25 * Math.log10(1 + sample)))
  const label = score >= 75 ? 'élevé' : score >= 50 ? 'modéré' : score > 0 ? 'faible' : 'nul'   // « indice de confiance … »
  return { score, label, reasons: [`Échantillon : ${sample} ${unit}`, ...extra] }
}

async function mapsAnswer(plan: Plan, pid: number, name: string): Promise<Partial<Answer>> {
  const m = await api.get(`/players/${pid}/maps${q({ last_n: plan.lastN, period: plan.period })}`)
  if (!m.available) return { blocks: [{ kind: 'missing', title: name, text: m.reason }], confidence: confidence(0, 'action') }
  const scope = [plan.lastN ? `${m.last_n?.found ?? m.matches} derniers matchs` : `${m.matches} match(s)`, plan.period ? `${plan.period === 1 ? '1re' : '2e'} mi-temps` : null, `${m.minutes} min`]
    .filter(Boolean).join(' · ')
  const blocks: Block[] = []
  const facts: string[] = [`${name} : ${m.events} actions localisées sur ${scope}.`]
  const layer = (key: string) => {
    const l = m.heatmaps.layers[key]
    blocks.push({ kind: 'heat', title: `${name} — ${l.label} (${scope})`, grid: l.grid, n: l.n, method: m.heatmaps.method })
    facts.push(`${l.label} : ${l.n} actions localisées.`)
    return l.n
  }
  let n = m.events
  switch (plan.intent) {
    case 'heatmap': n = layer('activity'); break
    case 'pressing_map': n = layer('pressing'); break
    case 'recovery_map': n = layer('recoveries'); break
    case 'pass_map':
      blocks.push({ kind: 'passes', title: `${name} — passes (${scope})`, data: m.passes })
      n = m.passes.passes?.length ?? 0
      facts.push(`Passes : ${n} ; réussite ${fmt(m.passes.summary?.all?.accuracy, 1)} %.`)
      break
    case 'shot_map':
      n = m.shots.shots?.length ?? 0
      blocks.push(n ? { kind: 'shots', title: `${name} — tirs (${scope})`, data: m.shots } : { kind: 'missing', title: 'Tirs', text: 'Aucun tir localisé sur la sélection.' })
      facts.push(`Tirs : ${n} ; xG cumulé ${fmt(m.shots.summary?.xg, 2)}.`)
      break
    case 'defensive_map':
      n = m.defensive.actions?.length ?? 0
      blocks.push(n ? { kind: 'defensive', title: `${name} — actions défensives (${scope})`, data: m.defensive } : { kind: 'missing', title: 'Défense', text: 'Aucune action défensive localisée.' })
      facts.push(`Actions défensives localisées : ${n}.`)
      break
  }
  const limits = [...(m.heatmaps.limits ?? []), ...(m.notes ?? [])]
  if (plan.lastN && m.last_n && m.last_n.found < plan.lastN) limits.push(`Seulement ${m.last_n.found} match(s) disponibles sur ${plan.lastN} demandés.`)
  return { blocks, facts, limits, sources: ['Événements localisés importés (moteur local)'], confidence: confidence(n, 'actions') }
}

export async function execute(plan: Plan, names: Map<number, string>, clubNames: Map<number, string>): Promise<Answer> {
  const t0 = performance.now()
  const pid = plan.players[0], cid = plan.clubs[0]
  const pname = names.get(pid) ?? '', cname = clubNames.get(cid) ?? ''
  let r: Partial<Answer> = {}

  switch (plan.intent) {
    case 'heatmap': case 'pressing_map': case 'recovery_map': case 'pass_map': case 'shot_map': case 'defensive_map':
      r = await mapsAnswer(plan, pid, pname); break

    case 'radar': case 'player_overview': {
      const rt = await api.get(`/players/${pid}/ratings?min_minutes=0`)
      if (!rt.available) { r = { blocks: [{ kind: 'missing', title: pname, text: rt.reason ?? 'Notes non calculables.' }], confidence: confidence(0, 'joueur') }; break }
      const comps = rt.competences.filter((c: Any) => c.evaluable && c.score !== null)
      const blocks: Block[] = [{ kind: 'radar', title: `${pname} — compétences (${rt.role_label})`, data: comps.map((c: Any) => ({ label: c.competence, percentile: c.score })) }]
      const facts = [...(rt.match_rating?.rating != null ? [`Note moyenne des matchs : ${fmt(rt.match_rating.rating, 1)}/10 sur ${rt.match_rating.rated_matches} match(s).`] : []),
        `Profil au poste (${rt.role_label}) : ${fmt(rt.overall, 0)}e centile moyen, rang ${rt.rank ?? 'n/c'}/${rt.ranked_n} (${rt.pool_basis}).`,
        ...comps.map((c: Any) => `${c.competence} : ${fmt(c.score, 0)}e centile.`)]
      const missing = rt.competences.filter((c: Any) => !c.evaluable).map((c: Any) => c.competence)
      if (plan.intent === 'player_overview') blocks.push({ kind: 'table', title: 'Indicateurs', columns: ['Compétence', 'Centile (même poste)'], rows: comps.map((c: Any) => [c.competence, fmt(c.score, 0)]) })
      r = { blocks, facts, sources: ['Statistiques importées', 'Modèle de notation par poste (percentiles)'],
        limits: [missing.length ? `Non évaluables avec les données : ${missing.join(', ')}.` : '', rt.warning ?? ''].filter(Boolean),
        confidence: confidence(rt.pool_size, 'joueurs dans la population de comparaison', [`Couverture des indicateurs : ${rt.coverage} %`]) }
      break
    }

    case 'compare_players': {
      const c = await api.get(`/players-compare?ids=${plan.players.join(',')}&min_minutes=0`)
      const keys = ['goals_p90', 'xg_p90', 'xa_p90', 'key_passes_p90', 'progressive_passes_p90', 'tackles_won_p90', 'interceptions_p90']
      const LAB: Record<string, string> = { goals_p90: 'Buts', xg_p90: 'xG', xa_p90: 'xA', key_passes_p90: 'Passes clés',
        progressive_passes_p90: 'Passes progressives', tackles_won_p90: 'Tacles gagnés', interceptions_p90: 'Interceptions' }
      const lab = (k: string) => LAB[k] ?? k.replace('_p90', '').replace(/_/g, ' ')
      // usual names (Lionel Messi, not the full registered name), also inside the warnings
      for (const p of c.players) {
        const short = names.get(p.player_id) ?? p.name
        c.warnings = (c.warnings ?? []).map((w: string) => w.split(p.name).join(short))
        p.name = short
      }
      const data = keys.filter((k) => c.players.some((p: Any) => p.per90?.[k] !== null && p.per90?.[k] !== undefined))
        .map((k) => Object.fromEntries([['label', lab(k)], ...c.players.map((p: Any, i: number) => [`p${i}`, p.per90?.[k] ?? null])]))
      const blocks: Block[] = [
        { kind: 'bars', title: 'Comparaison par 90 minutes', data, keys: c.players.slice(0, 3).map((p: Any, i: number) => ({ key: `p${i}`, name: p.name })) },
        { kind: 'table', title: 'Contexte', columns: ['Joueur', 'Club', 'Poste', 'Minutes', 'Note moy. /10', 'Profil (centile)'], rows: c.players.map((p: Any) => [p.name, p.club ?? '—', p.role_label ?? p.position ?? '—', fmt(p.minutes, 0), fmtRating(p.rating?.match), fmt(p.rating?.overall, 0)]) },
      ]
      const facts = c.players.flatMap((p: Any) => [`${p.name} : ${fmt(p.minutes, 0)} min, ` + keys.map((k) => `${lab(k)} ${fmt(p.per90?.[k], 2)}`).join(', ') + '.'])
      r = { blocks, facts, limits: c.warnings ?? [], sources: ['Statistiques importées'],
        confidence: confidence(Math.min(...c.players.map((p: Any) => p.minutes ?? 0)) / 90, 'matchs-équivalents (joueur le moins utilisé)') }
      break
    }

    case 'progression': {
      const t = await api.get(`/players/${pid}/timeline`)
      if (!t.available) { r = { blocks: [{ kind: 'missing', title: pname, text: t.reason ?? 'Pas d’historique.' }], confidence: confidence(0, 'match') }; break }
      const ms = plan.lastN ? t.matches.slice(-plan.lastN) : t.matches
      const metric = ms.some((x: Any) => (x.xg ?? 0) > 0) ? 'xg' : 'key_passes'
      r = { blocks: [{ kind: 'line', title: `${pname} — ${metric === 'xg' ? 'xG' : 'passes clés'} par match`, data: ms, x: 'date', y: metric, name: metric },
        { kind: 'table', title: 'Par mois (par 90 min)', columns: ['Mois', 'Matchs', 'Min', 'Buts', 'xG', 'xA'], rows: t.monthly.map((m: Any) => [m.month, m.matches, fmt(m.minutes, 0), fmt(m.goals_p90, 2), fmt(m.xg_p90, 2), fmt(m.xa_p90, 2)]) }],
        facts: t.monthly.map((m: Any) => `${m.month} : ${m.matches} matchs, xG/90 ${fmt(m.xg_p90, 2)}, xA/90 ${fmt(m.xa_p90, 2)}.`),
        sources: ['Statistiques par match importées'], limits: [t.note].filter(Boolean), confidence: confidence(ms.length, 'matchs') }
      break
    }

    case 'physical_player': {
      const a = await api.get(`/players/${pid}/analysis`)
      const ph = a.physical
      if (!ph?.available) { r = { blocks: [{ kind: 'missing', title: 'Physique', text: ph?.reason ?? 'Aucune donnée GPS pour ce joueur. Importez des fichiers GPS dans « Données ».' }], confidence: confidence(0, 'séance') }; break }
      const s = ph.sessions.filter((x: Any) => x.total_distance_m)
      r = { blocks: [{ kind: 'line', title: `${pname} — distance totale par séance (m)`, data: s, x: 'date', y: 'total_distance_m', name: 'Distance (m)' },
        { kind: 'table', title: 'Moyennes par type de séance', columns: ['Type', 'Séances', 'Distance (m)', 'HSR (m)', 'Vmax (km/h)', 'Sprints'],
          rows: Object.entries(ph.averages_by_type).map(([k, v]: [string, Any]) => [k, v.sessions, fmt(v.total_distance_m, 0), fmt(v.hsr_distance_m, 0), fmt(v.max_speed_kmh, 1), fmt(v.sprints, 1)]) }],
        facts: [`${ph.sessions_count} séances GPS ; vitesse max mesurée ${fmt(ph.top_speed_kmh, 1)} km/h.`, ...Object.entries(ph.averages_by_type).map(([k, v]: [string, Any]) => `${k} : ${fmt(v.total_distance_m, 0)} m en moyenne sur ${v.sessions} séances.`)],
        sources: ['Fichiers GPS importés'], limits: ['Valeurs mesurées par les capteurs ; seuils de vitesse configurables dans « Données ».'], confidence: confidence(ph.sessions_count, 'séances') }
      break
    }

    case 'scouting_report': {
      const rep = await api.get(`/players/${pid}/report`)
      const kindOf = (k: string): ClaimKind => (k === 'observed' ? 'observé' : k === 'calculated' ? 'calculé' : k === 'hypothesis' ? 'hypothèse' : 'interprétation')
      const blocks: Block[] = Object.entries(rep.sections).map(([title, items]: [string, Any]) => ({ kind: 'claims', title, claims: items.map((i: Any) => ({ kind: kindOf(i.kind), text: i.missing ? `Donnée manquante — ${i.text.replace(/^Donnée manquante : /, '')}` : i.text })) }))
      r = { blocks, facts: blocks.flatMap((b) => (b.kind === 'claims' ? b.claims.filter((c) => !c.text.startsWith('Donnée manquante')).map((c) => c.text) : [])), sources: ['Rapport déterministe du moteur'], confidence: confidence(blocks.length * 5, 'éléments étayés') }
      break
    }

    case 'club_overview': case 'club_weaknesses': case 'physical_club': {
      const a = await api.get(`/clubs/${cid}/analysis`)
      const rows = (l: Any[]) => l.map((m: Any) => [m.label, fmt(m.value, 2), fmt(m.league_mean, 2), `p${fmt(m.percentile, 0)}`])
      const cols = ['Indicateur', cname, 'Moy. compétition', 'Centile']
      let blocks: Block[]
      if (plan.intent === 'physical_club') {
        const ph = a.physical
        blocks = ph?.available ? [{ kind: 'table', title: `${cname} — GPS par type de séance`, columns: ['Type', 'Séances', 'Distance (m)', 'HSR (m)', 'Vmax (km/h)'],
          rows: Object.entries(ph.by_type).map(([k, v]: [string, Any]) => [k, v.sessions, fmt(v.total_distance_m, 0), fmt(v.hsr_distance_m, 0), fmt(v.max_speed_kmh, 1)]) }]
          : [{ kind: 'missing', title: 'Physique', text: 'Aucune donnée GPS pour ce club.' }]
      } else if (plan.intent === 'club_weaknesses') {
        // no indicator below the weakness threshold: show the relatively weakest ones, said as such
        const weak: Any[] = a.weaknesses.length ? a.weaknesses
          : [...(a.summary ?? [])].filter((m: Any) => m.percentile != null).sort((x: Any, y: Any) => x.percentile - y.percentile).slice(0, 5)
        blocks = [{ kind: 'bars', title: a.weaknesses.length ? `${cname} — faiblesses (centile face aux autres équipes)`
          : `${cname} — aucune faiblesse nette : ses ${weak.length} indicateurs les moins bons (centile)`, data: weak.map((m: Any) => ({ label: m.label, p0: m.percentile })), keys: [{ key: 'p0', name: 'Centile' }] },
          { kind: 'table', title: 'Détail', columns: cols, rows: rows(weak) }]
      } else {
        blocks = [{ kind: 'radar', title: `${cname} — profil (percentiles championnat)`, data: a.summary.map((m: Any) => ({ label: m.label, percentile: m.percentile })) },
          { kind: 'table', title: 'Forces', columns: cols, rows: rows(a.strengths) }, { kind: 'table', title: 'Faiblesses', columns: cols, rows: rows(a.weaknesses) }]
      }
      const list = plan.intent === 'club_weaknesses' ? a.weaknesses : a.summary
      r = { blocks, facts: [a.identity.table_partial
        ? `${cname} : ${a.identity.points} pts en ${a.identity.table_played} match(s) de championnat importés (classement officiel non disponible : poule incomplète).`
        : `${cname} : ${a.identity.rank}e sur ${a.identity.teams_in_table}, ${a.identity.points} pts.`,...list.map((m: Any) => `${m.label} : ${fmt(m.value, 2)} (moyenne ${fmt(m.league_mean, 2)}, percentile ${fmt(m.percentile, 0)}).`)],
        sources: ['Statistiques collectives importées'], limits: a.confidence?.caps ?? [], confidence: { score: a.confidence?.score ?? 0, label: a.confidence?.level ?? '—', reasons: [a.confidence?.method].filter(Boolean) } }
      break
    }

    case 'tactical_shape': {
      const s = await api.get(`/clubs/${cid}/shape`)
      r = s.available
        ? { blocks: [{ kind: 'shape', title: `${s.club} — positions moyennes${s.formation_declared ? ` (déclaré : ${s.formation_declared})` : ''}`, data: s }],
          facts: [`${s.nodes.length} titulaires positionnés sur ${s.matches} match(s).`, ...(s.formation_declared ? [`Système déclaré : ${s.formation_declared}.`] : [])],
          sources: ['Événements localisés importés'], limits: [s.method, s.provenance === 'aggregated' ? 'Schéma reconstruit (agrégé), pas une observation d’un instant de jeu.' : ''].filter(Boolean),
          confidence: confidence(s.nodes.reduce((a: number, n: Any) => a + n.n, 0), 'actions localisées') }
        : { blocks: [{ kind: 'missing', title: 'Schéma tactique', text: s.reason }], confidence: confidence(0, 'action') }
      break
    }

    default:
      r = { blocks: [], confidence: confidence(0, '') }
  }

  return {
    plan, why: WHY[plan.intent], blocks: r.blocks ?? [], facts: r.facts ?? [], sources: r.sources ?? [], limits: r.limits ?? [],
    confidence: r.confidence ?? confidence(0, ''), ms: Math.round(performance.now() - t0),
  }
}
