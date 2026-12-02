/* Client of the in-browser analysis engine (public/engine/worker.js).
   Every `/api/...` call is answered by the Python app running in a Web Worker. */
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }
export type EngineStatus = { text: string; progress: number; ready: boolean; fatal?: string }

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, Pending>()
const listeners = new Set<(s: EngineStatus) => void>()
let status: EngineStatus = { text: 'Démarrage du moteur…', progress: 0, ready: false }

function setStatus(s: Partial<EngineStatus>) {
  status = { ...status, ...s }
  listeners.forEach((l) => l(status))
}

function ensureWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('engine/worker.js', document.baseURI))
  worker.onmessage = (e) => {
    const m = e.data
    if (m.kind === 'status') setStatus({ text: m.text, progress: m.progress, ready: m.progress >= 100 })
    else if (m.kind === 'fatal') setStatus({ fatal: m.text })
    else if (m.kind === 'warn') console.warn(m.text)
    else if (m.kind === 'result' || m.kind === 'error') {
      const p = pending.get(m.id)
      if (!p) return
      pending.delete(m.id)
      if (m.kind === 'result') p.resolve(m.result)
      else p.reject(new Error(m.error))
    }
  }
  worker.onerror = (e) => setStatus({ fatal: e.message || 'Le moteur n\'a pas pu démarrer.' })
  return worker
}

function call<T>(op: string, args?: unknown, transfer: Transferable[] = []): Promise<T> {
  const w = ensureWorker()
  const id = ++seq
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    w.postMessage({ id, op, args }, transfer)
  })
}

export function startEngine() { call('ping').catch(() => undefined) }
export function onEngineStatus(fn: (s: EngineStatus) => void) {
  listeners.add(fn); fn(status)
  return () => { listeners.delete(fn) }
}

type RawResponse = { status: number; headers: [string, string][]; body: ArrayBuffer }

/** fetch()-compatible call into the engine for `/api/...` URLs. */
export async function engineFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(url, 'http://engine.local')
  const req = new Request(u.href, init)
  const headers: Record<string, string> = {}
  req.headers.forEach((v, k) => { headers[k] = v })
  const method = req.method.toUpperCase()
  const body = method === 'GET' || method === 'HEAD' ? null : await req.arrayBuffer()
  const res = await call<RawResponse>('request', { method, path: u.pathname, query: u.search.slice(1), headers, body },
    body ? [body] : [])
  return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: res.headers })
}

/** Save a generated file (report, export) to the user's computer. */
export async function downloadApi(path: string, init?: RequestInit) {
  const r = await engineFetch(`/api${path}`, init)
  if (!r.ok) {
    let msg = `${r.status}`
    try { msg = (await r.json()).detail ?? msg } catch { /* not json */ }
    throw new Error(msg)
  }
  const cd = r.headers.get('content-disposition') ?? ''
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? 'export'
  saveBlob(await r.blob(), name)
}

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

export async function videoUrl(id: number): Promise<string | null> {
  const buf = await call<ArrayBuffer | null>('video', { id })
  return buf ? URL.createObjectURL(new Blob([buf])) : null
}

export async function backupWorkspace() {
  const buf = await call<ArrayBuffer>('backup')
  saveBlob(new Blob([buf], { type: 'application/zip' }), `football-intelligence-sauvegarde-${new Date().toISOString().slice(0, 10)}.zip`)
}
export async function restoreWorkspace(file: File) {
  const data = await file.arrayBuffer()
  await call('restore', { data }, [data])
}
export async function wipeWorkspace() { await call('wipe') }
