/* AI-written player report from the platform's computed facts only. */
import type { Any } from '../api'
import { askText } from './claude'

const SYSTEM = `Tu es analyste de performance dans un club professionnel. Rédige un rapport individuel en français, en prose professionnelle (style analyste ou recruteur), à partir EXCLUSIVEMENT des faits JSON fournis.
Règles :
- N'invente aucune statistique, observation vidéo, information de carrière ou de contrat.
- Toute affirmation chiffrée reprend une valeur présente dans les faits.
- Signale explicitement les données manquantes.
- Préfixe chaque paragraphe par [Fait], [Calcul], [Interprétation], [Hypothèse] ou [Estimation IA vidéo].
- Garde les 12 sections dans l'ordre, avec leurs titres.`

export async function writeReport(report: Any) {
  const facts = JSON.stringify({ player: report.player, season: report.season, sections: report.sections, confidence: report.confidence })
  const r = await askText(SYSTEM, [{ type: 'text', text: `Faits (JSON) :\n${facts}` }], 16000, 'medium')
  const known = new Set((facts.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(',', '.')))
  const unverified = [...new Set((r.text.match(/\d+(?:[.,]\d+)?/g) ?? []).filter((n) => !known.has(n.replace(',', '.'))))]
  return { text: r.text, usage: r.usage, model: r.model, unverified }
}
