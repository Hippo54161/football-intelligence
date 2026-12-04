import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignTeams, homography, nms, project, trackStats, updateTracks } from '../src/vision/track.ts'

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`)

test('homography recovers a known perspective mapping', () => {
  const Htrue = [0.08, 0.01, -3, 0.002, 0.12, -10, 0.00001, 0.0004, 1]
  const src = [[100, 200], [900, 180], [1200, 700], [50, 650], [640, 400], [300, 500]]
  const dst = src.map(([x, y]) => project(Htrue, x, y))
  const H = homography(src, dst)
  for (const [x, y] of [[400, 300], [1000, 600]]) {
    const [a, b] = project(H, x, y), [c, d] = project(Htrue, x, y)
    close(a, c, 1e-4); close(b, d, 1e-4)
  }
  assert.equal(homography(src.slice(0, 3), dst.slice(0, 3)), null)
})

test('nms keeps the best box per object and one ball', () => {
  const out = nms([
    { x1: 0, y1: 0, x2: 10, y2: 20, score: 0.9, cls: 'person' }, { x1: 1, y1: 1, x2: 11, y2: 21, score: 0.8, cls: 'person' },
    { x1: 50, y1: 0, x2: 60, y2: 20, score: 0.7, cls: 'person' },
    { x1: 5, y1: 5, x2: 7, y2: 7, score: 0.6, cls: 'ball' }, { x1: 80, y1: 5, x2: 82, y2: 7, score: 0.5, cls: 'ball' },
  ])
  assert.equal(out.filter((b) => b.cls === 'person').length, 2)
  assert.equal(out.filter((b) => b.cls === 'ball').length, 1)
})

const box = (x, y, color) => ({ x1: x - 10, y1: y - 40, x2: x + 10, y2: y, score: 0.9, cls: 'person', color })

test('tracking follows a moving player and separates two players', () => {
  const H = [0.1, 0, 0, 0, 0.1, 0, 0, 0, 1]   // 1 px = 0.1 m
  const tracks = [], id = { v: 1 }
  for (let k = 0; k <= 10; k++) {
    updateTracks(tracks, [box(100 + k * 5, 300, [200, 30, 30]), box(600, 300 + k * 3, [30, 30, 200])], k * 0.5, H, id)
  }
  assert.equal(tracks.length, 2)
  const s = trackStats(tracks[0])
  close(s.distance_m, 5, 0.6)                // 50 px * 0.1 m
  assert.ok(s.max_kmh > 3 && s.max_kmh < 4.5)  // 1 m/s = 3.6 km/h
})

test('implausible jumps are not counted as running', () => {
  const tr = { id: 1, lastSeen: 2, samples: [
    { t: 0, box: box(0, 0), px: 10, py: 10 }, { t: 0.5, box: box(0, 0), px: 10.5, py: 10 },
    { t: 1, box: box(0, 0), px: 60, py: 40 }, { t: 1.5, box: box(0, 0), px: 60.5, py: 40 }, { t: 2, box: box(0, 0), px: 61, py: 40 },
  ] }
  assert.ok(trackStats(tr).distance_m < 25)
})

test('teams from shirt colours, referee left out', () => {
  const mk = (id, c) => ({ id, lastSeen: 0, samples: [0, 1, 2].map((t) => ({ t, box: box(0, 0, c) })) })
  const tracks = [mk(1, [220, 20, 20]), mk(2, [200, 40, 30]), mk(3, [210, 25, 25]), mk(4, [20, 30, 220]), mk(5, [40, 40, 200]), mk(6, [30, 20, 210]), mk(7, [20, 220, 20])]
  assignTeams(tracks)
  const t = Object.fromEntries(tracks.map((x) => [x.id, x.team]))
  assert.equal(t[1], t[2]); assert.equal(t[2], t[3]); assert.equal(t[4], t[5]); assert.notEqual(t[1], t[4])
  assert.equal(t[7], null)
})

test('camera pan: still players keep their identity', async () => {
  const { updateTracks } = await import('../src/vision/track.ts')
  const tracks = [], id = { v: 1 }
  const cols = [[200, 30, 30], [30, 30, 200], [200, 30, 30], [30, 30, 200]]
  for (let k = 0; k <= 12; k++) {
    const pan = -90 * k              // camera pans 90 px per step: boxes never overlap between frames
    updateTracks(tracks, [100, 300, 500, 700].map((x, i) => box(x + pan, 300 + i * 10, cols[i])), k * 0.5, null, id)
  }
  assert.equal(tracks.length, 4)
  assert.ok(tracks.every((t) => t.samples.length === 13))
})

test('possession: closest team to the ball', async () => {
  const { possession } = await import('../src/vision/track.ts')
  const tA = { id: 1, team: 0, lastSeen: 2, samples: [0, 1, 2].map((t) => ({ t, box: box(100, 300) })) }
  const tB = { id: 2, team: 1, lastSeen: 2, samples: [0, 1, 2].map((t) => ({ t, box: box(400, 300) })) }
  const p = possession([tA, tB], [{ t: 0, x: 105, y: 295 }, { t: 1, x: 110, y: 298 }, { t: 2, x: 395, y: 299 }, { t: 3, x: 0, y: 0 }])
  assert.deepEqual([p.A, p.B, p.pctA, p.frames_with_ball, p.free], [2, 1, 67, 4, 1])
})
