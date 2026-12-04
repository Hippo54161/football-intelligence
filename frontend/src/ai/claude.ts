/* Claude client used directly from the browser with the user's own API key.
   The key is kept in this browser's localStorage only and sent only to api.anthropic.com. */
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { z } from 'zod/v4'

export const MODEL = 'claude-opus-5-5'
const KEY = 'fi_anthropic_key'
// Opus 5.5 list prices (USD per million tokens) — used only for the estimates shown before a run.
export const PRICE = { input: 4, output: 20 }

export function getAnthropicKey(): string {
  try { return localStorage.getItem(KEY) ?? '' } catch { return '' }
}
export function setAnthropicKey(k: string) {
  try { if (k) localStorage.setItem(KEY, k.trim()); else localStorage.removeItem(KEY) } catch { /* storage blocked */ }
}
export const hasKey = () => getAnthropicKey().length > 0

function client(): Anthropic {
  const apiKey = getAnthropicKey()
  if (!apiKey) throw new Error('Aucune clé API Anthropic : ajoutez-la dans « Analyste IA → Clé Claude ».')
  // The key belongs to the person using this browser; requests go straight from the browser to Anthropic.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true })
}

export type Usage = { input: number; output: number; costUsd: number }
const usageOf = (u: { input_tokens: number; output_tokens: number }): Usage => ({
  input: u.input_tokens, output: u.output_tokens,
  costUsd: (u.input_tokens * PRICE.input + u.output_tokens * PRICE.output) / 1e6,
})

export function friendlyError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Clé API refusée : vérifiez-la dans « Analyste IA → Clé Claude ».'
  if (e instanceof Anthropic.PermissionDeniedError) return 'Cette clé n\'a pas accès au modèle demandé.'
  if (e instanceof Anthropic.RateLimitError) return 'Limite de requêtes atteinte : réessayez dans une minute.'
  if (e instanceof Anthropic.BadRequestError) return `Requête refusée par l'API : ${e.message}`
  if (e instanceof Anthropic.APIConnectionError) return 'Impossible de joindre api.anthropic.com (connexion Internet ?).'
  if (e instanceof Anthropic.APIError) return `Erreur de l'API (${e.status}) : ${e.message}`
  return e instanceof Error ? e.message : String(e)
}

export type Content = Anthropic.Beta.Messages.BetaContentBlockParam[]

async function create(system: string, content: Content, maxTokens: number, effort: 'low' | 'medium' | 'high',
  format?: ReturnType<typeof zodOutputFormat>) {
  const res = await client().beta.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: format ? { effort, format } : { effort },
    system,
    messages: [{ role: 'user', content }],
  })
  if (res.stop_reason === 'refusal') throw new Error('Le modèle a refusé cette demande.')
  const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  return { text, usage: usageOf(res.usage), model: res.model, truncated: res.stop_reason === 'max_tokens' }
}

export async function askText(system: string, content: Content, maxTokens = 16000, effort: 'low' | 'medium' | 'high' = 'medium') {
  return create(system, content, maxTokens, effort)
}

export async function askJson<T>(system: string, content: Content, schema: z.ZodType<T>, maxTokens = 16000,
  effort: 'low' | 'medium' | 'high' = 'medium') {
  const r = await create(system, content, maxTokens, effort, zodOutputFormat(schema))
  if (r.truncated) throw new Error('Réponse tronquée (trop longue) : réduisez la plage analysée.')
  const parsed = schema.safeParse(JSON.parse(r.text))
  if (!parsed.success) throw new Error('Réponse de l\'IA au mauvais format.')
  return { data: parsed.data, usage: r.usage, model: r.model }
}

/** Minimal call to check that the key works (a few tokens). */
export async function testKey(): Promise<string> {
  const r = await create('Réponds en un mot.', [{ type: 'text', text: 'Réponds simplement « OK ».' }], 64, 'low')
  return `Clé valide — modèle ${r.model}.`
}
