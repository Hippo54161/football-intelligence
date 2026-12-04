/* Deterministic question -> analysis plan (French). Always available, no model needed.
   A local LLM may refine the plan, but the executor only ever runs plans of this shape. */

export const INTENTS = [
  'player_overview', 'heatmap', 'pass_map', 'shot_map', 'defensive_map', 'pressing_map', 'recovery_map',
  'compare_players', 'radar', 'physical_player', 'physical_club', 'progression', 'club_overview',
  'club_weaknesses', 'tactical_shape', 'scouting_report', 'help',
] as const
export type Intent = typeof INTENTS[number]
/** name = display name; names = every name the entity can be cited by (usual name, full registered name). */
export type Entity = { id: number; name: string; names?: string[] }
export type Plan = { intent: Intent; players: number[]; clubs: number[]; lastN: number | null; period: 1 | 2 | null; confidence: number; source: 'règles' | 'modèle local' }

export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()

const NUM: Record<string, number> = { deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10 }

// Common French names of national teams -> the English names used by data providers.
const ALIASES: Record<string, string> = {
  maroc: 'morocco', espagne: 'spain', allemagne: 'germany', angleterre: 'england', belgique: 'belgium', croatie: 'croatia',
  'pays bas': 'netherlands', bresil: 'brazil', argentine: 'argentina', italie: 'italy', suisse: 'switzerland', japon: 'japan',
  'coree du sud': 'south korea', 'etats unis': 'united states', mexique: 'mexico', pologne: 'poland', danemark: 'denmark',
  tunisie: 'tunisia', senegal: 'senegal', cameroun: 'cameroon', 'arabie saoudite': 'saudi arabia', 'pays de galles': 'wales',
  australie: 'australia', equateur: 'ecuador', serbie: 'serbia', uruguay: 'uruguay', ghana: 'ghana', algerie: 'algeria',
  'cote d ivoire': "cote d ivoire", egypte: 'egypt', nigeria: 'nigeria', suede: 'sweden', norvege: 'norway', ecosse: 'scotland',
  irlande: 'ireland', autriche: 'austria', turquie: 'turkey', hongrie: 'hungary', tchequie: 'czech republic', grece: 'greece',
}

/** Resolves names cited in the question. A full name always wins; otherwise any distinctive
    name part (>= 4 letters, whole word) that belongs to a single entity. Ambiguous parts are ignored. */
function findEntities(q: string, list: Entity[]): number[] {
  const hits: { id: number; at: number; len: number }[] = []
  const tokenOwners = new Map<string, Set<number>>()
  const namesOf = (e: Entity) => [...new Set([e.name, ...(e.names ?? [])].map(norm).filter(Boolean))]
  for (const e of list) {
    for (const n of namesOf(e)) for (const t of n.split(' ')) if (t.length >= 4) tokenOwners.set(t, (tokenOwners.get(t) ?? new Set()).add(e.id))
  }
  for (const e of list) {
    let found = false
    for (const n of namesOf(e)) {
      const full = new RegExp(`\\b${n}\\b`).exec(q)
      if (full) { hits.push({ id: e.id, at: full.index, len: n.length + 1000 }); found = true; break }
    }
    if (found) continue
    outer: for (const n of namesOf(e)) {
      for (const t of new Set(n.split(' '))) {
        if (t.length < 4 || tokenOwners.get(t)!.size > 1) continue
        const m = new RegExp(`\\b${t}\\b`).exec(q)
        if (m) { hits.push({ id: e.id, at: m.index, len: t.length }); break outer }
      }
    }
  }
  hits.sort((a, b) => a.at - b.at || b.len - a.len)
  const out: number[] = []
  let lastEnd = -1
  for (const h of hits) {
    const len = h.len >= 1000 ? h.len - 1000 : h.len
    if (h.at >= lastEnd && !out.includes(h.id)) { out.push(h.id); lastEnd = h.at + len }
  }
  return out
}

const has = (q: string, ...words: string[]) => words.some((w) => q.includes(w))

export function parseQuestion(question: string, players: Entity[], clubs: Entity[]): Plan {
  const q = ` ${norm(question)} `
  const ps = findEntities(q, players)
  let qc = q
  for (const [fr, en] of Object.entries(ALIASES)) qc = qc.replace(new RegExp(`\\b${fr}\\b`, 'g'), en)
  const cs = findEntities(qc, clubs)
  const m = /(\d+|deux|trois|quatre|cinq|six|sept|huit|neuf|dix) derniers? matchs?/.exec(q)
  const lastN = m ? (NUM[m[1]] ?? Number(m[1])) : null
  const period = has(q, 'premiere mi temps', '1re mi temps', '1ere mi temps') ? 1 : has(q, 'deuxieme mi temps', 'seconde mi temps', '2e mi temps') ? 2 : null
  const plan = (intent: Intent, confidence: number): Plan => ({ intent, players: ps, clubs: cs, lastN, period, confidence, source: 'règles' })
  const player = ps.length > 0

  if (!player && !cs.length) return plan('help', 0.2)
  if (has(q, 'compar', ' vs ', 'versus', ' face a ') && ps.length >= 2) return plan('compare_players', 0.9)
  if (has(q, 'heatmap', 'carte de chaleur', 'zones d activite', 'zone d activite')) return plan('heatmap', 0.9)
  if (has(q, 'pressing', 'pressions')) return plan('pressing_map', 0.85)
  if (has(q, 'recuperation')) return plan('recovery_map', 0.85)
  if (has(q, ' tirs', ' tir ', 'frappe', 'finition', ' xg')) return plan('shot_map', 0.85)
  if (has(q, 'passe')) return plan('pass_map', 0.85)
  if (!player && has(q, 'schema', 'formation', 'positions moyennes', 'organisation', 'bloc')) return plan('tactical_shape', 0.85)
  if (!player && has(q, 'faible', 'lacune', 'defaut')) return plan('club_weaknesses', 0.85)
  if (player && has(q, 'defensi', 'tacle', 'interception', 'duel')) return plan('defensive_map', 0.8)
  if (has(q, 'physique', ' gps', 'sprint', 'distance', 'haute intensite', 'charge', 'vitesse')) return plan(player ? 'physical_player' : 'physical_club', 0.85)
  if (player && has(q, 'radar', 'competence', 'note', 'profil')) return plan('radar', 0.85)
  if (player && has(q, 'evolution', 'progression', 'derniers matchs', 'forme', 'regularite')) return plan('progression', 0.8)
  if (player && has(q, 'rapport', 'scouting', 'recrutement')) return plan('scouting_report', 0.85)
  if (player) return plan('player_overview', 0.5)
  return plan('club_overview', 0.5)
}

/** Plain-French name of each kind of question. */
export const INTENT_LABEL: Record<Intent, string> = {
  player_overview: 'Synthèse du joueur', heatmap: 'Zones d’activité', pass_map: 'Passes', shot_map: 'Tirs et finition',
  defensive_map: 'Actions défensives', pressing_map: 'Pressing', recovery_map: 'Récupérations', compare_players: 'Comparaison de joueurs',
  radar: 'Profil au poste', physical_player: 'Physique du joueur', physical_club: 'Physique de l’équipe', progression: 'Évolution',
  club_overview: 'Synthèse de l’équipe', club_weaknesses: 'Points faibles de l’équipe', tactical_shape: 'Organisation tactique',
  scouting_report: 'Rapport de scouting', help: 'Aide',
}

/** Why a given visual answers the question (shown under each block). */
export const WHY: Record<Intent, string> = {
  player_overview: 'Synthèse joueur → indicateurs clés + radar de compétences du poste.',
  heatmap: 'Question de positionnement → heatmap (densité des actions localisées).',
  pass_map: 'Question sur les passes → carte des passes (départ, arrivée, réussite).',
  shot_map: 'Question de finition → carte des tirs (position, xG, issue).',
  defensive_map: 'Activité défensive → carte des interventions défensives.',
  pressing_map: 'Pressing → densité des actions de pression sur le terrain.',
  recovery_map: 'Récupération → zones des gains de balle.',
  compare_players: 'Comparaison → radar des compétences + barres par 90 minutes.',
  radar: 'Profil par compétence → radar adapté au poste.',
  physical_player: 'Physique → courbes par séance (distance, vitesse max, sprints).',
  physical_club: 'Physique collectif → indicateurs GPS de l’effectif.',
  progression: 'Progression → courbe chronologique match par match.',
  club_overview: 'Synthèse collective → indicateurs offensifs/défensifs vs championnat.',
  club_weaknesses: 'Faiblesses → indicateurs les plus bas vs championnat.',
  tactical_shape: 'Organisation → schéma des positions moyennes réelles des titulaires.',
  scouting_report: 'Rapport → sections typées avec preuves.',
  help: '',
}
