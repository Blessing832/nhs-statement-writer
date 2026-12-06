'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

interface FileRow { id: string; category: string; file_name: string; mime_type: string | null; size_bytes: number | null; created_at: string; url: string | null; used?: boolean }

const fmtSize = (n: number | null) => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

// Files kept on a candidate's profile (band evidence, certificates...). Admin only; never sent to any AI.
export default function CandidateFiles({ clientId, token }: { clientId: string; token: string }) {
  const [files, setFiles] = useState<FileRow[]>([])
  const [categories, setCategories] = useState<string[]>(['Band evidence', 'Certificate', 'Other'])
  const [category, setCategory] = useState('Band evidence')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/admin/clients/${clientId}/files`, { headers: { 'x-admin-token': token } })
      const d = await r.json()
      if (!r.ok) { setError(d.error || 'Could not load the files.'); return }
      setError('')
      setFiles(d.files)
      if (Array.isArray(d.categories)) setCategories(d.categories)
    } catch { setError('Could not load the files.') }
  }, [clientId, token])

  useEffect(() => {
    let live = true
    fetch(`/api/admin/clients/${clientId}/files`, { headers: { 'x-admin-token': token } })
      .then(async (r) => ({ ok: r.ok, d: await r.json() }))
      .then(({ ok, d }) => {
        if (!live) return
        if (!ok) { setError(d.error || 'Could not load the files.'); return }
        setFiles(d.files)
        if (Array.isArray(d.categories)) setCategories(d.categories)
      })
      .catch(() => { if (live) setError('Could not load the files.') })
    return () => { live = false }
  }, [clientId, token])

  const upload = async (list: FileList | File[]) => {
    setBusy(true); setError('')
    for (const f of Array.from(list)) {
      const fd = new FormData()
      fd.append('file', f)
      fd.append('category', category)
      try {
        const r = await fetch(`/api/admin/clients/${clientId}/files`, { method: 'POST', headers: { 'x-admin-token': token }, body: fd })
        const d = await r.json().catch(() => ({}))
        if (!r.ok) { setError(`${f.name}: ${d.error || 'upload failed'}`); break }
      } catch { setError(`${f.name}: upload failed`); break }
    }
    setBusy(false)
    if (input.current) input.current.value = ''
    void load()
  }

  const remove = async (f: FileRow) => {
    if (!window.confirm(`Delete "${f.file_name}"? This cannot be undone.`)) return
    const r = await fetch(`/api/admin/clients/${clientId}/files?fileId=${f.id}`, { method: 'DELETE', headers: { 'x-admin-token': token } })
    if (!r.ok) setError('Could not delete that file.')
    void load()
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 mt-6 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100">
        <h2 className="font-bold text-gray-900">Files and evidence</h2>
        <p className="text-xs text-gray-500 mt-0.5">Band evidence, certificates and other documents for this candidate. Only admins can see them. The text of PDF, Word and text files is read by the writer when it writes (names and ID numbers are removed first). Images and scans are stored but not read.</p>
      </div>
      <div className="p-6 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <select value={category} onChange={(e) => setCategory(e.target.value)} className="border border-gray-300 rounded-md px-3 py-2 text-sm text-gray-800" aria-label="Type of file">
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button type="button" onClick={() => input.current?.click()} disabled={busy}
            className="px-4 py-2 rounded-md text-sm font-medium text-white cursor-pointer disabled:opacity-60" style={{ background: '#0B4F6C' }}>
            {busy ? 'Uploading…' : 'Choose files'}
          </button>
          <input ref={input} type="file" multiple className="hidden" accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.doc,.docx,.xls,.xlsx,.txt"
            onChange={(e) => e.target.files && e.target.files.length > 0 && void upload(e.target.files)} />
        </div>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) void upload(e.dataTransfer.files) }}
          className={`rounded-md border-2 border-dashed px-4 py-5 text-center text-sm ${dragging ? 'border-[#0B4F6C] bg-sky-50' : 'border-gray-200 text-gray-500'}`}
        >
          Drop files here, saved as “{category}”. PDF, image, Word, Excel or text, up to 10 MB each.
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {files.length === 0 && !error ? (
          <p className="text-sm text-gray-400">No files uploaded yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100 border border-gray-100 rounded-md">
            {files.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  {f.url
                    ? <a href={f.url} target="_blank" rel="noreferrer" className="font-medium text-[#0B4F6C] hover:underline truncate block">{f.file_name}</a>
                    : <span className="font-medium text-gray-700 truncate block">{f.file_name}</span>}
                  <p className="text-xs text-gray-400">{f.category} · {fmtSize(f.size_bytes)} · {new Date(f.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · {f.used ? <span className="text-green-700">Read by the writer</span> : <span className="text-amber-700">Not read by the writer (image, scan or unsupported file)</span>}</p>
                </div>
                <button type="button" onClick={() => void remove(f)} className="text-xs text-red-600 hover:underline cursor-pointer shrink-0">Delete</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
