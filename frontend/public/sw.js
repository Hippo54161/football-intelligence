/* Football Intelligence — offline cache.
   Keeps a copy of the app, the analysis engine and Pyodide so the app opens without a network and starts
   faster. Your data is not here (it lives in the browser's database); only program files are cached.
   - page (index.html) and engine manifest: network first, cached copy when offline;
   - versioned files (hashed assets, app.zip?b=, Pyodide, wheels, models): cache first. */
const CACHE = 'fi-v1'
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k)
    await self.clients.claim()
  })())
})

const networkFirst = async (req) => {
  const cache = await caches.open(CACHE)
  try {
    const res = await fetch(req)
    if (res.ok) cache.put(req, res.clone())
    return res
  } catch {
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' })
    if (hit) return hit
    throw new Error('offline')
  }
}

const cacheFirst = async (req) => {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(req)
  if (hit) return hit
  const res = await fetch(req)
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone())
  return res
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  const scope = new URL(self.registration.scope)
  if (url.href.startsWith(PYODIDE)) return e.respondWith(cacheFirst(req))
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return   // Wikimedia, StatsBomb… untouched
  const path = url.pathname.slice(scope.pathname.length)
  if (req.mode === 'navigate' || path === '' || path === 'index.html' || path === 'engine/manifest.json' || path === 'engine/worker.js' || path === 'sw.js') return e.respondWith(networkFirst(req))
  if (path.startsWith('assets/') || path.startsWith('engine/') || path.startsWith('models/') || path.startsWith('ort/')) return e.respondWith(cacheFirst(req))
  return e.respondWith(networkFirst(req))
})
