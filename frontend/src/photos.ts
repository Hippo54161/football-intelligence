/* Free-licence player photos and identity facts: Wikidata (who is it? birth date, height, foot; CC0)
   + Wikimedia Commons (the image, its author and licence).
   A photo is kept only when exactly one association-football player matches the name AND the nationality
   (when known); otherwise no photo, never a guess. Only the player's public name and nationality are sent. */
import { api, type Any } from './api'

const WD = 'https://www.wikidata.org/w/api.php'
const COMMONS = 'https://commons.wikimedia.org/w/api.php'
const FOOTBALLER = 'Q937857'

const LOOKUP_VERSION = '3:'   // must match backend player_routes.LOOKUP_VERSION

export type Photo = {
  photo_url: string | null; photo_credit: string | null; photo_page: string | null
  wikidata_id?: string | null; birth_date?: string | null; height_cm?: number | null; foot?: string | null
}
const labelCache = new Map<string, string>()   // Wikidata item -> English label (countries, footedness)

async function labels(idsList: string[]): Promise<Record<string, string>> {
  const missing = [...new Set(idsList)].filter((i) => !labelCache.has(i))
  for (let i = 0; i < missing.length; i += 45) {
    const ce = (await get(WD, { action: 'wbgetentities', ids: missing.slice(i, i + 45).join('|'), props: 'labels', languages: 'en' })).entities ?? {}
    for (const [k, v] of Object.entries(ce)) labelCache.set(k, norm((v as Any).labels?.en?.value ?? ''))
  }
  return Object.fromEntries(idsList.map((i) => [i, labelCache.get(i) ?? '']))
}

/** Birth date (day precision only), height in cm and strong foot from the matched Wikidata item. */
async function bioOf(item: Any) {
  const c = item.claims ?? {}
  const t = c.P569?.[0]?.mainsnak?.datavalue?.value
  const birth = t && t.precision >= 11 ? String(t.time).slice(1, 11) : null
  const h = c.P2048?.[0]?.mainsnak?.datavalue?.value
  const unit = String(h?.unit ?? '').split('/').pop()
  const height = h ? (unit === 'Q174728' ? Number(h.amount) : unit === 'Q11573' ? Number(h.amount) * 100 : null) : null
  const footIds = ids(c, 'P552')
  let foot: string | null = null
  if (footIds.length === 1) {
    const l = (await labels(footIds))[footIds[0]]
    foot = l.includes('ambidext') ? 'les deux' : l.includes('right') ? 'droit' : l.includes('left') ? 'gauche' : null
  }
  return { wikidata_id: item.id as string, birth_date: birth, height_cm: height && Number.isFinite(height) ? height : null, foot }
}

export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
// provider country names that differ from Wikidata labels
const COUNTRY_ALIASES: Record<string, string[]> = {
  'united states': ['united states of america'], 'korea republic': ['south korea'], 'cote d ivoire': ['ivory coast'],
  'england': ['united kingdom'], 'wales': ['united kingdom'], 'scotland': ['united kingdom'], 'northern ireland': ['united kingdom'],
  'czech republic': ['czechia'], 'turkey': ['turkiye'], 'netherlands': ['kingdom of the netherlands'], 'iran': ['islamic republic of iran'],
}

async function get(url: string, params: Record<string, string>): Promise<Any> {
  const q = new URLSearchParams({ ...params, format: 'json', origin: '*' })
  // Wikimedia throttles bursts (429, often seen by the browser as a network error): wait and retry
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(`${url}?${q}`)
      if (r.ok) return r.json()
      if (r.status !== 429 && r.status < 500) throw new Error(`HTTP ${r.status}`)
    } catch (e) {
      if (attempt >= 4 || (e instanceof Error && e.message.startsWith('HTTP 4'))) throw e
    }
    if (attempt >= 4) throw new Error('Wikimedia indisponible')
    await new Promise((res) => setTimeout(res, 1500 * 2 ** attempt))
  }
}

const ids = (claims: Any, prop: string): string[] => (claims?.[prop] ?? []).map((c: Any) => c.mainsnak?.datavalue?.value?.id).filter(Boolean)

/** Wikidata item of the player, or null when absent or ambiguous. */
async function findItem(names: string[], nationality?: string | null): Promise<Any | null> {
  for (const name of [...new Set(names.filter(Boolean))]) {
    const s = await get(WD, { action: 'wbsearchentities', search: name, language: 'en', uselang: 'en', type: 'item', limit: '10' })
    const all: Any[] = s.search ?? []
    // prefer items whose label or alias is exactly this name (e.g. 'Kylian Mbappé', not his brother)
    const exact = all.filter((h) => norm(h.match?.text ?? '') === norm(name) || norm(h.label ?? '') === norm(name))
    const hits: string[] = (exact.length ? exact : all).map((h: Any) => h.id)
    if (!hits.length) continue
    const ents = (await get(WD, { action: 'wbgetentities', ids: hits.join('|'), props: 'claims' })).entities ?? {}
    // a real person (instance of human, Q5) whose occupation is association football player: excludes video-game characters, books...
    const players = hits.map((id) => ents[id]).filter((e: Any) => e && ids(e.claims, 'P31').includes('Q5') && ids(e.claims, 'P106').includes(FOOTBALLER))
    if (!players.length) continue
    let kept = players
    if (nationality) {
      const cids = [...new Set(players.flatMap((e: Any) => [...ids(e.claims, 'P27'), ...ids(e.claims, 'P1532')]))]
      const countryLabels = await labels(cids)
      const want = norm(nationality)
      const accepted = [want, ...(COUNTRY_ALIASES[want] ?? [])]
      kept = players.filter((e: Any) => [...ids(e.claims, 'P27'), ...ids(e.claims, 'P1532')].some((c) => accepted.includes(countryLabels[c])))
    }
    if (kept.length === 1) return kept[0]
    if (kept.length > 1) return null   // several footballers with this name and nationality: do not guess
  }
  return null
}

const strip = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim()

/** Look up a free photo; returns empty fields when none is reliable. */
export async function lookupPhoto(names: string[], nationality?: string | null): Promise<Photo> {
  const item = await findItem(names, nationality)
  if (!item) return { photo_url: null, photo_credit: null, photo_page: null }
  const bio = await bioOf(item)
  const none = { photo_url: null, photo_credit: null, photo_page: null, ...bio }
  const file = item.claims?.P18?.[0]?.mainsnak?.datavalue?.value
  if (!file) return none
  const q = await get(COMMONS, { action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '240' })
  const info: Any = Object.values(q.query?.pages ?? {})[0]
  const ii = info?.imageinfo?.[0]
  const meta = ii?.extmetadata ?? {}
  const author = meta.Artist?.value ? strip(meta.Artist.value) : null
  const licence = meta.LicenseShortName?.value ? strip(meta.LicenseShortName.value) : null
  const raw = String(ii?.thumburl ?? ii?.url ?? '').split('?')[0]   // drop tracking parameters
  const url = /^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(raw) ? raw : null
  if (!url || !licence) return none
  return { photo_url: url, photo_credit: `${author ?? 'Auteur non indiqué'} · ${licence} · Wikimedia Commons`, photo_page: ii.descriptionurl ?? null, ...bio }
}

/** Fill missing photos for these players ({id, name, short_name?, nationality?, photo_checked?}); a player already
    looked up is never re-checked. */
export async function ensurePhotos(players: Any[], onPhoto: (id: number, p: Photo) => void, concurrency = 2,
  onProgress?: (done: number, total: number, failed: number) => void): Promise<{ done: number; failed: number }> {
  // 'photo_checked' starting with LOOKUP_VERSION = already looked up with the current rules
  const todo = players.filter((p) => !String(p.photo_checked ?? '').startsWith(LOOKUP_VERSION) && p.id != null)
  let done = 0, failed = 0
  let i = 0
  const worker = async () => {
    while (i < todo.length) {
      const p = todo[i++]
      try {
        // a one-word usual name ('Rodri', 'Danilo') is too vague on its own: search the full name only
        const short = p.short_name && p.short_name.trim().includes(' ') ? p.short_name : null
        const photo = await lookupPhoto([short ?? p.name, p.name], p.nationality)
        await api.put(`/players/${p.id}/photo`, photo)
        onPhoto(p.id, photo)
      } catch { failed++ /* offline or still throttled: tried again on a later visit */ }
      onProgress?.(++done, todo.length, failed)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return { done, failed }
}
