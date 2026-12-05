import { useState, type ReactNode } from 'react'
import { downloadApi } from './engine'

/** Button that asks the in-browser engine for a generated file and saves it. */
export function DownloadButton({ path, className, children }: { path: string; className?: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  return (
    <span className="dl-wrap">
      <button className={className} disabled={busy} title={err || undefined}
        onClick={async () => { setBusy(true); setErr(''); try { await downloadApi(path) } catch (e) { setErr(String(e)) } finally { setBusy(false) } }}>
        {busy ? '…' : children}
      </button>
      {err && <span className="error small">{err}</span>}
    </span>
  )
}

const SKIP = ['rp-tools', 'card-help', 'engine-pill', 'no-pdf', 'section-tabs']

/** PDF of what is on screen: the page (main area) captured as it looks, cut into A4 pages between cards.
    Libraries (html-to-image, jsPDF, both MIT) are loaded only when the button is used. */
async function screenPdf(title: string, onStep: (s: string) => void) {
  const main = document.querySelector('main') as HTMLElement | null
  if (!main) throw new Error('Rien à exporter')
  onStep('Capture de la page…')
  const [{ toCanvas }, { jsPDF }] = await Promise.all([import('html-to-image'), import('jspdf')])
  const bg = getComputedStyle(document.body).backgroundColor || '#070707'
  const w = main.scrollWidth, h = main.scrollHeight
  const ratio = Math.min(2, 30000 / Math.max(1, h))   // stay under browser canvas limits on very long pages
  const canvas = await toCanvas(main, {
    pixelRatio: ratio, backgroundColor: bg, cacheBust: false, width: w, height: h,
    filter: (n) => !(n instanceof HTMLElement && SKIP.some((c) => n.classList?.contains(c))),
  })
  onStep('Mise en pages…')
  // cut between cards when possible
  const top = main.getBoundingClientRect().top - main.scrollTop
  const cuts = [...main.querySelectorAll('.card, .tile, .scoreboard, .mc-picker')]
    .map((el) => (el.getBoundingClientRect().bottom - top + 6) * ratio).filter((y) => y > 0).sort((a, b) => a - b)
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true })
  const pw = 210, ph = 297, margin = 8, head = 10
  const imgW = pw - 2 * margin
  const pxPerMm = canvas.width / imgW
  const pageH = Math.floor((ph - 2 * margin - head) * pxPerMm)
  const date = new Date().toLocaleDateString('fr-FR')
  let y = 0, page = 0
  while (y < canvas.height - 2) {
    const limit = y + pageH
    const fit = cuts.filter((c) => c > y + pageH * 0.35 && c <= limit)
    const end = limit >= canvas.height ? canvas.height : (fit.length ? fit[fit.length - 1] : limit)
    const slice = document.createElement('canvas')
    slice.width = canvas.width; slice.height = Math.ceil(end - y)
    const ctx = slice.getContext('2d')!
    ctx.fillStyle = bg; ctx.fillRect(0, 0, slice.width, slice.height)
    ctx.drawImage(canvas, 0, y, canvas.width, slice.height, 0, 0, canvas.width, slice.height)
    if (page > 0) pdf.addPage()
    pdf.setFillColor(7, 7, 7); pdf.rect(0, 0, pw, ph, 'F')
    pdf.setTextColor(245, 228, 0); pdf.setFontSize(9); pdf.text('Football Intelligence', margin, margin + 3)
    pdf.setTextColor(200, 200, 195); pdf.text(title, margin + 38, margin + 3)
    pdf.setTextColor(140, 140, 135); pdf.setFontSize(7)
    pdf.text(`Exporté le ${date} · page ${page + 1}`, pw - margin, margin + 3, { align: 'right' })
    pdf.addImage(slice.toDataURL('image/jpeg', 0.9), 'JPEG', margin, margin + head, imgW, slice.height / pxPerMm)
    y = end; page++
  }
  pdf.setProperties({ title, creator: 'Football Intelligence' })
  const file = `${title.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 90)}.pdf`
  pdf.save(file)
}

/** « PDF de cette page » : same rendering as the screen (charts, pitches, photos). */
export function ScreenPdfButton({ title, className = 'btn ghost', label = 'PDF de cette page' }: { title: string; className?: string; label?: string }) {
  const [step, setStep] = useState('')
  const [err, setErr] = useState('')
  return (
    <span className="dl-wrap no-pdf">
      <button className={className} disabled={!!step} title="Exporte la page telle qu'elle s'affiche (graphiques, terrains, photos) en PDF A4"
        onClick={async () => { setErr(''); try { await screenPdf(title, setStep) } catch (e) { setErr(String((e as Error).message ?? e)) } finally { setStep('') } }}>
        {step || label}
      </button>
      {err && <span className="error small">{err}</span>}
    </span>
  )
}
