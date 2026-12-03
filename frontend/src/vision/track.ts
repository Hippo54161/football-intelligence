/* Pure computer-vision post-processing (no browser API): YOLOX decoding, NMS, tracking,
   pitch homography, team split by shirt colour, and physical estimates.
   Every output is an estimate from detections; callers label it as such. */

export type Box = { x1: number; y1: number; x2: number; y2: number; score: number; cls: 'person' | 'ball'; color?: [number, number, number] }
export type Sample = { t: number; box: Box; px?: number; py?: number }
export type Track = { id: number; samples: Sample[]; team?: number | null; lastSeen: number }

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
/** Greedy association by IoU (image space), then by pitch distance when calibrated. */
export function updateTracks(tracks: Track[], dets: Box[], t: number, h: H | null, nextId: { v: number }, maxGap = 2.5): Track[] {
  const people = dets.filter((d) => d.cls === 'person')
  const alive = tracks.filter((tr) => t - tr.lastSeen <= maxGap)
  const pairs: { tr: Track; d: Box; s: number }[] = []
  for (const tr of alive) {
    const last = tr.samples[tr.samples.length - 1]
    for (const d of people) {
      let s = iou(last.box, d)
      if (s < 0.05 && h && last.px != null) {
        const [px, py] = project(h, (d.x1 + d.x2) / 2, d.y2)
        const dist = Math.hypot(px - last.px, py - (last.py as number))
        const reach = 9 * Math.max(0.5, t - last.t)          // < 9 m/s = 32 km/h
        s = dist < reach ? 0.05 * (1 - dist / reach) : 0
      }
      if (s > 0) pairs.push({ tr, d, s })
    }
  }
  pairs.sort((a, b) => b.s - a.s)
  const usedT = new Set<Track>(), usedD = new Set<Box>()
  for (const { tr, d } of pairs) {
    if (usedT.has(tr) || usedD.has(d)) continue
    usedT.add(tr); usedD.add(d)
    tr.samples.push(sample(d, t, h)); tr.lastSeen = t
  }
  for (const d of people) if (!usedD.has(d)) tracks.push({ id: nextId.v++, samples: [sample(d, t, h)], lastSeen: t })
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
