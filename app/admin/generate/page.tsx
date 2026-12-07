'use client'
import { useState, useRef, useEffect, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { useAdminToken } from '@/lib/admin-context'
import { FileDropZone } from '@/components/FileDropZone'
import { StatementAnalysis, CoverageReport, ConfirmedCriteria, CriteriaChecklistData } from '@/lib/types'
import { CriteriaChecklist, type ChecklistDraft } from '@/components/CriteriaChecklist'
import { AiEngineChoice, useAiChoice } from '@/components/AiEngineChoice'

interface ClientMatch {
  id: string
  client_code: string
  full_name: string
  is_active: boolean
  subscription_end: string
}

interface Result {
  statement: string
  previousRoleDuties: string[]
  currentRoleDuties: string[]
  analysis: StatementAnalysis | null
  coverageReport: CoverageReport | null
  jobTitle: string
  organisation: string
  promptRegion: string
}

function wordCount(text: string) {
  return text.trim().split(/\s+/).filter((w) => w.length > 0).length
}

function renderBold(text: string): string {
  return text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
}

function cleanStatementForDisplay(text: string): string {
  return text
    .replace(/^[ \t]*[-_*=]{2,}[ \t]*$/gm, '')
    .replace(/ — /g, ', ').replace(/—/g, ', ')
    .replace(/ – /g, ', ').replace(/–/g, ', ')
    .replace(/ -- /g, ', ').replace(/--/g, ', ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function StatementDisplay({ text }: { text: string }) {
  const cleaned = cleanStatementForDisplay(text)
  const paragraphs = cleaned.split(/\n\n+/).filter(p => p.trim())
  return (
    <div className="space-y-3 text-gray-800 leading-relaxed text-sm">
      {paragraphs.map((para, i) => {
        const lines = para.split('\n')
        return (
          <p key={i}>
            {lines.map((line, j) => (
              <span key={j}>
                {j > 0 && <br />}
                <span dangerouslySetInnerHTML={{ __html: renderBold(line) }} />
              </span>
            ))}
          </p>
        )
      })}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="font-semibold text-gray-500 mb-2 uppercase tracking-wide text-xs">{title}</h4>
      {children}
    </div>
  )
}

function BulletList({ items, icon, colour }: { items: string[]; icon: string; colour: string }) {
  return (
    <ul className="space-y-1">
      {items.map((item, i) => (
        <li key={i} className="flex gap-2 text-gray-700 text-sm">
          <span className={`flex-shrink-0 mt-0.5 ${colour}`} dangerouslySetInnerHTML={{ __html: icon }} />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  )
}

function AnalysisPanel({ analysis, region }: { analysis: StatementAnalysis | null; region: string }) {
  const essential = analysis?.essentialCriteria ?? []
  const desirable = analysis?.desirableCriteria ?? []

  if (essential.length === 0 && desirable.length === 0) return (
    <p className="text-gray-400 text-sm">Person specification not extracted. Statement was written from job advert text.</p>
  )

  return (
    <div className="space-y-5 text-sm">
      {analysis?.jobSummary && region !== 'scotland' && (
        <Section title="Role Overview">
          <p className="text-gray-600 leading-relaxed text-sm">{analysis.jobSummary}</p>
        </Section>
      )}
      {essential.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Essential Criteria</p>
          <ol className="space-y-2 list-none">
            {essential.map((c: string, i: number) => (
              <li key={i} className="flex gap-2 text-xs text-gray-700">
                <span style={{ color: '#0B4F6C' }} className="flex-shrink-0 font-bold">{i + 1}.</span>
                <span>{c}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {desirable.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Desirable Criteria</p>
          <ol className="space-y-2 list-none">
            {desirable.map((c: string, i: number) => (
              <li key={i} className="flex gap-2 text-xs text-gray-500">
                <span className="flex-shrink-0 font-bold">{i + 1}.</span>
                <span>{c}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  )
}

function downloadAsDoc(result: Result, clientName: string) {
  const stmtHtml = result.statement
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .split(/\n\n+/)
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('\n')

  const prevDuties = result.previousRoleDuties.length > 0
    ? `<h2>Key Duties - Previous Role</h2><ol>${result.previousRoleDuties.map((d) => `<li>${d}</li>`).join('')}</ol>`
    : ''

  const currDuties = result.currentRoleDuties.length > 0
    ? `<h2>Key Duties - This Role</h2><ol>${result.currentRoleDuties.map((d) => `<li>${d}</li>`).join('')}</ol>`
    : ''

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${result.jobTitle} - ${clientName}</title>
<style>
body { font-family: Arial, sans-serif; font-size: 12pt; line-height: 1.6; margin: 2.5cm; color: #111; }
h1 { font-size: 16pt; color: #003087; margin-bottom: 4pt; }
h2 { font-size: 12pt; color: #005eb8; margin-top: 20pt; border-bottom: 1px solid #ccc; padding-bottom: 3pt; }
p { margin: 0 0 10pt 0; }
li { margin-bottom: 4pt; }
</style>
</head>
<body>
<h1>${result.jobTitle}</h1>
<p><em>${result.organisation}</em> &nbsp;|&nbsp; <strong>${clientName}</strong></p>
<h2>Supporting Statement</h2>
${stmtHtml}
${prevDuties}
${currDuties}
</body>
</html>`

  const blob = new Blob(['﻿', html], { type: 'application/msword' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${clientName.replace(/\s+/g, '-').toLowerCase()}-${result.jobTitle.replace(/[^a-z0-9]/gi, '-').toLowerCase()}.doc`
  a.click()
  URL.revokeObjectURL(url)
}

function AdminGenerateInner() {
  const { token } = useAdminToken()
  const searchParams = useSearchParams()
  const prefillCode = searchParams.get('code')

  // Step 1: client search
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<ClientMatch[] | null>(null)
  const [searchError, setSearchError] = useState('')
  const [selectedClient, setSelectedClient] = useState<ClientMatch | null>(null)

  // Step 2: generate form
  const [vacancyUrl, setVacancyUrl] = useState('')
  const [jobDescText, setJobDescText] = useState('')
  const [regionOverride, setRegionOverride] = useState<'' | 'england-wales' | 'scotland'>('')
  const [pastedPersonSpec, setPastedPersonSpec] = useState('')
  const [style, setStyle] = useState<'1' | '2'>('1')
  const [bodyPattern, setBodyPattern] = useState<'' | '1' | '2' | '3'>('')
  const [openingTemplate, setOpeningTemplate] = useState<'' | '1' | '2' | '3' | '4' | '5'>('')
  const [applicationMode, setApplicationMode] = useState<'full' | 'questions-only' | 'statement-questions'>('full')
  const [specificQuestions, setSpecificQuestions] = useState<string[]>([''])

  const questionsText = () =>
    specificQuestions.filter(q => q.trim()).map((q, i) => `${i + 1}. ${q.trim()}`).join('\n')
  const addQuestion = () => setSpecificQuestions(prev => [...prev, ''])
  const updateQuestion = (i: number, val: string) =>
    setSpecificQuestions(prev => prev.map((q, idx) => idx === i ? val : q))
  const removeQuestion = (i: number) =>
    setSpecificQuestions(prev => prev.filter((_, idx) => idx !== i))
  const [writerNotes, setWriterNotes] = useState('')
  const [previousJobTitle, setPreviousJobTitle] = useState('')
  const [previousSpeciality, setPreviousSpeciality] = useState('')
  const ai = useAiChoice()
  const [stage, setStage] = useState<'form' | 'checklist'>('form')
  const [criteriaData, setCriteriaData] = useState<CriteriaChecklistData | null>(null)
  const [confirmed, setConfirmed] = useState<ConfirmedCriteria | null>(null)
  const [checklistDraft, setChecklistDraft] = useState<ChecklistDraft | null>(null)
  const [criteriaKey, setCriteriaKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingStep, setLoadingStep] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [cachedJobData, setCachedJobData] = useState<Record<string, unknown> | null>(null)
  const [copied, setCopied] = useState(false)
  const [copiedDuties, setCopiedDuties] = useState(false)
  const [downloaded, setDownloaded] = useState(false)


  const [showRewrite, setShowRewrite] = useState(false)
  const [rewriteInstruction, setRewriteInstruction] = useState('')
  const [rewriting, setRewriting] = useState(false)
  const [rewriteError, setRewriteError] = useState('')

  const statementHeadRef = useRef<HTMLDivElement>(null)
  const dutiesRef = useRef<HTMLDivElement>(null)
  const abortControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!prefillCode || !token) return
    ;(async () => {
      try {
        const res = await fetch(`/api/admin/client-lookup?q=${encodeURIComponent(prefillCode)}`, {
          headers: { 'x-admin-token': token },
        })
        const data = await res.json()
        if (res.ok && data.clients?.length > 0) {
          const exact = data.clients.find((c: ClientMatch) => c.client_code === prefillCode.toUpperCase()) ?? data.clients[0]
          setSelectedClient(exact)
        }
      } catch { /* ignore */ }
    })()
  }, [prefillCode, token])

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!query.trim()) return
    setSearching(true)
    setSearchError('')
    setSearchResults(null)
    try {
      const res = await fetch(`/api/admin/client-lookup?q=${encodeURIComponent(query.trim())}`, {
        headers: { 'x-admin-token': token },
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Search failed')
      setSearchResults(data.clients)
      if (data.clients.length === 0) setSearchError('No clients found. Try a different name or code.')
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search failed')
    } finally {
      setSearching(false)
    }
  }

  const handleSelectClient = (client: ClientMatch) => {
    setSelectedClient(client)
    setSearchResults(null)
    setQuery('')
    setError('')
    setResult(null)
  }

  const handleCancel = () => {
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    setLoading(false)
    setLoadingStep('')
  }

  // Reads the job advert (scrape).
  const fetchJob = async (body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    setLoadingStep('Reading the job advert...')
    const scrapeRes = await fetch('/api/scrape', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_code: body.client_code, url: body.vacancy_url }),
      signal,
    })
    const scraped = await scrapeRes.json().catch(() => ({ error: 'Server error on scrape.' }))
    if (!scrapeRes.ok) {
      if (body.pastedPersonSpec) {
        return { rawText: '', jobTitle: '', organisation: '', jobDescription: '', personSpec: '', source: 'manual' }
      }
      throw new Error(scraped.error || 'Could not read the job advert.')
    }
    return scraped
  }

  // The person specification as a checklist; null if it could not be read.
  const fetchCriteria = async (clientCode: string, jobData: Record<string, unknown>, signal?: AbortSignal): Promise<CriteriaChecklistData | null> => {
    try {
      const res = await fetch('/api/criteria', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
        body: JSON.stringify({ client_code: clientCode, jobData, pastedPersonSpec: pastedPersonSpec.trim() || undefined, aiProvider: ai.provider }),
        signal,
      })
      if (!res.ok) return null
      const d = await res.json()
      return (d.essential?.length ?? 0) + (d.desirable?.length ?? 0) > 0 ? (d as CriteriaChecklistData) : null
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err
      return null
    }
  }

  const runGenerate = async (
    body: Record<string, unknown>,
    preloadedJobData?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ result: Result; jobData: Record<string, unknown> } | null> => {
    const scrapeData = preloadedJobData ?? await fetchJob(body, signal)
    setLoadingStep('Writing supporting statement...')
    const genRes = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': token },
      body: JSON.stringify({ ...body, jobData: scrapeData }),
      signal,
    })
    const genData = await genRes.json().catch(() => ({ error: 'The writer took too long and the connection was cut off. Please try again, or choose the other writer option.' }))
    if (!genRes.ok) {
      if (genRes.status === 422) {
        setLoading(false)
        setLoadingStep('')
        return null
      }
      const genErr = typeof genData.error === 'string' ? genData.error : (genData.error?.message || genData.message || '')
      throw new Error(genErr || 'Failed to generate statement.')
    }
    return { result: genData as Result, jobData: scrapeData }
  }

  const hasAdvertText = () => jobDescText.trim().split(/\s+/).filter(Boolean).length >= 40
  const currentUrl = () => (hasAdvertText() ? (vacancyUrl.trim() || 'text-paste') : vacancyUrl.trim())
  const buildBody = (confirmedPayload?: ConfirmedCriteria) => ({
    client_code: selectedClient?.client_code ?? '',
    vacancy_url: currentUrl(),
    style,
    applicationMode,
    specificQuestions: questionsText() || undefined,
    bodyPattern: bodyPattern || undefined,
    openingTemplate: openingTemplate || undefined,
    pastedPersonSpec: pastedPersonSpec.trim() || undefined,
    instructions: writerNotes.trim() || undefined,
    regionOverride: regionOverride || undefined,
    previousJobTitle: previousJobTitle.trim(),
    previousSpeciality: previousSpeciality.trim(),
    confirmedCriteria: confirmedPayload,
    aiProvider: ai.provider,
  })

  const writeStatement = async (confirmedPayload: ConfirmedCriteria | undefined, job: Record<string, unknown>, signal: AbortSignal) => {
    const generated = await runGenerate(buildBody(confirmedPayload), job, signal)
    if (generated) {
      setResult(generated.result)
      setCachedJobData(generated.jobData)
      setShowRewrite(false)
      setRewriteInstruction('')
    }
  }

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedClient) return
    if (!previousJobTitle.trim()) { setError('Please enter the previous job title before generating.'); return }
    const hasText = hasAdvertText()
    const hasUrl = !!vacancyUrl.trim()
    if (!hasText && !hasUrl) { setError('Paste the job advert text, or provide a link to the job advert.'); return }

    // Coming back from the checklist with the advert unchanged: keep the ticks and examples.
    const key = `${selectedClient.client_code}|${jobDescText}|${vacancyUrl}|${pastedPersonSpec}`
    if (criteriaData && cachedJobData && criteriaKey === key) {
      setError('')
      setStage('checklist')
      window.scrollTo({ top: 0 })
      return
    }

    setChecklistDraft(null)
    setLoading(true)
    setError('')
    setResult(null)
    setCachedJobData(null)
    setCriteriaData(null)
    setConfirmed(null)

    const controller = new AbortController()
    abortControllerRef.current = controller

    const preloaded = hasText
      ? { jobTitle: '', organisation: '', jobDescription: jobDescText.trim(), personSpec: '', rawText: jobDescText.trim(), source: 'manual' }
      : undefined

    try {
      // Step 2: read the advert and list the person specification.
      const job = preloaded ?? await fetchJob(buildBody(), controller.signal)
      setCachedJobData(job)
      setLoadingStep('Reading the person specification...')
      const checklist = await fetchCriteria(selectedClient.client_code, job, controller.signal)
      if (checklist) {
        setCriteriaData(checklist)
        setCriteriaKey(`${selectedClient.client_code}|${jobDescText}|${vacancyUrl}|${pastedPersonSpec}`)
        setStage('checklist')
        window.scrollTo({ top: 0 })
        return
      }
      await writeStatement(undefined, job, controller.signal)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setError(err instanceof Error ? err.message : 'Network error. Please try again.')
    } finally {
      abortControllerRef.current = null
      setLoading(false)
      setLoadingStep('')
    }
  }

  // Step 3: write the statement from what has been ticked.
  const handleChecklistSubmit = async (payload: ConfirmedCriteria) => {
    if (!cachedJobData) { setStage('form'); return }
    setConfirmed(payload)
    setStage('form')
    setLoading(true)
    setError('')
    const controller = new AbortController()
    abortControllerRef.current = controller
    try {
      await writeStatement(payload, cachedJobData, controller.signal)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setError(err instanceof Error ? err.message : 'Network error. Please try again.')
    } finally {
      abortControllerRef.current = null
      setLoading(false)
      setLoadingStep('')
    }
  }

  const handleRewrite = async () => {
    if (!result || !rewriteInstruction.trim() || !selectedClient) return
    setRewriting(true)
    setRewriteError('')
    try {
      const usedUrl = vacancyUrl.trim() || 'text-paste'
      const rewriteGenerated = await runGenerate(
        {
          client_code: selectedClient.client_code,
          vacancy_url: usedUrl,
          style,
          applicationMode,
          specificQuestions: questionsText() || undefined,
          rewriteInstruction: rewriteInstruction.trim(),
          previousStatement: result.statement,
          bodyPattern: bodyPattern || undefined,
          openingTemplate: openingTemplate || undefined,
          previousJobTitle: previousJobTitle.trim(),
          previousSpeciality: previousSpeciality.trim(),
          confirmedCriteria: confirmed ?? undefined,
          aiProvider: ai.provider,
        },
        cachedJobData ?? undefined
      )
      if (rewriteGenerated) setResult(rewriteGenerated.result)
      setShowRewrite(false)
      setRewriteInstruction('')
    } catch (err) {
      setRewriteError(err instanceof Error ? err.message : 'Rewrite failed. Please try again.')
    } finally {
      setRewriting(false)
    }
  }

  const wc = result ? wordCount(result.statement) : 0
  const wcLimit = result?.promptRegion === 'scotland' ? 1100 : 1400
  const wcColour = wc > wcLimit ? 'text-red-600 font-bold' : wc > wcLimit * 0.93 ? 'text-amber-600' : 'text-green-700'

  return (
    <div className="flex flex-col min-h-0">
      {/* ─── CLIENT SEARCH ─── */}
      {!selectedClient && (
        <div className="max-w-3xl mx-auto w-full px-6 py-8">
          <div className="mb-6">
            <h1 className="text-xl font-bold text-gray-900">Generate by Applicant</h1>
            <p className="text-sm text-gray-500 mt-1">Search by name or client code, then generate their statement.</p>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <form onSubmit={handleSearch} className="flex gap-3">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name or enter client code..."
                className="flex-1 px-4 py-2.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                disabled={searching || !query.trim()}
                className="px-5 py-2.5 text-sm font-semibold text-white rounded-md disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: '#0B4F6C' }}
              >
                {searching ? 'Searching...' : 'Find'}
              </button>
            </form>
            {searchError && <p className="text-sm text-red-600 mt-3">{searchError}</p>}
            {searchResults && searchResults.length > 0 && (
              <div className="mt-4 space-y-2">
                {searchResults.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => handleSelectClient(c)}
                    className="w-full text-left p-3 rounded-lg border border-gray-200 hover:border-blue-400 hover:bg-blue-50 transition-colors cursor-pointer"
                  >
                    <span className="font-semibold text-gray-900 text-sm">{c.full_name}</span>
                    <span className="ml-3 text-xs font-mono text-gray-500">{c.client_code}</span>
                    {!c.is_active && <span className="ml-2 text-xs text-red-500">inactive</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── TICK WHAT APPLIES ─── */}
      {selectedClient && !result && stage === 'checklist' && criteriaData && (
        <CriteriaChecklist admin name={selectedClient.full_name} data={criteriaData} draft={checklistDraft} disabled={loading} onBack={(d) => { setChecklistDraft(d); setStage('form') }} onSubmit={handleChecklistSubmit} />
      )}

      {/* ─── GENERATE FORM ─── */}
      {selectedClient && !result && stage === 'form' && (
        <div className="max-w-3xl mx-auto w-full px-6 py-8">
          {/* Client badge */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 mb-5 flex items-center justify-between">
            <div>
              <p className="text-sm font-bold text-blue-900">{selectedClient.full_name}</p>
              <p className="text-xs font-mono text-blue-600">{selectedClient.client_code}</p>
            </div>
            <button
              onClick={() => { setSelectedClient(null); setResult(null); setError(''); setStage('form'); setCriteriaData(null); setConfirmed(null); setChecklistDraft(null); setCriteriaKey('') }}
              className="text-xs text-blue-500 hover:text-blue-700 cursor-pointer"
            >
              Change
            </button>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <form onSubmit={handleGenerate} className="space-y-5">
              {/* Job advert */}
              <div className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Job advert text</label>
                  <p className="text-xs text-gray-500 mb-2">Select all text on the job page (Ctrl+A → Ctrl+C) and paste here. Or drop a PDF/Word file.</p>
                  <FileDropZone onText={(t) => { setJobDescText(t); setError('') }} disabled={loading} />
                  <textarea value={jobDescText} onChange={(e) => { setJobDescText(e.target.value); setError('') }}
                    placeholder="Paste the full job description and person specification here…"
                    rows={10} disabled={loading}
                    className="w-full mt-2 px-4 py-2.5 border border-gray-300 rounded-md text-sm focus:outline-none resize-none" />
                  <p className="text-xs text-gray-400 mt-1">{jobDescText.trim().split(/\s+/).filter(Boolean).length} words</p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Job link <span className="font-normal text-gray-400">(optional — helps download attachments)</span></label>
                  <input type="url" value={vacancyUrl} onChange={(e) => { setVacancyUrl(e.target.value); setError('') }}
                    placeholder="https://www.jobs.nhs.uk/..."
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                    disabled={loading} />
                </div>

                <details className="group">
                  <summary className="text-sm font-medium cursor-pointer list-none flex items-center gap-1 py-1 select-none" style={{ color: '#0B4F6C' }}>
                    <span className="group-open:hidden">+ Add person specification separately (optional)</span>
                    <span className="hidden group-open:inline">− Hide person specification</span>
                  </summary>
                  <div className="mt-2 space-y-2">
                    <FileDropZone onText={setPastedPersonSpec} disabled={loading} />
                    <textarea value={pastedPersonSpec} onChange={(e) => setPastedPersonSpec(e.target.value)}
                      placeholder="Or paste person specification criteria here…" rows={4} disabled={loading}
                      className="w-full px-4 py-2.5 border border-gray-300 rounded-md text-sm focus:outline-none resize-y" />
                  </div>
                </details>

                {/* Region picker */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">NHS region</label>
                  <div className="flex gap-2 flex-wrap">
                    {([
                      { val: '' as const, label: 'Auto-detect' },
                      { val: 'england-wales' as const, label: 'NHS England & Wales' },
                      { val: 'scotland' as const, label: 'NHS Scotland' },
                    ]).map(({ val, label }) => (
                      <button key={val} type="button" onClick={() => setRegionOverride(val)}
                        className="px-3 py-1.5 rounded-full border text-sm transition-colors"
                        style={regionOverride === val
                          ? { borderColor: '#0B4F6C', backgroundColor: '#0B4F6C', color: '#fff' }
                          : { borderColor: '#d1d5db', color: '#374151' }}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Opening style */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs text-gray-500 mr-0.5">Opening style:</span>
                {([
                  { val: '' as const, label: 'Auto', title: 'AI picks the opening automatically' },
                  { val: '1' as const, label: '1', title: '"After carefully going through the job advert and person specification list, I am writing to apply for the [vacancy title]..."' },
                  { val: '2' as const, label: '2', title: '"Having worked as a [role] for [X] years, I believe taking up the role of [vacancy title] within [Trust] is the natural next step..."' },
                  { val: '3' as const, label: '3', title: '"I am writing to apply for the position of [vacancy title]..."' },
                  { val: '4' as const, label: '4', title: '"Having cared for people with [condition] for over [X] years, I believe I have the necessary skills to take up the role of [vacancy title]..."' },
                  { val: '5' as const, label: '5', title: '"My background and experience match the requirements of the role of [vacancy title]..."' },
                ]).map(({ val, label, title }) => (
                  <button key={val || 'auto'} type="button" title={title} onClick={() => setOpeningTemplate(val)}
                    className="text-xs px-2.5 py-1 rounded-full border transition-colors cursor-pointer"
                    style={openingTemplate === val
                      ? { borderColor: '#0B4F6C', backgroundColor: '#0B4F6C', color: 'white' }
                      : { borderColor: '#d1d5db', backgroundColor: 'white', color: '#374151' }}>
                    {label}
                  </button>
                ))}
              </div>

              {/* Application type */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Application Type</label>
                <div className="space-y-2">
                  {([
                    { val: 'full' as const, label: 'Full Statement', desc: 'Complete prose statement covering all person spec criteria.' },
                    { val: 'questions-only' as const, label: 'Specific Questions Only', desc: 'Paste questions below, each answered with STAR evidence.' },
                    { val: 'statement-questions' as const, label: 'Full Statement + Extra Questions', desc: 'Full statement then separate question answers.' },
                  ] as const).map(({ val, label, desc }) => (
                    <button key={val} type="button" onClick={() => setApplicationMode(val)}
                      className="w-full text-left p-3 rounded-md border-2 transition-colors"
                      style={applicationMode === val ? { borderColor: '#0B4F6C', backgroundColor: '#f0f7ff' } : { borderColor: '#e5e7eb' }}>
                      <p className="font-medium text-sm text-gray-800">{label}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* Style */}
              {applicationMode !== 'questions-only' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Statement Style</label>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { val: '1' as const, label: 'Style 1 - Headed Sections', desc: 'Bold headings group related criteria, easy to scan.' },
                      { val: '2' as const, label: 'Style 2 - Flowing Prose', desc: 'Continuous paragraphs, no headings, reads more naturally.' },
                    ].map(({ val, label, desc }) => (
                      <button key={val} type="button" onClick={() => setStyle(val)}
                        className="p-3 rounded-md border-2 text-sm text-left transition-colors"
                        style={style === val ? { borderColor: '#0B4F6C', backgroundColor: '#f0f7ff' } : { borderColor: '#e5e7eb' }}>
                        <p className="font-medium text-gray-800">{label}</p>
                        <p className="text-xs text-gray-500 mt-0.5">{desc}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Questions */}
              {applicationMode !== 'full' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Application Questions <span className="text-red-500">*</span>
                  </label>
                  <p className="text-xs text-gray-500 -mt-0.5 mb-2">One question per box. If a question has multiple parts, paste them all in one box.</p>
                  <div className="space-y-3">
                    {specificQuestions.map((q, i) => (
                      <div key={i} className="flex items-start gap-2">
                        <span className="flex-shrink-0 w-7 pt-3 text-sm font-bold text-gray-400 text-center">
                          {i + 1}.
                        </span>
                        <textarea value={q} onChange={(e) => updateQuestion(i, e.target.value)}
                          placeholder={`Type or paste question ${i + 1} here — including any sub-points…`}
                          rows={3} disabled={loading}
                          className="flex-1 px-3 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none resize-y" />
                        {specificQuestions.length > 1 && (
                          <button type="button" onClick={() => removeQuestion(i)}
                            className="flex-shrink-0 w-8 pt-2.5 flex items-start justify-center text-gray-300 hover:text-red-400 cursor-pointer text-xl leading-none">
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <button type="button" onClick={addQuestion}
                    className="flex items-center gap-1.5 text-sm font-semibold cursor-pointer pt-3"
                    style={{ color: '#0B4F6C' }}>
                    <span className="text-lg leading-none">+</span> Add question
                  </button>
                </div>
              )}

              {/* Previous job: compulsory */}
              <div>
                <p className="block text-sm font-medium text-gray-700 mb-1">
                  Previous job <span className="text-red-500">*</span>
                </p>
                <p className="text-xs text-gray-500 mb-2">The job title your previous workplace will show in this statement is required. The speciality is optional: leave it blank to use the speciality of the job you are applying for.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="previous-job-title" className="block text-xs font-medium text-gray-600 mb-1">Previous job title</label>
                    <input id="previous-job-title" type="text" required maxLength={120}
                      value={previousJobTitle} onChange={(e) => { setPreviousJobTitle(e.target.value); setError('') }}
                      placeholder="e.g. Theatre Senior Healthcare Assistant" disabled={loading}
                      className="w-full px-3 py-2.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" />
                  </div>
                  <div>
                    <label htmlFor="previous-speciality" className="block text-xs font-medium text-gray-600 mb-1">Speciality or unit <span className="text-gray-400 font-normal">(optional)</span></label>
                    <input id="previous-speciality" type="text" maxLength={120}
                      value={previousSpeciality} onChange={(e) => { setPreviousSpeciality(e.target.value); setError('') }}
                      placeholder="e.g. Operating theatres" disabled={loading}
                      className="w-full px-3 py-2.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Writer Notes <span className="text-gray-400 font-normal">(optional)</span>
                </label>
                <p className="text-xs text-gray-500 mb-1.5">Extra context for the AI, e.g. agency NHS experience, specific achievements to highlight, anything not in the profile.</p>
                <textarea value={writerNotes} onChange={(e) => setWriterNotes(e.target.value)}
                  placeholder="e.g. Candidate worked as an NHS HCA through an agency at Royal Infirmary for 8 months. Include this when addressing experience criteria."
                  rows={3} className="w-full px-4 py-2.5 border border-orange-300 rounded-md text-sm focus:outline-none resize-none bg-orange-50"
                  disabled={loading} />
              </div>


              {error && <div className="bg-red-50 border border-red-200 rounded-md p-3 text-red-700 text-sm">{error}</div>}

              <AiEngineChoice ai={ai} disabled={loading} />

              <button type="submit" disabled={loading}
                className="w-full py-3 text-white font-semibold rounded-md disabled:opacity-60 cursor-pointer transition-colors"
                style={{ backgroundColor: loading ? '#999' : '#0B4F6C' }}>
                {loading ? (loadingStep || 'Generating...') : 'Generate Statement'}
              </button>

              {loading && (
                <button type="button" onClick={handleCancel}
                  className="w-full py-2.5 text-sm font-medium rounded-md border border-red-300 text-red-600 bg-white hover:bg-red-50 cursor-pointer">
                  Cancel
                </button>
              )}
            </form>

            {loading && (
              <div className="mt-6 rounded-xl border border-blue-100 bg-blue-50 p-5">
                <div className="flex items-center gap-5">
                  <div className="relative shrink-0 w-14 h-[70px]">
                    <div className="absolute inset-0 rounded border-2 border-blue-300 bg-white" />
                    <div className="absolute top-2 left-2 right-3 space-y-1.5">
                      {[80, 100, 65, 90].map((w, i) => (
                        <div key={i} className="h-1 rounded" style={{ width: `${w}%`, backgroundColor: '#d0e4f8' }} />
                      ))}
                    </div>
                    <div className="absolute left-0 right-0 h-0.5 animate-scan-line"
                      style={{ backgroundColor: '#0B4F6C', boxShadow: '0 0 6px 2px rgba(0,94,184,0.35)' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-blue-900 mb-1">{loadingStep || 'Starting...'}</p>
                    <p className="text-xs text-blue-600">This takes 30-60 seconds. Please keep this tab open.</p>
                    <div className="flex items-center gap-1.5 mt-2.5">
                      {['Reading advert', 'Writing statement', 'Checking criteria'].map((step, i) => {
                        const isReading = loadingStep.includes('Reading')
                        const isWriting = loadingStep.includes('Writing')
                        const active = i === 0 ? isReading || (!isReading && !isWriting) : i === 1 ? isWriting : false
                        return (
                          <div key={step} className="flex items-center gap-1.5">
                            <div className="w-2 h-2 rounded-full transition-all duration-300"
                              style={{ backgroundColor: active ? '#0B4F6C' : '#c0d8f0' }} />
                            {i < 2 && <div className="w-6 h-px" style={{ backgroundColor: '#c0d8f0' }} />}
                          </div>
                        )
                      })}
                      <span className="text-xs text-blue-500 ml-1">
                        {loadingStep.includes('Reading') ? 'Step 1 of 2' : 'Step 2 of 2'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* RESULTS */}
      {result && selectedClient && (
        <div className="flex flex-col flex-1 overflow-hidden">
          {/* Top bar */}
          <div style={{ backgroundColor: '#072f42' }} className="px-4 py-3 flex-shrink-0">
            <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="min-w-0">
                <p className="text-blue-200 text-xs">{selectedClient.full_name} · {selectedClient.client_code}</p>
                <h2 className="text-white font-bold text-base sm:text-lg leading-tight truncate">{result.jobTitle}</h2>
                {result.organisation && <p className="text-blue-200 text-sm truncate">{result.organisation}</p>}
              </div>
              <div className="flex items-center gap-2 flex-wrap flex-shrink-0">
                {result.promptRegion && (
                  <span className="text-xs px-2 py-1 rounded bg-blue-700 text-blue-100 font-medium">
                    {result.promptRegion === 'scotland' ? 'NHS Scotland' : result.promptRegion === 'england-wales' ? 'NHS England/Wales' : 'Generic'}
                  </span>
                )}
                <button
                  onClick={() => { navigator.clipboard.writeText(result.statement); setCopied(true); setTimeout(() => setCopied(false), 3000) }}
                  className="text-sm px-3 py-1.5 bg-white text-gray-800 rounded font-medium hover:bg-gray-100 cursor-pointer">
                  {copied ? 'Copied!' : 'Copy Statement'}
                </button>
                <button
                  onClick={() => { downloadAsDoc(result, selectedClient.full_name); setDownloaded(true); setTimeout(() => setDownloaded(false), 3000) }}
                  className="text-sm px-3 py-1.5 text-white rounded font-medium cursor-pointer transition-colors"
                  style={{ backgroundColor: downloaded ? '#009639' : '#0B4F6C' }}>
                  {downloaded ? 'Downloaded!' : 'Download .doc'}
                </button>
                <button
                  onClick={() => { setResult(null); setShowRewrite(false); setRewriteInstruction(''); setVacancyUrl(''); setJobDescText(''); setPastedPersonSpec(''); setPreviousJobTitle(''); setPreviousSpeciality(''); setStage('form'); setCriteriaData(null); setConfirmed(null) }}
                  className="text-sm px-3 py-1.5 border border-blue-400 text-blue-100 rounded font-medium hover:bg-blue-800 cursor-pointer">
                  New Statement
                </button>
              </div>
            </div>
          </div>

          {/* Two-column layout */}
          <div className="flex flex-1 flex-col md:flex-row overflow-hidden">
            {/* LEFT: Analysis sidebar */}
            <div className="md:w-80 md:flex-shrink-0 border-b md:border-b-0 md:border-r border-gray-200 bg-white overflow-y-auto">
              <div className="p-5">
                <h3 className="font-bold text-gray-800 mb-4 text-sm uppercase tracking-wide pb-2 border-b border-gray-100">
                  Person Specification
                </h3>
                <AnalysisPanel analysis={result.analysis} region={result.promptRegion} />

              </div>
            </div>

            {/* RIGHT: Statement + duties + rewrite */}
            <div className="flex-1 overflow-y-auto bg-white">
              <div className="p-6 max-w-3xl">
                <div ref={statementHeadRef} className="flex items-center justify-between mb-4">
                  <h3 className="font-bold text-gray-800 text-base">Supporting Statement</h3>
                  <div className="flex items-center gap-3">
                    <span className={`text-sm tabular-nums ${wcColour}`}>
                      {wc.toLocaleString()} words / {wcLimit.toLocaleString()} max
                    </span>
                    {(result.previousRoleDuties?.length > 0 || result.currentRoleDuties?.length > 0) && (
                      <button
                        onClick={() => dutiesRef.current?.scrollIntoView({ behavior: 'smooth' })}
                        className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 cursor-pointer px-2 py-1 rounded hover:bg-blue-50 border border-blue-200">
                        Duties
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                      </button>
                    )}
                  </div>
                </div>

                <StatementDisplay text={result.statement} />

                {/* Previous Role Duties */}
                {result.previousRoleDuties?.length > 0 && (
                  <div ref={dutiesRef} className="mt-8 border-t border-gray-100 pt-6">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="font-bold text-gray-800 text-sm">Key Duties - Previous Role <span className="text-gray-400 font-normal">(past tense)</span></h3>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            const prev = result.previousRoleDuties.map((d, i) => `${i + 1}. ${d}`).join('\n')
                            const curr = result.currentRoleDuties?.length > 0
                              ? result.currentRoleDuties.map((d, i) => `${i + 1}. ${d}`).join('\n')
                              : ''
                            navigator.clipboard.writeText([prev, curr].filter(Boolean).join('\n\n'))
                            setCopiedDuties(true)
                            setTimeout(() => setCopiedDuties(false), 3000)
                          }}
                          className="text-xs px-2 py-1 bg-gray-800 text-white rounded font-medium hover:bg-gray-700 cursor-pointer">
                          {copiedDuties ? 'Copied!' : 'Copy Duties'}
                        </button>
                        <button
                          onClick={() => statementHeadRef.current?.scrollIntoView({ behavior: 'smooth' })}
                          className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 cursor-pointer px-2 py-1 rounded hover:bg-blue-50 border border-blue-200">
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15"/></svg>
                          Top
                        </button>
                      </div>
                    </div>
                    <ol className="space-y-1.5 list-none">
                      {result.previousRoleDuties.map((d, i) => (
                        <li key={i} className="flex gap-2.5 text-sm text-gray-700">
                          <span style={{ color: '#0B4F6C' }} className="flex-shrink-0 font-bold min-w-[1.2rem]">{i + 1}.</span>
                          <span>{d}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* Current Role Duties */}
                {result.currentRoleDuties?.length > 0 && (
                  <div ref={result.previousRoleDuties?.length > 0 ? undefined : dutiesRef} className="mt-6 border-t border-gray-100 pt-6">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="font-bold text-gray-800 text-sm">Key Duties - This Role <span className="text-gray-400 font-normal">(present tense)</span></h3>
                      {result.previousRoleDuties?.length === 0 && (
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => {
                              const curr = result.currentRoleDuties.map((d, i) => `${i + 1}. ${d}`).join('\n')
                              navigator.clipboard.writeText(curr)
                              setCopiedDuties(true)
                              setTimeout(() => setCopiedDuties(false), 3000)
                            }}
                            className="text-xs px-2 py-1 bg-gray-800 text-white rounded font-medium hover:bg-gray-700 cursor-pointer">
                            {copiedDuties ? 'Copied!' : 'Copy Duties'}
                          </button>
                          <button
                            onClick={() => statementHeadRef.current?.scrollIntoView({ behavior: 'smooth' })}
                            className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 cursor-pointer px-2 py-1 rounded hover:bg-blue-50 border border-blue-200">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15"/></svg>
                            Top
                          </button>
                        </div>
                      )}
                    </div>
                    <ol className="space-y-1.5 list-none">
                      {result.currentRoleDuties.map((d, i) => (
                        <li key={i} className="flex gap-2.5 text-sm text-gray-700">
                          <span style={{ color: '#0B4F6C' }} className="flex-shrink-0 font-bold min-w-[1.2rem]">{i + 1}.</span>
                          <span>{d}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* Rewrite */}
                <div className="border-t border-gray-100 pt-6 mt-6">
                  {!showRewrite ? (
                    <button
                      onClick={() => setShowRewrite(true)}
                      className="flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-gray-800 cursor-pointer">
                      <span style={{ color: '#0B4F6C' }}>&#8635;</span>
                      Rewrite with instructions
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <h4 className="font-semibold text-gray-700 text-sm">Rewrite Instructions</h4>
                      <textarea
                        value={rewriteInstruction}
                        onChange={(e) => setRewriteInstruction(e.target.value)}
                        placeholder="e.g. Make it more concise, strengthen the safeguarding section, change the opening paragraph..."
                        rows={3}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm resize-none focus:outline-none"
                      />
                      {rewriteError && <p className="text-red-600 text-xs">{rewriteError}</p>}
                      <div className="flex gap-2">
                        <button
                          onClick={handleRewrite}
                          disabled={rewriting || !rewriteInstruction.trim()}
                          className="px-4 py-2 text-white text-sm font-medium rounded cursor-pointer disabled:opacity-50"
                          style={{ backgroundColor: '#0B4F6C' }}>
                          {rewriting ? 'Rewriting...' : 'Rewrite Statement'}
                        </button>
                        <button
                          onClick={() => { setShowRewrite(false); setRewriteInstruction(''); setRewriteError('') }}
                          className="px-4 py-2 border border-gray-300 text-gray-600 text-sm rounded cursor-pointer hover:bg-gray-50">
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function AdminGeneratePage() {
  return (
    <Suspense>
      <AdminGenerateInner />
    </Suspense>
  )
}
