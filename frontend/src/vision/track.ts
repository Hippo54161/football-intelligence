/* Pure computer-vision post-processing (no browser API): YOLOX decoding, NMS, tracking,
   pitch homography, team split by shirt colour, and physical estimates.
   Every output is an estimate from detections; callers label it as such. */

export type Box = { x1: number; y1: number; x2: number; y2: number; score: number; cls: 'person' | 'ball'; color?: [number, number, number] }
export type Sample = { t: number; box: Box; px?: number; py?: number }
export type Track = { id: number; samples: Sample[]; team?: number | null; lastSeen: number; pred?: Box; vx?: number; vy?: number }

export const PITCH_L = 105, PITCH_W = 68

// ------------------------------------------------------------------ YOLOX output decoding
/** `out`: flat [N, 85] (YOLOX-ONNX, objectness and class scores already sigmoid), `size`: model input,
    `ratio`: letterbox scale (input pixels / original pixels). Boxes are returned in original pixels. */
export function decodeYolox(out: Float32Array, size: number, ratio: number, minScore = 0.3): Box[] {
  const boxes: Box[] = []
  let row = 0
  for (const stride of [8, 16, 32]) {
    const n = size / stride
    for (let gy = 0; gy < n; gy++) for (let gx = 0; gx < n; gx++, row++) {
      const o = row * 85
      const obj = out[o + 4]
      if (obj < minScore) continue
      for (const [c, cls] of [[0, 'person'], [32, 'ball']] as const) {
        const sc = obj * out[o + 5 + c]
        if (sc < minScore) continue
        const cx = (out[o] + gx) * stride, cy = (out[o + 1] + gy) * stride
        const w = Math.exp(out[o + 2]) * stride, h = Math.exp(out[o + 3]) * stride
        boxes.push({ x1: (cx - w / 2) / ratio, y1: (cy - h / 2) / ratio, x2: (cx + w / 2) / ratio, y2: (cy + h / 2) / ratio, score: sc, cls })
      }
    }
  }
  return nms(boxes)
}

export function iou(a: Box, b: Box): number {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const inter = ix * iy
  const u = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter
  return u > 0 ? inter / u : 0
}

export function nms(boxes: Box[], thr = 0.45): Box[] {
  const out: Box[] = []
  for (const cls of ['person', 'ball'] as const) {
    const list = boxes.filter((b) => b.cls === cls).sort((a, b) => b.score - a.score)
    const kept: Box[] = []
    for (const b of list) if (kept.every((k) => iou(k, b) < thr)) kept.push(b)
    out.push(...(cls === 'ball' ? kept.slice(0, 1) : kept))   // one ball at most per frame
  }
  return out
}

// ------------------------------------------------------------------ homography (image -> pitch metres)
export type H = number[] // 3x3 row-major

/** Direct linear transform from >= 4 point pairs (least squares when more than 4). */
export function homography(src: [number, number][], dst: [number, number][]): H | null {
  if (src.length < 4 || src.length !== dst.length) return null
  // Normalise image coordinates for numerical stability.
  const mxs = src.reduce((a, p) => a + p[0], 0) / src.length, mys = src.reduce((a, p) => a + p[1], 0) / src.length
  const sc = Math.sqrt(2) / (src.reduce((a, p) => a + Math.hypot(p[0] - mxs, p[1] - mys), 0) / src.length || 1)
  const T = [sc, 0, -sc * mxs, 0, sc, -sc * mys, 0, 0, 1]
  const ns = src.map(([x, y]) => [sc * (x - mxs), sc * (y - mys)] as [number, number])
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0))
  const Atb = new Array(8).fill(0)
  ns.forEach(([x, y], i) => {
    const [u, v] = dst[i]
    const rows: [number[], number][] = [
      [[x, y, 1, 0, 0, 0, -u * x, -u * y], u],
      [[0, 0, 0, x, y, 1, -v * x, -v * y], v],
    ]
    for (const [r, b] of rows) for (let a = 0; a < 8; a++) { Atb[a] += r[a] * b; for (let c = 0; c < 8; c++) AtA[a][c] += r[a] * r[c] }
  })
  const h = solve(AtA, Atb)
  if (!h) return null
  return mul3([...h, 1], T)
}

function mul3(A: number[], B: number[]): number[] {
  const C = new Array(9).fill(0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j]
  return C
}

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length
  const M = A.map((r, i) => [...r, b[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r
    if (Math.abs(M[p][c]) < 1e-12) return null
    ;[M[c], M[p]] = [M[p], M[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r][c] / M[c][c]
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]
    }
  }
  return M.map((r, i) => r[n] / r[i])
}

export function project(h: H, x: number, y: number): [number, number] {
  const w = h[6] * x + h[7] * y + h[8]
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]
}

/** Pitch landmarks (metres, x along the length 0-105, y across 0-68). */
export const LANDMARKS: Record<string, [number, number]> = {
  'Coin haut gauche': [0, 0], 'Coin bas gauche': [0, 68], 'Coin haut droit': [105, 0], 'Coin bas droit': [105, 68],
  'Milieu – ligne de touche haute': [52.5, 0], 'Milieu – ligne de touche basse': [52.5, 68], 'Point central': [52.5, 34],
  'Surface gauche – coin haut': [16.5, 13.84], 'Surface gauche – coin bas': [16.5, 54.16],
  'Surface gauche – ligne de but haut': [0, 13.84], 'Surface gauche – ligne de but bas': [0, 54.16],
  'Surface droite – coin haut': [88.5, 13.84], 'Surface droite – coin bas': [88.5, 54.16],
  'Surface droite – ligne de but haut': [105, 13.84], 'Surface droite – ligne de but bas': [105, 54.16],
  'Point de penalty gauche': [11, 34], 'Point de penalty droit': [94, 34],
}

// ------------------------------------------------------------------ tracking
const cx = (b: Box) => (b.x1 + b.x2) / 2
const cy = (b: Box) => (b.y1 + b.y2) / 2
const bh = (b: Box) => Math.max(1, b.y2 - b.y1)
const colorDist = (a?: number[], b?: number[]) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 40)
const shift = (b: Box, dx: number, dy: number): Box => ({ ...b, x1: b.x1 + dx, x2: b.x2 + dx, y1: b.y1 + dy, y2: b.y2 + dy })
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0 }

/** Global camera motion between the previous processed frame and this one: median displacement of
    detections matched to their nearest similar-looking detection of the previous frame. */
export function cameraShift(prev: Box[], cur: Box[]): [number, number] {
  const dx: number[] = [], dy: number[] = []
  for (const p of prev) {
    let best: Box | null = null, bd = Infinity
    for (const c of cur) {
      const d = Math.hypot(cx(c) - cx(p), cy(c) - cy(p))
      const sizeOk = bh(c) / bh(p) > 0.6 && bh(c) / bh(p) < 1.6
      if (sizeOk && colorDist(p.color, c.color) < 60 && d < bd) { bd = d; best = c }
    }
    if (best && bd < 6 * bh(p)) { dx.push(cx(best) - cx(p)); dy.push(cy(best) - cy(p)) }
  }
  return dx.length >= 3 ? [median(dx), median(dy)] : [0, 0]
}

/** Association with camera-motion compensation, per-track velocity prediction and appearance
    (shirt colour, size). Lost tracks are kept `maxGap` seconds so a player can be picked up again. */
export function updateTracks(tracks: Track[], dets: Box[], t: number, h: H | null, nextId: { v: number }, maxGap = 4): Track[] {
  const people = dets.filter((d) => d.cls === 'person')
  const lastT = tracks.reduce((m, tr) => Math.max(m, tr.lastSeen), -Infinity)
  const prevBoxes = tracks.filter((tr) => tr.lastSeen === lastT).map((tr) => tr.samples[tr.samples.length - 1].box)
  const [sx, sy] = Number.isFinite(lastT) ? cameraShift(prevBoxes, people) : [0, 0]
  const dtStep = Number.isFinite(lastT) ? Math.max(0.05, t - lastT) : 0
  const alive = tracks.filter((tr) => t - tr.lastSeen <= maxGap)
  for (const tr of alive) {   // move every prediction with the camera and the player's own (decayed) motion
    const base = tr.pred ?? tr.samples[tr.samples.length - 1].box
    tr.pred = shift(base, sx + (tr.vx ?? 0) * dtStep, sy + (tr.vy ?? 0) * dtStep)
    tr.vx = (tr.vx ?? 0) * 0.8; tr.vy = (tr.vy ?? 0) * 0.8
  }
  const pairs: { tr: Track; d: Box; s: number }[] = []
  for (const tr of alive) {
    const last = tr.samples[tr.samples.length - 1]
    const pr = tr.pred as Box
    const gap = t - tr.lastSeen
    for (const d of people) {
      const dist = Math.hypot(cx(d) - cx(pr), cy(d) - cy(pr)) / bh(pr)
      const cd = colorDist(last.box.color, d.color)
      const ratio = bh(d) / bh(pr)
      if (dist > 1.2 + 0.8 * gap || cd > 90 || ratio < 0.55 || ratio > 1.8) continue
      let s = 0.45 * iou(pr, d) + 0.35 * (1 - Math.min(1, dist / (1.2 + 0.8 * gap))) + 0.2 * (1 - cd / 90)
      if (h && last.px != null) {
        const [px, py] = project(h, cx(d), d.y2)
        if (Math.hypot(px - last.px, py - (last.py as number)) > 9 * Math.max(0.5, gap)) continue   // > 32 km/h
      }
      s -= 0.05 * gap      // prefer recently seen tracks
      if (s > 0.25) pairs.push({ tr, d, s })
    }
  }
  pairs.sort((a, b) => b.s - a.s)
  const usedT = new Set<Track>(), usedD = new Set<Box>()
  for (const { tr, d } of pairs) {
    if (usedT.has(tr) || usedD.has(d)) continue
    usedT.add(tr); usedD.add(d)
    const last = tr.samples[tr.samples.length - 1].box
    const dt = Math.max(0.05, t - tr.lastSeen)
    // own motion = observed displacement minus camera motion
    tr.vx = 0.5 * (tr.vx ?? 0) + 0.5 * ((cx(d) - cx(last) - sx) / dt)
    tr.vy = 0.5 * (tr.vy ?? 0) + 0.5 * ((cy(d) - cy(last) - sy) / dt)
    tr.samples.push(sample(d, t, h)); tr.lastSeen = t; tr.pred = d
  }
  for (const d of people) if (!usedD.has(d)) tracks.push({ id: nextId.v++, samples: [sample(d, t, h)], lastSeen: t, pred: d })
  return tracks
}

function sample(d: Box, t: number, h: H | null): Sample {
  if (!h) return { t, box: d }
  const [px, py] = project(h, (d.x1 + d.x2) / 2, d.y2)    // feet = bottom-centre of the box
  return { t, box: d, px, py }
}

// ------------------------------------------------------------------ teams by shirt colour
export function medianColor(samples: Sample[]): [number, number, number] | null {
  const cs = samples.map((s) => s.box.color).filter(Boolean) as [number, number, number][]
  if (!cs.length) return null
  const med = (i: number) => { const v = cs.map((c) => c[i]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }
  return [med(0), med(1), med(2)]
}

/** 2-means on track colours; tracks far from both centres (referee, keepers) get team null. */
export function assignTeams(tracks: Track[], minSamples = 3): { centers: [number, number, number][] } {
  const pts = tracks.filter((t) => t.samples.length >= minSamples).map((t) => ({ t, c: medianColor(t.samples) }))
    .filter((p) => p.c) as { t: Track; c: [number, number, number] }[]
  if (pts.length < 2) return { centers: [] }
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  let c0 = pts[0].c
  let c1 = pts.reduce((best, p) => (d(p.c, c0) > d(best, c0) ? p.c : best), pts[0].c)
  for (let it = 0; it < 15; it++) {
    const g0 = pts.filter((p) => d(p.c, c0) <= d(p.c, c1)), g1 = pts.filter((p) => d(p.c, c0) > d(p.c, c1))
    const mean = (g: typeof pts, fb: [number, number, number]) =>
      (g.length ? [0, 1, 2].map((i) => g.reduce((s, p) => s + p.c[i], 0) / g.length) : fb) as [number, number, number]
    c0 = mean(g0, c0); c1 = mean(g1, c1)
  }
  const spread = d(c0, c1)
  for (const p of pts) {
    const a = d(p.c, c0), b = d(p.c, c1)
    p.t.team = Math.min(a, b) > Math.max(40, spread * 0.6) ? null : a <= b ? 0 : 1
  }
  return { centers: [c0, c1] }
}

// ------------------------------------------------------------------ physical estimates (calibrated only)
export type TrackStats = { id: number; team: number | null | undefined; seconds: number; samples: number; distance_m: number | null; max_kmh: number | null; mean_x: number | null; mean_y: number | null }

export function trackStats(tr: Track, maxKmh = 36): TrackStats {
  const s = tr.samples
  const seconds = s.length ? s[s.length - 1].t - s[0].t : 0
  const located = s.filter((x) => x.px != null && x.px >= -3 && x.px <= PITCH_L + 3 && (x.py as number) >= -3 && (x.py as number) <= PITCH_W + 3)
  if (located.length < 2) return { id: tr.id, team: tr.team, seconds, samples: s.length, distance_m: null, max_kmh: null, mean_x: null, mean_y: null }
  // 3-sample moving average damps box jitter before measuring displacement.
  const sm = located.map((x, i) => {
    const w = located.slice(Math.max(0, i - 1), i + 2)
    return { t: x.t, x: w.reduce((a, b) => a + (b.px as number), 0) / w.length, y: w.reduce((a, b) => a + (b.py as number), 0) / w.length }
  })
  let dist = 0, vmax = 0
  for (let i = 1; i < sm.length; i++) {
    const dt = sm[i].t - sm[i - 1].t
    if (dt <= 0) continue
    const dd = Math.hypot(sm[i].x - sm[i - 1].x, sm[i].y - sm[i - 1].y)
    const kmh = (dd / dt) * 3.6
    if (kmh > maxKmh) continue        // physically implausible jump: identity switch or detection error
    dist += dd
    if (dt >= 0.4) vmax = Math.max(vmax, kmh)
  }
  return {
    id: tr.id, team: tr.team, seconds, samples: s.length, distance_m: Math.round(dist), max_kmh: Math.round(vmax * 10) / 10,
    mean_x: Math.round((sm.reduce((a, b) => a + b.x, 0) / sm.length) * 10) / 10, mean_y: Math.round((sm.reduce((a, b) => a + b.y, 0) / sm.length) * 10) / 10,
  }
}

/** Occupancy grid (12 x 8 cells) of located samples. */
export function occupancy(samples: Sample[], nx = 12, ny = 8): number[][] {
  const g = Array.from({ length: ny }, () => new Array(nx).fill(0))
  for (const s of samples) {
    if (s.px == null || s.py == null) continue
    const i = Math.floor((s.px / PITCH_L) * nx), j = Math.floor((s.py / PITCH_W) * ny)
    if (i >= 0 && i < nx && j >= 0 && j < ny) g[j][i]++
  }
  return g
}

// ------------------------------------------------------------------ team statistics (estimates, image space)
export type TeamStat = { tracks: number; player_seconds: number; mean_track_s: number; median_track_s: number; longest_track_s: number; visible_per_frame: number }

export function teamStats(tracks: Track[], frames: number, fps: number, minSamples = 3): { A: TeamStat; B: TeamStat } {
  const one = (team: number): TeamStat => {
    const ts = tracks.filter((t) => t.team === team && t.samples.length >= minSamples)
    const durs = ts.map((t) => t.samples[t.samples.length - 1].t - t.samples[0].t + 1 / fps).sort((a, b) => a - b)
    const samples = ts.reduce((a, t) => a + t.samples.length, 0)
    return {
      tracks: ts.length, player_seconds: Math.round(samples / fps),
      mean_track_s: durs.length ? Math.round((durs.reduce((a, b) => a + b, 0) / durs.length) * 10) / 10 : 0,
      median_track_s: durs.length ? Math.round(durs[Math.floor(durs.length / 2)] * 10) / 10 : 0,
      longest_track_s: durs.length ? Math.round(durs[durs.length - 1]) : 0,
      visible_per_frame: frames ? Math.round((samples / frames) * 10) / 10 : 0,
    }
  }
  return { A: one(0), B: one(1) }
}

export type BallSeen = { t: number; x: number; y: number }
export type Possession = { frames_with_ball: number; A: number; B: number; contested: number; free: number; pctA: number | null; pctB: number | null }

/** Estimated possession: on frames where the ball is detected, the team of the closest player (feet to ball,
    relative to the player's height) within 1.5 heights; 'contested' when both teams are about as close. */
export function possession(tracks: Track[], balls: BallSeen[], from = -Infinity, to = Infinity): Possession {
  const byT = new Map<number, { team: number; box: Box }[]>()
  for (const tr of tracks) {
    if (tr.team !== 0 && tr.team !== 1) continue
    for (const s of tr.samples) {
      if (s.t < from || s.t >= to) continue
      const k = Math.round(s.t * 100)
      byT.set(k, [...(byT.get(k) ?? []), { team: tr.team, box: s.box }])
    }
  }
  let A = 0, B = 0, contested = 0, free = 0, n = 0
  for (const b of balls) {
    if (b.t < from || b.t >= to) continue
    n++
    const ps = byT.get(Math.round(b.t * 100)) ?? []
    const best = [Infinity, Infinity]
    for (const p of ps) {
      const d = Math.hypot(b.x - cx(p.box), b.y - p.box.y2) / bh(p.box)
      if (d < best[p.team]) best[p.team] = d
    }
    const m = Math.min(best[0], best[1])
    if (m > 1.5) { free++; continue }
    if (Math.abs(best[0] - best[1]) < 0.3) { contested++; continue }
    if (best[0] < best[1]) A++; else B++
  }
  const won = A + B
  return { frames_with_ball: n, A, B, contested, free, pctA: won ? Math.round((A / won) * 100) : null, pctB: won ? Math.round((B / won) * 100) : null }
}
