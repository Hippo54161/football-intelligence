import { test } from 'node:test'
import assert from 'node:assert/strict'
import { density, ramp, zones } from '../src/viz/density.ts'

test('density peaks where the points are and stays on the pitch', () => {
  const g = density([[50, 50], [50, 50], [52, 50], [90, 10]], 84, 54, 4.5)
  const at = (x, y) => g.values[Math.floor((y / 100) * 54) * 84 + Math.floor((x / 100) * 84)]
  assert.ok(at(50, 50) > at(90, 10) && at(90, 10) > 0)
  assert.equal(at(10, 90), 0)
  assert.equal(g.max, Math.max(...g.values))
})

test('ramp is transparent at zero and opaque at the top', () => {
  assert.equal(ramp(0)[3], 0)
  assert.ok(ramp(1)[3] > 200 && ramp(0.5)[3] > ramp(0.2)[3])
})

test('zone shares', () => {
  const z = zones([[10, 10], [50, 50], [90, 90], [95, 50]])
  assert.deepEqual(z.thirds, [25, 25, 50]); assert.deepEqual(z.lanes, [25, 50, 25])
})
