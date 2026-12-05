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
  const restore = await flattenSvgs(main)
  try {
    return await capture(main, title, bg, onStep, toCanvas, jsPDF)
  } finally { restore() }
}

/** Pitch drawings scale a small drawing (metres) with a viewBox; copying computed styles breaks them, so they are
    swapped for self-contained images (same size, with the page's CSS embedded) during the capture. */
async function flattenSvgs(root: HTMLElement): Promise<() => void> {
  const css = [...document.styleSheets].map((sh) => { try { return [...sh.cssRules].map((r) => r.cssText).join('\n') } catch { return '' } }).join('\n')
  const swaps: [SVGSVGElement, HTMLImageElement][] = []
  for (const svg of [...root.querySelectorAll('svg')] as SVGSVGElement[]) {
    if (!svg.getAttribute('viewBox') || svg.getAttribute('width')) continue   // charts with fixed size are captured fine
    const r = svg.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.setAttribute('width', String(r.width)); clone.setAttribute('height', String(r.height))
    clone.setAttribute('class', `${svg.getAttribute('class') ?? ''}`)
    // an SVG shown as an image cannot load outside files: embed photos (Wikimedia, CORS allowed) as data
    for (const im of [...clone.querySelectorAll('image')]) {
      const href = im.getAttribute('href') ?? ''
      if (!href.startsWith('http')) continue
      try {
        const b = await (await fetch(href)).blob()
        im.setAttribute('href', await new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.readAsDataURL(b) }))
      } catch { im.remove() }
    }
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style')
    style.textContent = css
    clone.insertBefore(style, clone.firstChild)
    const img = new Image()
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    img.style.cssText = `width:${r.width}px;height:${r.height}px;display:block`
    await img.decode().catch(() => undefined)
    svg.replaceWith(img)
    swaps.push([svg, img])
  }
  return () => { for (const [svg, img] of swaps) img.replaceWith(svg) }
}

async function capture(main: HTMLElement, title: string, bg: string, onStep: (s: string) => void,
  toCanvas: typeof import('html-to-image').toCanvas, jsPDF: typeof import('jspdf').jsPDF) {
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
