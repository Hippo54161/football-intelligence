/* In-browser detection on a video file the user imported: YOLOX (Apache-2.0) through onnxruntime-web (MIT).
   Frames never leave the browser. WebGPU when available, WebAssembly otherwise. */
import { decodeYolox, project, updateTracks, type Box, type H, type Track } from './track'

export type ModelName = 'yolox_tiny' | 'yolox_nano'
export const MODELS: Record<ModelName, { label: string; size: number; mb: number }> = {
  yolox_tiny: { label: 'YOLOX-Tiny (précis)', size: 416, mb: 20.2 },
  yolox_nano: { label: 'YOLOX-Nano (rapide)', size: 416, mb: 3.7 },
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
export type Detector = { run: (canvas: HTMLCanvasElement) => Promise<Box[]>; backend: string; model: ModelName }

// Absolute URLs: relative ones would be resolved against the bundle's assets/ folder.
const BASE = new URL(import.meta.env.BASE_URL, document.baseURI).href

export async function loadDetector(model: ModelName): Promise<Detector> {
  let ort: Any
  let backend = 'wasm'
  try { ort = await import('onnxruntime-web/webgpu') } catch { ort = await import('onnxruntime-web') }
  ort.env.wasm.wasmPaths = `${BASE}ort/`
  ort.env.wasm.numThreads = (globalThis as Any).crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
  const url = `${BASE}models/${model}.onnx`
  let session: Any
  const hasGpu = !!(navigator as Any).gpu && !!(await (navigator as Any).gpu.requestAdapter().catch(() => null))
  if (hasGpu) {
    try { session = await ort.InferenceSession.create(url, { executionProviders: ['webgpu'] }); backend = 'webgpu' } catch { session = null }
  }
  if (!session) session = await ort.InferenceSession.create(url, { executionProviders: ['wasm'] })
  const size = MODELS[model].size
  const input = document.createElement('canvas'); input.width = size; input.height = size
  const ictx = input.getContext('2d', { willReadFrequently: true })!
  const data = new Float32Array(3 * size * size)

  const run = async (frame: HTMLCanvasElement): Promise<Box[]> => {
    const r = Math.min(size / frame.width, size / frame.height)
    ictx.fillStyle = 'rgb(114,114,114)'; ictx.fillRect(0, 0, size, size)
    ictx.drawImage(frame, 0, 0, Math.round(frame.width * r), Math.round(frame.height * r))   // top-left letterbox, as in YOLOX
    const px = ictx.getImageData(0, 0, size, size).data
    const plane = size * size
    for (let i = 0; i < plane; i++) {           // BGR, CHW, 0-255 (YOLOX preprocessing)
      data[i] = px[i * 4 + 2]; data[plane + i] = px[i * 4 + 1]; data[2 * plane + i] = px[i * 4]
    }
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, size, size]) })
    const boxes = decodeYolox(out[session.outputNames[0]].data as Float32Array, size, r)
    const fctx = frame.getContext('2d', { willReadFrequently: true })!
    for (const b of boxes) if (b.cls === 'person') b.color = shirtColor(fctx, b, frame.width, frame.height)
    return boxes
  }
  return { run, backend, model }
}

/** Mean colour of the shirt area (upper body), ignoring grass-green pixels. */
function shirtColor(ctx: CanvasRenderingContext2D, b: Box, W: number, Hh: number): [number, number, number] | undefined {
  const w = b.x2 - b.x1, h = b.y2 - b.y1
  const x = Math.max(0, Math.round(b.x1 + w * 0.25)), y = Math.max(0, Math.round(b.y1 + h * 0.18))
  const cw = Math.min(W - x, Math.max(1, Math.round(w * 0.5))), ch = Math.min(Hh - y, Math.max(1, Math.round(h * 0.3)))
  if (cw < 1 || ch < 1) return undefined
  const px = ctx.getImageData(x, y, cw, ch).data
  let r = 0, g = 0, bl = 0, n = 0
  for (let i = 0; i < px.length; i += 4) {
    const R = px[i], G = px[i + 1], B = px[i + 2]
    if (G > R * 1.15 && G > B * 1.15) continue    // grass
    r += R; g += G; bl += B; n++
  }
  return n >= 4 ? [r / n, g / n, bl / n] : undefined
}

export type RunResult = { tracks: Track[]; balls: { t: number; x: number; y: number; px?: number; py?: number }[]; frames: number; msPerFrame: number; backend: string; model: ModelName; from: number; to: number; fps: number; calibrated: boolean }

function seek(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); resolve() }
    video.addEventListener('seeked', done)
    video.currentTime = t
  })
}

/** Samples the video at `fps` between `from` and `to` (seconds), detects, tracks. */
export async function analyseVideo(video: HTMLVideoElement, det: Detector, opts: { from: number; to: number; fps: number; h: H | null },
  onProgress: (done: number, total: number, preview: { frame: HTMLCanvasElement; boxes: Box[]; t: number }) => void,
  shouldStop: () => boolean): Promise<RunResult> {
  const frame = document.createElement('canvas')
  frame.width = video.videoWidth; frame.height = video.videoHeight
  const ctx = frame.getContext('2d', { willReadFrequently: true })!
  const tracks: Track[] = [], balls: RunResult['balls'] = []
  const nextId = { v: 1 }
  const step = 1 / opts.fps
  const total = Math.max(1, Math.floor((opts.to - opts.from) / step) + 1)
  let ms = 0, n = 0
  for (let k = 0; k < total; k++) {
    if (shouldStop()) break
    const t = opts.from + k * step
    await seek(video, t)
    ctx.drawImage(video, 0, 0, frame.width, frame.height)
    const t0 = performance.now()
    const boxes = await det.run(frame)
    ms += performance.now() - t0; n++
    updateTracks(tracks, boxes, t, opts.h, nextId)
    const ball = boxes.find((b) => b.cls === 'ball')
    if (ball) {
      const x = (ball.x1 + ball.x2) / 2, y = (ball.y1 + ball.y2) / 2
      const p = opts.h ? project(opts.h, x, y) : null
      balls.push({ t, x, y, ...(p ? { px: p[0], py: p[1] } : {}) })
    }
    onProgress(k + 1, total, { frame, boxes, t })
  }
  return { tracks, balls, frames: n, msPerFrame: n ? Math.round(ms / n) : 0, backend: det.backend, model: det.model,
    from: opts.from, to: opts.to, fps: opts.fps, calibrated: !!opts.h }
}
