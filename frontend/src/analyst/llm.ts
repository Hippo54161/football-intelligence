/* Optional local language model. Free and open only:
   - WebLLM (Apache-2.0) running Qwen2.5-Instruct (Apache-2.0: 0.5B, 1.5B, 7B) on WebGPU, inside the browser;
   - or Ollama on the user's machine (MIT), if it is running and allows this origin (OLLAMA_ORIGINS).
   Qwen2.5-3B is deliberately excluded (Qwen Research licence, non-commercial).
   The model never computes statistics: it only maps a question to a plan and rephrases computed facts. */
import { INTENTS, type Entity, type Plan } from './intents'

export type Hardware = { webgpu: boolean; f16: boolean; maxBufferMB: number | null; memoryGB: number | null; freeDiskMB: number | null; adapter: string | null }
export type ModelChoice = { id: string; label: string; vramMB: number; tier: 'léger' | 'standard' | 'avancé'; reason: string }
export type LlmStatus =
  | { state: 'none'; reason: string }
  | { state: 'loading'; progress: number; text: string; model: string }
  | { state: 'ready'; backend: 'webllm' | 'ollama'; model: string; loadMs: number }
  | { state: 'error'; reason: string }

const QWEN = { '0.5': 'Qwen2.5-0.5B-Instruct', '1.5': 'Qwen2.5-1.5B-Instruct', '7': 'Qwen2.5-7B-Instruct' } as const

export async function detectHardware(): Promise<Hardware> {
  const nav = navigator as Any
  const hw: Hardware = { webgpu: false, f16: false, maxBufferMB: null, memoryGB: nav.deviceMemory ?? null, freeDiskMB: null, adapter: null }
  try {
    const est = await navigator.storage?.estimate?.()
    if (est?.quota) hw.freeDiskMB = Math.round(((est.quota ?? 0) - (est.usage ?? 0)) / 1e6)
  } catch { /* not exposed */ }
  try {
    const adapter = await nav.gpu?.requestAdapter?.({ powerPreference: 'high-performance' })
    if (adapter) {
      hw.webgpu = true
      hw.f16 = adapter.features.has('shader-f16')
      hw.maxBufferMB = Math.round(adapter.limits.maxBufferSize / 1e6)
      hw.adapter = adapter.info?.description || adapter.info?.vendor || null
    }
  } catch { /* WebGPU unavailable */ }
  return hw
}

/** Picks the largest licence-compatible model that fits; never downloads anything by itself. */
export async function chooseModels(hw: Hardware): Promise<ModelChoice[]> {
  if (!hw.webgpu) return []
  const { prebuiltAppConfig } = await import('@mlc-ai/web-llm')
  const q = hw.f16 ? 'q4f16_1' : 'q4f32_1'
  const out: ModelChoice[] = []
  for (const [size, base] of Object.entries(QWEN)) {
    const id = `${base}-${q}-MLC`
    const rec = prebuiltAppConfig.model_list.find((m) => m.model_id === id)
    if (!rec) continue
    const vram = Math.round(rec.vram_required_MB ?? 0)
    const tier = size === '0.5' ? 'léger' : size === '1.5' ? 'standard' : 'avancé'
    const memOk = hw.memoryGB === null || hw.memoryGB >= (size === '7' ? 8 : size === '1.5' ? 4 : 2)
    const diskOk = hw.freeDiskMB === null || hw.freeDiskMB > vram * 1.2
    if (!memOk || !diskOk) continue
    out.push({ id, label: `Qwen2.5 ${size}B (${q})`, vramMB: vram, tier,
      reason: `${tier} · ≈ ${vram} Mo de mémoire GPU · licence Apache-2.0` })
  }
  return out
}

type Engine = { chat: { completions: { create: (o: Any) => Promise<Any> } } }
let engine: Engine | null = null
let ollama: { model: string } | null = null

export async function loadWebLLM(id: string, onProgress: (p: number, text: string) => void): Promise<number> {
  const t0 = performance.now()
  const { CreateMLCEngine } = await import('@mlc-ai/web-llm')
  engine = (await CreateMLCEngine(id, { initProgressCallback: (r) => onProgress(r.progress, r.text) })) as unknown as Engine
  ollama = null
  return Math.round(performance.now() - t0)
}

export async function detectOllama(): Promise<string[] | null> {
  try {
    const r = await fetch('http://localhost:11434/api/tags', { signal: AbortSignal.timeout(1500) })
    if (!r.ok) return null
    return ((await r.json()).models ?? []).map((m: Any) => m.name)
  } catch { return null }
}
export function selectOllama(model: string) { ollama = { model }; engine = null }

async function complete(system: string, user: string, json: boolean): Promise<string> {
  if (engine) {
    const r = await engine.chat.completions.create({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.1, max_tokens: json ? 200 : 400, ...(json ? { response_format: { type: 'json_object' } } : {}) })
    return r.choices[0]?.message?.content ?? ''
  }
  if (ollama) {
    const r = await fetch('http://localhost:11434/api/chat', { method: 'POST', body: JSON.stringify({ model: ollama.model, stream: false,
      options: { temperature: 0.1 }, ...(json ? { format: 'json' } : {}), messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) })
    return (await r.json()).message?.content ?? ''
  }
  throw new Error('Aucun modèle local chargé')
}
export const llmReady = () => engine !== null || ollama !== null

/** Asks the model for a plan; the answer is validated and resolved against known entities only. */
export async function planWithLlm(question: string, players: Entity[], clubs: Entity[]): Promise<Plan | null> {
  const sys = `Tu convertis une question de football en JSON. Réponds UNIQUEMENT par un objet JSON :
{"intent": un de ${JSON.stringify(INTENTS)}, "players": [noms de joueurs cités], "clubs": [noms de clubs cités], "lastN": nombre ou null, "period": 1, 2 ou null}`
  let raw: Any
  try { raw = JSON.parse(await complete(sys, question, true)) } catch { return null }
  if (!INTENTS.includes(raw?.intent)) return null
  const resolve = (names: unknown, list: Entity[]) => (Array.isArray(names) ? names : []).map((n) => {
    const s = String(n).toLowerCase()
    return list.find((e) => e.name.toLowerCase() === s) ?? list.find((e) => e.name.toLowerCase().includes(s) && s.length >= 4)
  }).filter(Boolean).map((e) => (e as Entity).id)
  const lastN = Number.isInteger(raw.lastN) && raw.lastN > 0 && raw.lastN <= 100 ? raw.lastN : null
  return { intent: raw.intent, players: resolve(raw.players, players), clubs: resolve(raw.clubs, clubs), lastN,
    period: raw.period === 1 || raw.period === 2 ? raw.period : null, confidence: 0.6, source: 'modèle local' }
}

/** Rephrases computed facts. Rejects any output containing a number absent from the facts. */
export async function interpret(question: string, facts: string[], limits: string[]): Promise<string | null> {
  if (!facts.length) return null
  const sys = `Tu es analyste football. Réponds en français, en 3 à 5 phrases, à la question en utilisant UNIQUEMENT les faits fournis.
N'ajoute aucun chiffre qui n'apparaît pas dans les faits. Signale les limites. Distingue ce qui est observé de ce qui est une interprétation.`
  const text = await complete(sys, `Question : ${question}\nFaits calculés :\n- ${facts.join('\n- ')}\nLimites :\n- ${limits.join('\n- ') || 'aucune'}`, false)
  const allowed = new Set((facts.join(' ') + ' ' + limits.join(' ')).match(/\d+(?:[.,]\d+)?/g)?.map((n) => n.replace(',', '.')) ?? [])
  const used = text.match(/\d+(?:[.,]\d+)?/g)?.map((n) => n.replace(',', '.')) ?? []
  const bad = used.filter((n) => !allowed.has(n) && !['1', '2', '3', '4', '5', '90'].includes(n))
  return bad.length ? null : text.trim()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
