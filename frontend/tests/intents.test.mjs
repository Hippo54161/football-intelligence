// Run: node --test tests/*.test.mjs  (Node ≥ 23.6 strips TypeScript types natively)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseQuestion } from '../src/analyst/intents.ts'

const P = [{ id: 1, name: 'Achraf Hakimi' }, { id: 2, name: 'Sofyan Amrabat' }, { id: 3, name: 'Hakim Ziyech' }]
const C = [{ id: 9, name: 'Morocco' }, { id: 8, name: 'France' }]
const p = (q) => parseQuestion(q, P, C)

test('heatmap on last N matches', () => {
  const r = p('Montre la heatmap de Hakimi sur ses 5 derniers matchs')
  assert.equal(r.intent, 'heatmap'); assert.deepEqual(r.players, [1]); assert.equal(r.lastN, 5)
})
test('number words and halves', () => {
  const r = p('Zones de pressing de Hakimi en deuxième mi-temps sur ses trois derniers matchs')
  assert.equal(r.intent, 'pressing_map'); assert.equal(r.period, 2); assert.equal(r.lastN, 3)
})
test('comparison keeps question order and does not confuse Hakim/Hakimi', () => {
  const r = p('Compare Ziyech et Amrabat')
  assert.equal(r.intent, 'compare_players'); assert.deepEqual(r.players, [3, 2])
  assert.deepEqual(p('heatmap de Achraf Hakimi').players, [1])
})
test('club intents', () => {
  assert.equal(p('Quels sont les points faibles de Morocco ?').intent, 'club_weaknesses')
  assert.equal(p('Schéma tactique de France').intent, 'tactical_shape')
  assert.equal(p('Données physiques de France').intent, 'physical_club')
})
test('player intents', () => {
  assert.equal(p('Carte des tirs de Ziyech').intent, 'shot_map')
  assert.equal(p('Les passes de Amrabat').intent, 'pass_map')
  assert.equal(p('Évolution de Hakimi').intent, 'progression')
  assert.equal(p('Rapport de scouting sur Ziyech').intent, 'scouting_report')
})
test('unknown entities never produce an analysis', () => {
  const r = p('Montre la heatmap de Mbappé')
  assert.equal(r.intent, 'help'); assert.deepEqual(r.players, [])
})
test('provider full names, ambiguous parts and French country names', () => {
  const P2 = [{ id: 10, name: 'Achraf Hakimi Mouh' }, { id: 11, name: 'Abdelhamid Sabiri' }, { id: 12, name: 'Abdelhamid Moussa' }]
  const C2 = [{ id: 20, name: 'Morocco' }, { id: 21, name: 'Spain' }]
  assert.deepEqual(parseQuestion('heatmap de Hakimi', P2, C2).players, [10])
  assert.deepEqual(parseQuestion('heatmap de Abdelhamid', P2, C2).players, [])   // shared first name: ambiguous
  assert.deepEqual(parseQuestion('heatmap de Abdelhamid Sabiri', P2, C2).players, [11])
  assert.deepEqual(parseQuestion('points faibles du Maroc', P2, C2).clubs, [20])
})

test('usual name and full registered name both resolve to the same player', () => {
  const ps = [{ id: 10, name: 'Lionel Messi', names: ['Lionel Messi', 'Lionel Andrés Messi Cuccittini'] },
    { id: 7, name: 'Kylian Mbappé', names: ['Kylian Mbappé', 'Kylian Mbappé Lottin'] }]
  assert.deepEqual(parseQuestion('Compare Messi et Mbappé', ps, []).players, [10, 7])
  assert.deepEqual(parseQuestion('heatmap de Cuccittini', ps, []).players, [10])
  assert.equal(parseQuestion('Compare Messi et Mbappé', ps, []).intent, 'compare_players')
})
