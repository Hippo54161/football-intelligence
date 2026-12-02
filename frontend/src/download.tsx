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
