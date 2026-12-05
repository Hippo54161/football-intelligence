/* Coding assistant: pure helpers for fast, consistent manual video coding.
   No guessing: everything here either parses what the analyst typed or checks what was coded. */

export type Side = 'home' | 'away'
export type RosterPlayer = { name: string; number: number | null; position: string | null; starter: boolean; in_min: number | null; out_min: number | null }
export type Coded = { id?: string; t: number; team: Side; player: string; type: string; outcome?: string | null; x: number; y: number; end_x?: number | null; end_y?: number | null }
export type Setup = { kickoff1_s?: number | null; kickoff2_s?: number | null; home_score?: number | null; away_score?: number | null; home?: string; away?: string }
export type Issue = { level: 'error' | 'warning' | 'info'; message: string; t?: number }

export const POSITIONS = ['GK', 'RB', 'CB', 'LB', 'RWB', 'LWB', 'DM', 'CM', 'AM', 'RM', 'LM', 'RW', 'LW', 'ST']
const POS_ALIASES: Record<string, string> = {
  G: 'GK', GB: 'GK', GARDIEN: 'GK', DD: 'RB', DG: 'LB', DC: 'CB', DEF: 'CB', MDC: 'DM', MC: 'CM', MOC: 'AM', MD: 'RM', MG: 'LM',
  AD: 'RW', AG: 'LW', BU: 'ST', ATT: 'ST', CF: 'ST', FW: 'ST', SS: 'ST', CDM: 'DM', CAM: 'AM',
}
const SUB_WORDS = ['R', 'SUB', 'REMP', 'REMPLACANT', 'REMPLAÇANT', 'BANC']

/** One player per line: "[number] Name [POSITION] [R|SUB|REMP] [in] [out]".
    Examples: "9 Erling Haaland ST", "21 Jack Grealish LW R 70", "31 Ederson GK 85". */
export function parseRoster(text: string): { players: RosterPlayer[]; errors: string[] } {
  const players: RosterPlayer[] = []
  const errors: string[] = []
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/[,;\t]+/g, ' ').trim()
    if (!line || line.startsWith('#')) return
    const tokens = line.split(/\s+/)
    let number: number | null = null
    if (/^\d{1,2}\.?$/.test(tokens[0])) number = parseInt(tokens.shift()!, 10)
    let starter = true
    let position: string | null = null
    const mins: number[] = []
    const name: string[] = []
    for (const tok of tokens) {
      // « G. », « M. » : the initial of a name (as on FFF match sheets), never a position
      if (/^[A-Za-zÀ-ÿ]{1,2}\.$/.test(tok) && name.length) { name.push(tok); continue }
      const up = tok.toUpperCase().replace(/[().']/g, '')
      if (SUB_WORDS.includes(up)) { starter = false; continue }
      if (/^\d{1,3}$/.test(up) && name.length) { mins.push(parseInt(up, 10)); continue }
      if (!position && name.length && (POSITIONS.includes(up) || POS_ALIASES[up])) { position = POSITIONS.includes(up) ? up : POS_ALIASES[up]; continue }
      name.push(tok)
    }
    if (!name.length) { errors.push(`Ligne ${i + 1} : nom manquant (« ${raw.trim()} »).`); return }
    let in_min: number | null = null, out_min: number | null = null
    if (starter) out_min = mins.length ? mins[mins.length - 1] : null
    else { in_min = mins[0] ?? null; out_min = mins[1] ?? null }
    if (in_min !== null && out_min !== null && out_min < in_min) { errors.push(`Ligne ${i + 1} : sortie avant l'entrée.`); return }
    players.push({ name: name.join(' '), number, position, starter, in_min, out_min })
  })
  const seen = new Set<string>()
  for (const p of players) {
    const k = p.name.toLowerCase()
    if (seen.has(k)) errors.push(`Joueur en double : ${p.name}.`)
    seen.add(k)
  }
  return { players, errors }
}

/** Keyboard layout: letters only, so it works the same on AZERTY and QWERTY. */
export const KEYMAP: Record<string, string> = {
  p: 'pass', t: 'shot', c: 'carry', d: 'dribble', a: 'tackle', i: 'interception', r: 'recovery', x: 'pressure',
  g: 'clearance', b: 'block', q: 'dispossessed', f: 'foul',
}
export const KEY_HELP: [string, string][] = [
  ['Espace', 'lecture / pause'], ['← →', '−/+ 2 s'], ['Maj + ← →', '−/+ 10 s'], ['chiffres puis Entrée', 'joueur par numéro de maillot'],
  ['Tab', "changer d'équipe"], ['P T C D A I R X G B Q F', 'passe, tir, conduite, dribble, tacle, interception, récupération, pressing, dégagement, contre, perte, faute'],
  ['O', "changer l'issue (réussie / ratée…)"], ['Échap', 'annuler'], ['Z', 'supprimer la dernière action'],
]

/** Video time -> match minute (same rule as the server). */
export function matchMinute(t: number, s: Setup): { period: 1 | 2; minute: number } {
  if (s.kickoff2_s != null && t >= s.kickoff2_s) return { period: 2, minute: 45 + Math.floor((t - s.kickoff2_s) / 60) }
  return { period: 1, minute: Math.floor(Math.max(0, t - (s.kickoff1_s ?? 0)) / 60) }
}

type PlayerCount = { team: Side; player: string; total: number; passes: number; passes_ok: number; shots: number; goals: number; def: number; pressures: number }
type TeamCount = { total: number; passes: number; passes_ok: number; shots: number; goals: number }

/** Counts per player and per team, from coded actions only. */
export function liveStats(actions: Coded[]): { players: PlayerCount[]; teams: Record<Side, TeamCount> } {
  const players = new Map<string, PlayerCount>()
  const teams: Record<Side, TeamCount> = {
    home: { total: 0, passes: 0, passes_ok: 0, shots: 0, goals: 0 }, away: { total: 0, passes: 0, passes_ok: 0, shots: 0, goals: 0 },
  }
  for (const a of actions) {
    const k = `${a.team}|${a.player}`
    const p = players.get(k) ?? { team: a.team, player: a.player, total: 0, passes: 0, passes_ok: 0, shots: 0, goals: 0, def: 0, pressures: 0 }
    const tm = teams[a.team]
    p.total++; tm.total++
    if (a.type === 'pass') { p.passes++; tm.passes++; if (a.outcome !== 'incomplete') { p.passes_ok++; tm.passes_ok++ } }
    if (a.type === 'shot') { p.shots++; tm.shots++; if (a.outcome === 'goal') { p.goals++; tm.goals++ } }
    if (['tackle', 'interception', 'recovery', 'block', 'clearance'].includes(a.type)) p.def++
    if (a.type === 'pressure') p.pressures++
    players.set(k, p)
  }
  return { players: [...players.values()].sort((a, b) => b.total - a.total), teams }
}

/** Consistency checks on what was coded (nothing is changed automatically). */
export function checks(actions: Coded[], roster: Record<Side, RosterPlayer[]>, s: Setup): Issue[] {
  const out: Issue[] = []
  const name = (side: Side) => (side === 'home' ? s.home ?? 'domicile' : s.away ?? 'extérieur')
  if (s.kickoff1_s == null) out.push({ level: 'error', message: "Coup d'envoi de la 1re mi-temps non marqué : les minutes de match ne peuvent pas être calculées." })
  const early = actions.filter((a) => s.kickoff1_s != null && a.t < s.kickoff1_s)
  if (early.length) out.push({ level: 'warning', message: `${early.length} action(s) codée(s) avant le coup d'envoi.`, t: early[0].t })
  const late = s.kickoff1_s != null ? actions.filter((a) => a.t - (s.kickoff1_s as number) > 55 * 60) : []
  if (s.kickoff2_s == null && late.length)
    out.push({ level: 'warning', message: `${late.length} action(s) plus de 55 min après le coup d'envoi, mais la 2e mi-temps n'est pas marquée.`, t: late[0].t })
  for (const a of actions) {
    const p = roster[a.team]?.find((r) => r.name === a.player)
    if (!p) { out.push({ level: 'error', message: `${a.player} n'est plus dans l'effectif.`, t: a.t }); continue }
    const m = matchMinute(a.t, s).minute
    if (!p.starter && p.in_min != null && m < p.in_min - 1) out.push({ level: 'warning', message: `${a.player} codé à la ${m}e alors qu'il entre à la ${p.in_min}e.`, t: a.t })
    if (p.out_min != null && m > p.out_min + 1) out.push({ level: 'warning', message: `${a.player} codé à la ${m}e alors qu'il sort à la ${p.out_min}e.`, t: a.t })
    if (!p.starter && p.in_min == null) out.push({ level: 'warning', message: `${a.player} est remplaçant sans minute d'entrée : ses minutes jouées seront nulles.`, t: a.t })
  }
  const sorted = [...actions].sort((a, b) => a.t - b.t)
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i]
    if (a.player === b.player && a.type === b.type && Math.abs(b.t - a.t) < 0.8)
      out.push({ level: 'warning', message: `Doublon probable : ${b.player}, même action deux fois en moins d'une seconde.`, t: b.t })
  }
  for (const side of ['home', 'away'] as Side[]) {
    const goals = actions.filter((a) => a.team === side && a.type === 'shot' && a.outcome === 'goal').length
    const score = side === 'home' ? s.home_score : s.away_score
    if (score != null && goals > score) out.push({ level: 'error', message: `${goals} but(s) codé(s) pour ${name(side)} mais score saisi : ${score}.` })
    else if (score != null && goals < score) out.push({ level: 'info', message: `${score - goals} but(s) de ${name(side)} pas encore codé(s).` })
  }
  const seen = new Set<string>()
  return out.filter((i) => (seen.has(i.message) ? false : (seen.add(i.message), true)))
}

// ------------------------------------------------------------------ open xG (same formula as the server)
export type XgModel = { coef: number[]; intercept: number; penalty_xg: number; metrics?: Record<string, unknown>; n_shots?: number; n_matches?: number; sources?: string[] }

/** x, y in 0-100, shooting team attacking towards x = 100. */
export function openXg(m: XgModel, x: number, y: number, header = false, situation?: string | null): number {
  if (situation === 'penalty') return m.penalty_xg
  const xm = x * 1.05, ym = y * 0.68
  const dx = 105 - xm, dy = 34 - ym
  const dist = Math.max(0.5, Math.hypot(dx, dy))
  const angle = Math.abs(Math.atan2(34 + 3.66 - ym, dx) - Math.atan2(34 - 3.66 - ym, dx))
  const f = [dist, angle, Math.log(dist), header ? 1 : 0, situation === 'free_kick' ? 1 : 0, situation === 'corner' ? 1 : 0]
  const z = m.intercept + m.coef.reduce((a, c, i) => a + c * f[i], 0)
  return Math.round((1 / (1 + Math.exp(-z))) * 10000) / 10000
}

export type ShotXg = Coded & { xg: number; minute: number }
/** Coded shots with their open-model xG, team totals and xG per 15-minute block of match time. */
export function shotsXg(actions: (Coded & { body_part?: string | null; situation?: string | null })[], m: XgModel, s: Setup) {
  const shots: ShotXg[] = actions.filter((a) => a.type === 'shot').map((a) => ({ ...a, xg: openXg(m, a.x, a.y, a.body_part === 'head', a.situation), minute: matchMinute(a.t, s).minute }))
  const sum = (side: Side) => Math.round(shots.filter((x) => x.team === side).reduce((acc, x) => acc + x.xg, 0) * 100) / 100
  const blocks: { label: string; home: number; away: number }[] = []
  const last = Math.max(90, ...shots.map((x) => x.minute + 1))
  for (let lo = 0; lo < last; lo += 15) {
    const inB = (side: Side) => Math.round(shots.filter((x) => x.team === side && x.minute >= lo && x.minute < lo + 15).reduce((a, x) => a + x.xg, 0) * 100) / 100
    blocks.push({ label: `${lo}–${lo + 15}'`, home: inB('home'), away: inB('away') })
  }
  const big = (side: Side) => shots.filter((x) => x.team === side && x.xg >= 0.3).length
  return { shots, home: sum('home'), away: sum('away'), bigHome: big('home'), bigAway: big('away'), blocks }
}
