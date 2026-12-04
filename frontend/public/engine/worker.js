/* Football Intelligence — analysis engine running in the browser.
   Pyodide (Python compiled to WebAssembly) + the platform's own FastAPI app. Data lives in this
   browser only: SQLite + imported files in an IndexedDB-backed folder (/data). */
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'
importScripts(PYODIDE + 'pyodide.js')

const base = self.location.href.replace(/worker\.js.*$/, '')
let py = null
let bridge = null
let ready = null
let saveTimer = null
let queue = Promise.resolve()

const status = (text, progress) => postMessage({ kind: 'status', text, progress })

function syncfs(populate) {
  return new Promise((res, rej) => py.FS.syncfs(populate, (err) => (err ? rej(err) : res())))
}
function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => syncfs(false).catch((e) => postMessage({ kind: 'warn', text: 'Sauvegarde locale impossible : ' + e })), 400)
}

async function boot() {
  status('Chargement du moteur Python…', 5)
  // download the app files while Python starts (they do not depend on it)
  const manifestP = fetch(base + 'manifest.json', { cache: 'no-cache' }).then((r) => r.json())
  const appZipP = manifestP.then((m) => fetch(base + 'app.zip?b=' + m.build)).then((r) => r.arrayBuffer())
  const bridgeP = manifestP.then((m) => fetch(base + 'bridge.py?b=' + m.build)).then((r) => r.text())
  py = await loadPyodide({ indexURL: PYODIDE })
  status('Chargement des bibliothèques scientifiques (≈ 30 Mo la première fois, ensuite en cache)…', 25)
  await py.loadPackage(['numpy', 'pandas', 'sqlite3', 'sqlalchemy', 'pydantic', 'micropip', 'anyio', 'sniffio', 'pillow', 'typing-extensions'])
  status('Installation des modules d\'analyse…', 70)
  const manifest = await manifestP
  const micropip = py.pyimport('micropip')
  await micropip.install(manifest.wheels.map((w) => base + 'wheels/' + w), { deps: false })
  const appZip = await appZipP
  py.FS.mkdirTree('/engine')
  py.unpackArchive(appZip, 'zip', { extractDir: '/engine' })
  status('Ouverture de vos données…', 85)
  py.FS.mkdirTree('/data')
  py.FS.mount(py.FS.filesystems.IDBFS, {}, '/data')
  await syncfs(true)
  const src = await bridgeP
  py.FS.writeFile('/engine/fi_bridge.py', src)
  py.runPython('import sys; sys.path.insert(0, "/engine")')
  bridge = py.pyimport('fi_bridge')
  status('Prêt', 100)
}

async function request({ method, path, query, headers, body }) {
  const res = await bridge.handle(method, path, query || '', JSON.stringify(headers || {}), body ? py.toPy(new Uint8Array(body)) : null)
  const [statusCode, headersJson, bytes] = res.toJs()
  res.destroy()
  const out = bytes.slice ? bytes.slice() : new Uint8Array(bytes)
  scheduleSave()
  return { status: statusCode, headers: JSON.parse(headersJson), body: out.buffer }
}

self.onmessage = async (e) => {
  const { id, op, args } = e.data
  if (!ready) ready = boot().catch((err) => { postMessage({ kind: 'fatal', text: String(err) }); throw err })
  queue = queue.then(async () => {
    try {
      await ready
      let result
      if (op === 'ping') result = true
      else if (op === 'request') result = await request(args)
      else if (op === 'video') {
        const b = bridge.video_bytes(args.id)
        result = b ? b.toJs().slice().buffer : null
        b?.destroy?.()
      } else if (op === 'backup') {
        await syncfs(false)
        const b = bridge.backup(); result = b.toJs().slice().buffer; b.destroy?.()
      } else if (op === 'restore') {
        bridge.restore(py.toPy(new Uint8Array(args.data))); await syncfs(false); result = true
      } else if (op === 'wipe') {
        bridge.wipe(); await syncfs(false); result = true
      }
      const transfer = result instanceof ArrayBuffer ? [result] : result?.body ? [result.body] : []
      postMessage({ kind: 'result', id, result }, transfer)
    } catch (err) {
      postMessage({ kind: 'error', id, error: String(err && err.message ? err.message : err) })
    }
  })
}
