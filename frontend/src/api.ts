/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any

async function handle(r: Response) {
  if (!r.ok) {
    let msg = `${r.status}`
    try { msg = (await r.json()).detail ?? msg } catch { /* not json */ }
    throw new Error(msg)
  }
  return r.json()
}

import { engineFetch } from './engine'

export const getKey = () => localStorage.getItem('fi_api_key') ?? ''
export const setKey = (k: string) => (k ? localStorage.setItem('fi_api_key', k) : localStorage.removeItem('fi_api_key'))
const auth = (): Record<string, string> => (getKey() ? { 'X-API-Key': getKey() } : {})
const json = () => ({ 'Content-Type': 'application/json', ...auth() })

export const api = {
  get: (path: string): Promise<Any> => engineFetch(`/api${path}`, { headers: auth() }).then(handle),
  post: (path: string, body: unknown): Promise<Any> =>
    engineFetch(`/api${path}`, { method: 'POST', headers: json(), body: JSON.stringify(body) }).then(handle),
  put: (path: string, body: unknown): Promise<Any> =>
    engineFetch(`/api${path}`, { method: 'PUT', headers: json(), body: JSON.stringify(body) }).then(handle),
  del: (path: string): Promise<Any> => engineFetch(`/api${path}`, { method: 'DELETE', headers: auth() }).then(handle),
  upload: (path: string, form: FormData): Promise<Any> => engineFetch(`/api${path}`, { method: 'POST', body: form, headers: auth() }).then(handle),
}

export const fmt = (v: unknown, d = 2): string => {
  if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) return '—'
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('fr-FR') : v.toLocaleString('fr-FR', { maximumFractionDigits: d })
  return String(v)
}
