/* Free-licence player photos: Wikidata (who is it?) + Wikimedia Commons (the image, its author and licence).
   A photo is kept only when exactly one association-football player matches the name AND the nationality
   (when known); otherwise no photo, never a guess. Only the player's public name and nationality are sent. */
import { api, type Any } from './api'

const WD = 'https://www.wikidata.org/w/api.php'
const COMMONS = 'https://commons.wikimedia.org/w/api.php'
const FOOTBALLER = 'Q937857'

const LOOKUP_VERSION = '2:'

export type Photo = { photo_url: string | null; photo_credit: string | null; photo_page: string | null }

export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
// provider country names that differ from Wikidata labels
const COUNTRY_ALIASES: Record<string, string[]> = {
  'united states': ['united states of america'], 'korea republic': ['south korea'], 'cote d ivoire': ['ivory coast'],
  'england': ['united kingdom'], 'wales': ['united kingdom'], 'scotland': ['united kingdom'], 'northern ireland': ['united kingdom'],
  'czech republic': ['czechia'], 'turkey': ['turkiye'], 'netherlands': ['kingdom of the netherlands'], 'iran': ['islamic republic of iran'],
}

async function get(url: string, params: Record<string, string>): Promise<Any> {
  const q = new URLSearchParams({ ...params, format: 'json', origin: '*' })
  const r = await fetch(`${url}?${q}`)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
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
      const labels: Record<string, string> = {}
      for (let i = 0; i < cids.length; i += 45) {
        const ce = (await get(WD, { action: 'wbgetentities', ids: cids.slice(i, i + 45).join('|'), props: 'labels', languages: 'en' })).entities ?? {}
        for (const [k, v] of Object.entries(ce)) labels[k] = norm((v as Any).labels?.en?.value ?? '')
      }
      const want = norm(nationality)
      const accepted = [want, ...(COUNTRY_ALIASES[want] ?? [])]
      kept = players.filter((e: Any) => [...ids(e.claims, 'P27'), ...ids(e.claims, 'P1532')].some((c) => accepted.includes(labels[c])))
    }
    if (kept.length === 1) return kept[0]
    if (kept.length > 1) return null   // several footballers with this name and nationality: do not guess
  }
  return null
}

const strip = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim()

/** Look up a free photo; returns empty fields when none is reliable. */
export async function lookupPhoto(names: string[], nationality?: string | null): Promise<Photo> {
  const none = { photo_url: null, photo_credit: null, photo_page: null }
  const item = await findItem(names, nationality)
  const file = item?.claims?.P18?.[0]?.mainsnak?.datavalue?.value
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
  return { photo_url: url, photo_credit: `${author ?? 'Auteur non indiqué'} · ${licence} · Wikimedia Commons`, photo_page: ii.descriptionurl ?? null }
}

/** Fill missing photos for these players ({id, name, short_name?, nationality?, photo_checked?}); a player already
    looked up is never re-checked. */
export async function ensurePhotos(players: Any[], onPhoto: (id: number, p: Photo) => void, concurrency = 2) {
  // 'photo_checked' starting with LOOKUP_VERSION = already looked up with the current rules
  const todo = players.filter((p) => !p.photo_url && !String(p.photo_checked ?? '').startsWith(LOOKUP_VERSION) && p.id != null)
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
      } catch { /* offline or rate-limited: tried again on a later visit */ }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
}
