/* AI video analysis: frames sampled in the browser, described by Claude (vision).
   This is snapshot analysis, not frame-by-frame tracking: every action is stored "to validate". */
import { z } from 'zod/v4'
import { askJson, MODEL, PRICE, type Content, type Usage } from './claude'

export const ACTIONS = ['passe', 'tir', 'dribble', 'duel', 'tacle', 'interception', 'récupération', 'pressing', 'appel',
  'placement', 'perte de balle', 'dégagement', 'duel aérien', 'contrôle', 'autre'] as const

const BatchSchema = z.object({
  target_visible: z.boolean(),
  actions: z.array(z.object({
    t: z.number(), action: z.enum(ACTIONS), description: z.string(), tactical_note: z.string(),
    importance: z.number(), confidence: z.number(), is_target: z.boolean(),
  })),
  competences: z.array(z.object({
    competence: z.string(), observed: z.boolean(), quality: z.number().nullable(), t: z.number().nullable(), note: z.string(),
  })),
  limits: z.string(),
})

export type Target = { name: string; shirt: string; teamColor: string; role: string; competences: string[] }
export type Frame = { t: number; data: string }
export type AnalysisResult = {
  actions: z.infer<typeof BatchSchema>['actions']
  competences: { competence: string; score: number | null; observations: number; evidence: { t: number; note: string }[]; rationale: string }[]
  usage: Usage; model: string; frames: number; limits: string[]
}

const W = 768, H = 432
export const tokensPerImage = Math.ceil((W * H) / 750)

export function estimate(seconds: number, step: number, batch: number) {
  const frames = Math.floor(seconds / step) + 1
  const requests = Math.ceil(frames / batch)
  const input = frames * (tokensPerImage + 20) + requests * 1500
  const output = requests * 1800
  return { frames, requests, costUsd: (input * PRICE.input + output * PRICE.output) / 1e6 }
}

/** Seek a <video> and grab JPEG frames (base64) at the given times. */
export async function extractFrames(src: string, times: number[], onFrame?: (i: number) => void): Promise<Frame[]> {
  const v = document.createElement('video')
  v.muted = true; v.preload = 'auto'; v.src = src; v.crossOrigin = 'anonymous'
  await new Promise<void>((res, rej) => { v.onloadedmetadata = () => res(); v.onerror = () => rej(new Error('Vidéo illisible par le navigateur (format non pris en charge ?).')) })
  const canvas = document.createElement('canvas')
  const ratio = v.videoWidth && v.videoHeight ? v.videoHeight / v.videoWidth : H / W
  canvas.width = W; canvas.height = Math.round(W * ratio)
  const ctx = canvas.getContext('2d')!
  const out: Frame[] = []
  for (let i = 0; i < times.length; i++) {
    const t = Math.min(times[i], Math.max(0, v.duration - 0.05))
    await new Promise<void>((res) => { v.onseeked = () => res(); v.currentTime = t })
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
    out.push({ t, data: canvas.toDataURL('image/jpeg', 0.72).split(',')[1] })
    onFrame?.(i + 1)
  }
  v.removeAttribute('src'); v.load()
  return out
}

const system = (t: Target, step: number) => `Tu es analyste vidéo d'un club de football professionnel. Tu reçois des images extraites d'une vidéo de match, toutes les ${step} secondes, chacune précédée de son horodatage.
Joueur ciblé : ${t.name || 'non précisé'}, maillot n° ${t.shirt || 'inconnu'}, équipe en ${t.teamColor || 'couleur inconnue'}, poste ${t.role || 'inconnu'}.
Règles strictes :
- Décris uniquement ce qui est visible sur les images. N'invente aucune action, aucun joueur, aucun score.
- is_target = true seulement si le numéro ou des indices visuels sûrs (numéro, couleur ET position cohérente) identifient le joueur ciblé ; sinon false.
- Entre deux images espacées de ${step} s, une action peut n'être qu'inférée : baisse alors confidence (0 à 1).
- t = horodatage (en secondes) de l'image où l'action est la plus visible.
- importance : 1 (anodin) à 3 (décisif).
- Compétences à évaluer pour le joueur ciblé : ${t.competences.join(', ') || 'aucune'}. Pour chacune : observed = true seulement si une image montre une situation qui permet de juger ; quality de 0 à 100 dans ce cas, sinon null. Note brève et factuelle.
- limits : ce qui empêche une analyse fiable (angle, qualité, joueur hors champ, plan large…).
Réponds en français.`

export async function analyseVideo(opts: {
  src: string; from: number; to: number; step: number; batch: number; target: Target
  onProgress: (msg: string, pct: number) => void; signal?: { cancelled: boolean }
}): Promise<AnalysisResult> {
  const { src, from, to, step, batch, target, onProgress, signal } = opts
  const times: number[] = []
  for (let t = from; t <= to; t += step) times.push(+t.toFixed(2))
  onProgress('Extraction des images…', 2)
  const frames = await extractFrames(src, times, (i) => onProgress(`Extraction des images ${i}/${times.length}`, 2 + (i / times.length) * 18))
  const actions: AnalysisResult['actions'] = []
  const obs: Record<string, { quality: number; t: number | null; note: string }[]> = {}
  const usage: Usage = { input: 0, output: 0, costUsd: 0 }
  const limits: string[] = []
  let model = MODEL
  for (let i = 0; i < frames.length; i += batch) {
    if (signal?.cancelled) throw new Error('Analyse interrompue.')
    const chunk = frames.slice(i, i + batch)
    onProgress(`Analyse IA : images ${i + 1}–${i + chunk.length} sur ${frames.length}`, 20 + (i / frames.length) * 78)
    const content: Content = chunk.flatMap((f): Content => [
      { type: 'text', text: `Image à t=${f.t.toFixed(1)} s` },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: f.data } },
    ])
    content.push({ type: 'text', text: 'Analyse ces images selon les règles.' })
    const r = await askJson(system(target, step), content, BatchSchema, 8000, 'medium')
    model = r.model
    usage.input += r.usage.input; usage.output += r.usage.output; usage.costUsd += r.usage.costUsd
    actions.push(...r.data.actions)
    if (r.data.limits) limits.push(r.data.limits)
    for (const c of r.data.competences) {
      if (c.observed && c.quality !== null) (obs[c.competence] ??= []).push({ quality: c.quality, t: c.t, note: c.note })
    }
  }
  const competences = target.competences.map((name) => {
    const o = obs[name] ?? []
    return {
      competence: name,
      score: o.length ? Math.round((o.reduce((s, x) => s + x.quality, 0) / o.length) * 10) / 10 : null,
      observations: o.length,
      evidence: o.slice(0, 20).map((x) => ({ t: x.t ?? 0, note: x.note })),
      rationale: o.length ? `${o.length} situation(s) observée(s) sur ${frames.length} images.` : 'Aucune situation observable dans les images analysées.',
    }
  })
  onProgress('Terminé', 100)
  return { actions, competences, usage, model, frames: frames.length, limits: [...new Set(limits)].slice(0, 6) }
}
