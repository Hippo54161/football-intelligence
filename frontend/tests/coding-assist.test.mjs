import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checks, liveStats, parseRoster } from '../src/analyst/coding-assist.ts'

test('roster lines: number, name, position aliases, substitutes and minutes', () => {
  const { players, errors } = parseRoster(`# Domicile
31 Ederson GK
9 Erling Haaland BU 85
47 Phil Foden MOC
10 Jack Grealish AG R 70
Kevin De Bruyne CM
19 Nom Inversé ST R 80 60`)
  assert.equal(players.length, 5)
  assert.deepEqual(players[0], { name: 'Ederson', number: 31, position: 'GK', starter: true, in_min: null, out_min: null })
  assert.deepEqual(players[1], { name: 'Erling Haaland', number: 9, position: 'ST', starter: true, in_min: null, out_min: 85 })
  assert.equal(players[2].position, 'AM')
  assert.deepEqual(players[3], { name: 'Jack Grealish', number: 10, position: 'LW', starter: false, in_min: 70, out_min: null })
  assert.equal(players[4].number, null)
  assert.equal(errors.length, 1)        // exit before entry
})

test('duplicates are reported', () => {
  assert.match(parseRoster('9 A B\n10 a b').errors[0], /double/)
})

const roster = {
  home: [{ name: 'Neuf', number: 9, position: 'ST', starter: true, in_min: null, out_min: 60 },
    { name: 'Sub', number: 20, position: 'LW', starter: false, in_min: 70, out_min: null }],
  away: [{ name: 'Quatre', number: 4, position: 'CB', starter: true, in_min: null, out_min: null }],
}
const setup = { kickoff1_s: 100, kickoff2_s: 3100, home_score: 1, away_score: 0, home: 'Bleus', away: 'Rouges' }

test('live stats count only what was coded', () => {
  const s = liveStats([
    { t: 200, team: 'home', player: 'Neuf', type: 'pass', outcome: 'complete', x: 1, y: 1 },
    { t: 210, team: 'home', player: 'Neuf', type: 'pass', outcome: 'incomplete', x: 1, y: 1 },
    { t: 300, team: 'home', player: 'Neuf', type: 'shot', outcome: 'goal', x: 1, y: 1 },
    { t: 400, team: 'away', player: 'Quatre', type: 'tackle', outcome: 'won', x: 1, y: 1 },
  ])
  assert.deepEqual(s.teams.home, { total: 3, passes: 2, passes_ok: 1, shots: 1, goals: 1 })
  assert.equal(s.players[0].player, 'Neuf')
  assert.equal(s.players[1].def, 1)
})

test('checks: timing vs roster, duplicates, score', () => {
  const issues = checks([
    { t: 50, team: 'home', player: 'Neuf', type: 'recovery', x: 1, y: 1 },                       // before kick-off
    { t: 3100 + 20 * 60, team: 'home', player: 'Neuf', type: 'pressure', x: 1, y: 1 },            // 65' but out at 60'
    { t: 3100 + 10 * 60, team: 'home', player: 'Sub', type: 'pressure', x: 1, y: 1 },             // 55' but enters at 70'
    { t: 500, team: 'away', player: 'Quatre', type: 'shot', outcome: 'goal', x: 1, y: 1 },         // away score is 0
    { t: 600, team: 'away', player: 'Quatre', type: 'tackle', x: 1, y: 1 },
    { t: 600.3, team: 'away', player: 'Quatre', type: 'tackle', x: 1, y: 1 },                     // duplicate
  ], roster, setup).map((i) => i.message).join('\n')
  assert.match(issues, /avant le coup d'envoi/)
  assert.match(issues, /Neuf codé à la 65e alors qu'il sort à la 60e/)
  assert.match(issues, /Sub codé à la 55e alors qu'il entre à la 70e/)
  assert.match(issues, /1 but\(s\) codé\(s\) pour Rouges mais score saisi : 0/)
  assert.match(issues, /1 but\(s\) de Bleus pas encore codé/)
  assert.match(issues, /Doublon probable/)
})

test('open xG: same values as the server model, totals and blocks', async () => {
  const { openXg, shotsXg } = await import('../src/analyst/coding-assist.ts')
  const fs = await import('node:fs')
  const m = JSON.parse(fs.readFileSync(new URL('../../backend/app/analytics/xg_open_model.json', import.meta.url)))
  assert.ok(openXg(m, 95, 50) > 0.3 && openXg(m, 72, 50) < 0.06)
  assert.equal(openXg(m, 89.5, 50, false, 'penalty'), m.penalty_xg)
  const r = shotsXg([
    { t: 160, team: 'home', player: 'A', type: 'shot', outcome: 'goal', x: 95, y: 50 },
    { t: 3500, team: 'away', player: 'B', type: 'shot', outcome: 'saved', x: 80, y: 40 },
  ], m, { kickoff1_s: 100, kickoff2_s: 3000 })
  assert.equal(r.shots[0].minute, 1); assert.equal(r.shots[1].minute, 53)
  assert.equal(r.bigHome, 1); assert.equal(r.bigAway, 0)
  assert.equal(r.blocks[0].home, r.home)
})

test('roster: name initials (FFF match sheets) are not positions', () => {
  const r = parseRoster('1 Thomas G.\n7 David G. DC 63\n13 Alexis C. R 53')
  assert.equal(r.players[0].name, 'Thomas G.'); assert.equal(r.players[0].position, null)
  assert.equal(r.players[1].name, 'David G.'); assert.equal(r.players[1].position, 'CB'); assert.equal(r.players[1].out_min, 63)
  assert.equal(r.players[2].starter, false); assert.equal(r.players[2].in_min, 53)
})
