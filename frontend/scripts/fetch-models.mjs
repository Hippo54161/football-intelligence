// Prepares the in-browser vision runtime before dev/build:
// - YOLOX detection models (Apache-2.0, Megvii) from their official GitHub release;
// - onnxruntime-web wasm files (MIT) copied from node_modules.
// Files land in public/ (git-ignored) and are served next to the site.
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const RELEASE = 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0'
const MODELS = { 'yolox_tiny.onnx': 20219662, 'yolox_nano.onnx': 3659407 }

const models = join(root, 'public', 'models')
mkdirSync(models, { recursive: true })
for (const [name, size] of Object.entries(MODELS)) {
  const dest = join(models, name)
  if (existsSync(dest) && statSync(dest).size === size) continue
  process.stdout.write(`Téléchargement ${name}… `)
  const r = await fetch(`${RELEASE}/${name}`)
  if (!r.ok) throw new Error(`${name} : HTTP ${r.status}`)
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length !== size) throw new Error(`${name} : taille inattendue ${buf.length} (attendu ${size})`)
  writeFileSync(dest, buf)
  console.log(`${(size / 1e6).toFixed(1)} Mo`)
}
writeFileSync(join(models, 'LICENSE-YOLOX.txt'),
  'YOLOX models (yolox_tiny.onnx, yolox_nano.onnx) — Copyright (c) Megvii Inc. — Apache License 2.0\n'
  + 'Source: https://github.com/Megvii-BaseDetection/YOLOX (release 0.1.1rc0)\n')

const ort = join(root, 'public', 'ort')
mkdirSync(ort, { recursive: true })
const dist = join(root, 'node_modules', 'onnxruntime-web', 'dist')
for (const f of ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  copyFileSync(join(dist, f), join(ort, f))
}
console.log('Vision : modèles et moteur onnxruntime prêts.')
