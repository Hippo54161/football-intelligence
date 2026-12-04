/* Smooth density (kernel density estimate) of pitch locations, rendered as a raster layer.
   Points use the app coordinates (0-100 both axes); the grid is in metres-proportional cells. */

export type DensityGrid = { nx: number; ny: number; values: Float32Array; max: number }

/** Gaussian KDE on an nx x ny grid covering the pitch (105 x 68 m). sigma in metres. */
export function density(points: [number, number][], nx = 84, ny = 54, sigma = 4.5): DensityGrid {
  const values = new Float32Array(nx * ny)
  const cw = 105 / nx, ch = 68 / ny
  const rad = Math.ceil((3 * sigma) / cw)
  const two = 2 * sigma * sigma
  for (const [px, py] of points) {
    if (px == null || py == null) continue
    const xm = (px / 100) * 105, ym = (py / 100) * 68
    const ci = Math.floor(xm / cw), cj = Math.floor(ym / ch)
    for (let j = Math.max(0, cj - rad); j <= Math.min(ny - 1, cj + rad); j++) {
      const dy = (j + 0.5) * ch - ym
      for (let i = Math.max(0, ci - rad); i <= Math.min(nx - 1, ci + rad); i++) {
        const dx = (i + 0.5) * cw - xm
        values[j * nx + i] += Math.exp(-(dx * dx + dy * dy) / two)
      }
    }
  }
  let max = 0
  for (const v of values) if (v > max) max = v
  return { nx, ny, values, max }
}

/** Sequential ramp for a dark pitch: transparent -> deep amber -> electric yellow -> near white. */
export function ramp(t: number): [number, number, number, number] {
  const stops: [number, number, number, number, number][] = [
    [0, 245, 160, 0, 0], [0.15, 245, 150, 0, 70], [0.45, 245, 200, 0, 150], [0.75, 245, 228, 0, 200], [1, 255, 252, 210, 235],
  ]
  if (t <= 0) return [0, 0, 0, 0]
  for (let k = 1; k < stops.length; k++) {
    if (t <= stops[k][0]) {
      const [t0, r0, g0, b0, a0] = stops[k - 1], [t1, r1, g1, b1, a1] = stops[k]
      const f = (t - t0) / (t1 - t0)
      return [r0 + f * (r1 - r0), g0 + f * (g1 - g0), b0 + f * (b1 - b0), a0 + f * (a1 - a0)]
    }
  }
  return [255, 252, 210, 235]
}

/** PNG data URL of the density (browser only). */
export function densityImage(g: DensityGrid, gamma = 1.8): string {
  const c = document.createElement('canvas'); c.width = g.nx; c.height = g.ny
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(g.nx, g.ny)
  for (let k = 0; k < g.values.length; k++) {
    // gamma > 1 keeps low-density areas transparent so the real hot zones stand out
    const [r, gg, b, a] = ramp(g.max ? Math.pow(g.values[k] / g.max, gamma) : 0)
    img.data[k * 4] = r; img.data[k * 4 + 1] = gg; img.data[k * 4 + 2] = b; img.data[k * 4 + 3] = a
  }
  ctx.putImageData(img, 0, 0)
  return c.toDataURL()
}

/** Share of points in each third of the pitch (defensive, middle, attacking) and in each channel. */
export function zones(points: [number, number][]) {
  const n = points.length || 1
  const third = [0, 0, 0], lane = [0, 0, 0]
  for (const [x, y] of points) {
    third[Math.min(2, Math.floor(x / (100 / 3)))]++
    lane[Math.min(2, Math.floor(y / (100 / 3)))]++
  }
  return { thirds: third.map((v) => Math.round((v / n) * 100)), lanes: lane.map((v) => Math.round((v / n) * 100)) }
}
