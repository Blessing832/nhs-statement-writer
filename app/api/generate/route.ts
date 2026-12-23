import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { supabaseAdmin } from '@/lib/supabase'
import { generateStatement, analyzeJobPosting, detectRegion } from '@/lib/claude'
import { ScrapeResult, CoverageReport } from '@/lib/types'
import { runScotlandPipeline } from '@/lib/statement-pipeline'
import { runNHSV2Pipeline } from '@/lib/nhs-v2-pipeline'
import { runNHSV3Pipeline } from '@/lib/nhs-v3-pipeline'
import { applyReplacements } from '@/lib/bannedWords'
import { stripLeadingCommentary, cleanPunctuation } from '@/lib/sanitize-statement'
import { publicAnalysis } from '@/lib/public-analysis'
import { parseProvider, mistralConfigured, selectProvider } from '@/lib/llm'
import { normaliseConfirmed } from '@/lib/extract-criteria'
import { loadEvidenceText } from '@/lib/candidate-evidence'
import { isEducationCriterion } from '@/lib/sanitize-statement'

// ── Banned-word replacement map — cached in-process for 5 minutes ─────────────
let bwCache: { map: Map<string, string>; expiresAt: number } | null = null

async function getReplacementMap(): Promise<Map<string, string>> {
  if (bwCache && bwCache.expiresAt > Date.now()) return bwCache.map
  const { data } = await supabaseAdmin
    .from('banned_words')
    .select('word, replacement')
    .eq('enabled', true)
  const map = new Map<string, string>()
  for (const row of data ?? []) map.set(row.word, row.replacement)
  bwCache = { map, expiresAt: Date.now() + 5 * 60 * 1000 }
  return map
}

export const maxDuration = 300

async function logGenerateError(opts: {
  clientId?: string
  clientCode?: string
  vacancyUrl?: string
  errorType: string
  errorMessage: string
  httpStatus: number
}) {
  try {
    await supabaseAdmin.from('generate_errors').insert({
      client_id: opts.clientId ?? null,
      client_code: opts.clientCode ?? null,
      vacancy_url: opts.vacancyUrl ?? null,
      error_type: opts.errorType,
      error_message: opts.errorMessage.slice(0, 500),
      http_status: opts.httpStatus,
    })
  } catch { /* fire-and-forget — never block the response */ }
}

export async function POST(req: NextRequest) {
  const routeStartedAt = Date.now()
  const {
    client_code,
    vacancy_url,
    jobData,
    instructions,
    style,
    specificQuestions,
    rewriteInstruction,
    previousStatement,
    applicationMode,
    bodyPattern,
    openingTemplate,
    pastedPersonSpec,
    regionOverride,
    provider,
    storyGateOverride,
    previousJobTitle,
    previousSpeciality,
    confirmedCriteria,
    aiProvider,
  } = await req.json()

  if (!client_code || !vacancy_url || !jobData) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }

  // The job title is compulsory; the speciality is optional. They set how the previous workplace is shown.
  const cleanField = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '')
  const prevTitle = cleanField(previousJobTitle)
  const prevSpeciality = cleanField(previousSpeciality)
  if (!prevTitle) {
    return NextResponse.json({ error: 'Please enter the previous job title before generating.' }, { status: 400 })
  }
  const confirmed = normaliseConfirmed(confirmedCriteria)

  // Which AI engine answers this request (Claude by default). Mistral needs a key on the server.
  const chosenProvider = parseProvider(aiProvider)
  if (chosenProvider === 'mistral' && !mistralConfigured()) {
    return NextResponse.json({ error: 'Misty is not set up yet. Please choose Opic under Writer option.' }, { status: 400 })
  }
  selectProvider(chosenProvider)
  const previousRoleLine = `PREVIOUS ROLE FOR THIS APPLICATION: describe the candidate's previous workplace (the "Previous" entry in Work history) with the job title "${prevTitle}"${prevSpeciality ? ` in the speciality "${prevSpeciality}"` : ''}. Set the examples there${prevSpeciality ? ' to evidence this speciality' : ' in the speciality of the advertised role'}. Keep the employer name and dates as given, and do not change the current role.`
  const instructionsWithRole = [typeof instructions === 'string' ? instructions.trim() : '', previousRoleLine].filter(Boolean).join('\n\n')

  // Merge any pasted person spec into the rawText so the AI prompt sees it
  const enrichedJobData = pastedPersonSpec?.trim()
    ? {
        ...(jobData as object),
        rawText: (jobData.rawText || '') + '\n\n=== PASTED PERSON SPECIFICATION ===\n' + pastedPersonSpec.trim(),
      }
    : jobData

  // 1. Look up client
  const { data: client, error: clientError } = await supabaseAdmin
    .from('clients')
    .select('*')
    .eq('client_code', client_code.toUpperCase())
    .eq('is_active', true)
    .single()

  if (clientError || !client) {
    return NextResponse.json({ error: 'Invalid or inactive client code' }, { status: 401 })
  }

  // Documents uploaded on the candidate's profile (band evidence, certificates). Names are removed.
  client.evidence_text = await loadEvidenceText(client.id, client.full_name)
  console.log(`EVIDENCE_LOADED client=${client.id} chars=${client.evidence_text.length}`)

  const now = new Date()
  const subEnd = new Date(client.subscription_end)
  if (now > subEnd) {
    return NextResponse.json(
      { error: 'Your subscription has expired. Please contact the administrator.' },
      { status: 403 }
    )
  }

  // 1b. Check statement limit
  if (client.statement_limit != null) {
    const { count } = await supabaseAdmin
      .from('statements')
      .select('*', { count: 'exact', head: true })
      .eq('client_id', client.id)
    if ((count ?? 0) >= client.statement_limit) {
      await supabaseAdmin.from('clients').update({ is_active: false }).eq('id', client.id)
      return NextResponse.json(
        { error: 'You have reached your statement limit. Please contact your administrator.' },
        { status: 403 }
      )
    }
  }

  // 1c. URL duplicate checks — only for real job URLs, not rewrites, not text-paste
  const isRealUrl = vacancy_url && vacancy_url.startsWith('http')
  if (isRealUrl && !rewriteInstruction) {
    // Rule 1: Same applicant cannot generate from the same URL more than once (per prompt version)
    const currentPromptVersion = (process.env.PROMPT_VERSION || 'v2').toLowerCase()
    const { count: priorCount } = await supabaseAdmin
      .from('statements')
      .select('*', { count: 'exact', head: true })
      .eq('client_id', client.id)
      .eq('vacancy_url', vacancy_url)
      .or(`prompt_version.eq.${currentPromptVersion},prompt_version.is.null`)

    if ((priorCount ?? 0) >= 1) {
      // Return the existing statement so the user gets their result without a new API call
      const { data: existing } = await supabaseAdmin
        .from('statements')
        .select('generated_statement, job_title, organisation')
        .eq('client_id', client.id)
        .eq('vacancy_url', vacancy_url)
        .or(`prompt_version.eq.${currentPromptVersion},prompt_version.is.null`)
        .order('created_at', { ascending: false })
        .limit(1)
        .single()
      if (existing) {
        // Run a quick analysis so the PS coverage panel and highlights still work
        const cachedAnalysis = await analyzeJobPosting(client, enrichedJobData as ScrapeResult, vacancy_url).catch(() => null)
        return NextResponse.json({
          statement: stripLeadingCommentary(existing.generated_statement).statement || existing.generated_statement,
          previousRoleDuties: [],
          currentRoleDuties: [],
          analysis: publicAnalysis(cachedAnalysis as Record<string, unknown> | null, !!req.headers.get('x-admin-token')),
          promptRegion: regionOverride || detectRegion(vacancy_url, (enrichedJobData as ScrapeResult).rawText),
          jobTitle: existing.job_title,
          organisation: existing.organisation,
          source: 'cached',
          cached: true,
        })
      }
      return NextResponse.json(
        { error: 'A statement for this job link has already been generated for your account. Each job link can only be used once per applicant. If you need changes, use the edit/rewrite option on your existing statement.' },
        { status: 429 }
      )
    }

    // Rule 2: A single URL can be used by at most 5 different applicants
    const { data: urlRows } = await supabaseAdmin
      .from('statements')
      .select('client_id')
      .eq('vacancy_url', vacancy_url)

    const distinctClients = new Set((urlRows ?? []).map((r: { client_id: string }) => r.client_id))
    if (distinctClients.size >= 5) {
      return NextResponse.json(
        { error: 'This job link has reached the maximum number of applicants (5). Please contact your administrator.' },
        { status: 429 }
      )
    }
  }

  // 2. Generate (job data already scraped by client in step 1)
  let generated: Awaited<ReturnType<typeof generateStatement>>
  try {
    generated = await generateStatement(client, enrichedJobData as ScrapeResult, {
      instructions: instructionsWithRole,
      previousJobTitle: prevTitle,
      previousSpeciality: prevSpeciality,
      confirmedCriteria: confirmed ?? undefined,
      startedAt: routeStartedAt,
      style: style || '1',
      specificQuestions,
      rewriteInstruction,
      previousStatement,
      vacancyUrl: vacancy_url,
      applicationMode: applicationMode || 'full',
      bodyPattern: bodyPattern || undefined,
      openingTemplate: openingTemplate || undefined,
      regionOverride: regionOverride || undefined,
      provider: provider === 'copilot' ? 'copilot' : 'claude',
      storyGateOverride: storyGateOverride === true,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'

    if (message.startsWith('STORY_GATE:')) {
      return NextResponse.json({ error: message, storyGate: true }, { status: 422 })
    }

    if (err instanceof Anthropic.APIError) {
      const body = err.error ? JSON.stringify(err.error).slice(0, 300) : 'no-body'
      console.error(`CLAUDE_ERR status=${err.status} type=${err.type} body=${body}`)
    } else {
      console.error(`CLAUDE_ERR_OTHER msg=${String(message).slice(0, 300)}`)
    }

    const logBase = { clientId: client.id, clientCode: client_code, vacancyUrl: vacancy_url }

    if (err instanceof Anthropic.APIError) {
      // Overloaded — transient, user should retry
      if (err.status === 529 || err.type === 'overloaded_error') {
        void logGenerateError({ ...logBase, errorType: 'overloaded', errorMessage: message, httpStatus: 503 })
        return NextResponse.json(
          { error: 'The AI service is busy right now. Please wait a moment and try again.' },
          { status: 503 }
        )
      }
      // Rate limited — too many requests
      if (err.status === 429 || err.type === 'rate_limit_error') {
        void logGenerateError({ ...logBase, errorType: 'rate_limit', errorMessage: message, httpStatus: 429 })
        return NextResponse.json(
          { error: 'Too many requests. Please wait 30 seconds and try again.' },
          { status: 429 }
        )
      }
      // Connection timeout or network error
      if (err.status === 408 || err.type === 'timeout_error' || message.toLowerCase().includes('timeout') || message.toLowerCase().includes('timed out')) {
        void logGenerateError({ ...logBase, errorType: 'timeout', errorMessage: message, httpStatus: 503 })
        return NextResponse.json(
          { error: 'The request timed out. Please try again.' },
          { status: 503 }
        )
      }
      // Invalid / missing API key
      if (err.status === 401 || err.type === 'authentication_error') {
        void logGenerateError({ ...logBase, errorType: 'auth', errorMessage: message, httpStatus: 503 })
        return NextResponse.json(
          { error: 'The statement writer is temporarily unavailable (authentication). Please contact your administrator.' },
          { status: 503 }
        )
      }
      // Billing / credits exhausted — Anthropic returns 400 with billing message OR 402
      if (
        err.status === 402 ||
        err.type === 'billing_error' ||
        message.toLowerCase().includes('credit balance') ||
        message.toLowerCase().includes('billing') ||
        message.toLowerCase().includes('quota')
      ) {
        void logGenerateError({ ...logBase, errorType: 'billing', errorMessage: message, httpStatus: 503 })
        return NextResponse.json(
          { error: 'The statement writer is temporarily unavailable. If you have just added credits, please wait 1-2 minutes and try again. Otherwise contact your administrator.' },
          { status: 503 }
        )
      }
      // Any other Anthropic API error (400 bad request, 404 model not found, 500 server error, etc.)
      void logGenerateError({ ...logBase, errorType: `api_${err.status ?? 'unknown'}`, errorMessage: message, httpStatus: 503 })
      const isAdminRequestApi = !!req.headers.get('x-admin-token')
      return NextResponse.json(
        { error: isAdminRequestApi ? `API error ${err.status}: ${message}` : 'The AI service returned an error. Please try again in a moment.' },
        { status: 503 }
      )
    } else if (
      message.toLowerCase().includes('credit balance') ||
      message.toLowerCase().includes('billing') ||
      message.toLowerCase().includes('quota') ||
      message.toLowerCase().includes('overloaded')
    ) {
      void logGenerateError({ ...logBase, errorType: 'overloaded', errorMessage: message, httpStatus: 503 })
      return NextResponse.json(
        { error: 'The statement writer is temporarily unavailable. Please wait a moment and try again.' },
        { status: 503 }
      )
    } else if (message.toLowerCase().includes('timeout') || message.toLowerCase().includes('timed out')) {
      void logGenerateError({ ...logBase, errorType: 'timeout', errorMessage: message, httpStatus: 503 })
      return NextResponse.json(
        { error: 'The request timed out. Please try again.' },
        { status: 503 }
      )
    }

    void logGenerateError({ ...logBase, errorType: 'unknown', errorMessage: message, httpStatus: 500 })
    // Surface the real error for admin requests so the admin can diagnose
    const isAdminRequest = !!req.headers.get('x-admin-token')
    const userFacingError = isAdminRequest
      ? message
      : 'Statement generation failed. Please try again or contact your administrator.'
    return NextResponse.json({ error: userFacingError }, { status: 500 })
  }

  let { statement, previousRoleDuties, analysis, promptRegion } = generated
  const sanitized = stripLeadingCommentary(statement)
  if (!sanitized.statement.trim()) {
    void logGenerateError({ clientId: client.id, clientCode: client_code, vacancyUrl: vacancy_url, errorType: 'commentary_only', errorMessage: sanitized.removed, httpStatus: 503 })
    return NextResponse.json({ error: 'The statement could not be written this time. Please try again.' }, { status: 503 })
  }
  statement = sanitized.statement
  const rawStatement = (generated as { rawStatement?: string }).rawStatement ?? null
  const promptVersion = (process.env.PROMPT_VERSION || 'v2').toLowerCase()

  // 2b. Verification pipeline — England/Wales and Scotland full statements only
  let coverageReport: CoverageReport | null = null
  const pipelineRegion = promptRegion === 'england-wales' ? 'england-wales'
    : promptRegion === 'scotland' ? 'scotland'
    : null
  const useV3Pipeline = promptVersion === 'v3' && pipelineRegion === 'england-wales'
  // Only the criteria the candidate ticked are checked and repaired; unticked ones are not claimed.
  const pipelineAnalysis = analysis && confirmed
    ? {
        ...analysis,
        essentialCriteria: confirmed.essential.filter(c => c.ticked).map(c => c.text),
        desirableCriteria: confirmed.desirable.filter(c => c.ticked).map(c => c.text),
      }
    : analysis
  if (
    pipelineRegion &&
    applicationMode !== 'questions-only' &&
    applicationMode !== 'statement-questions' &&
    pipelineAnalysis &&
    (pipelineAnalysis.essentialCriteria?.length ?? 0) > 0 &&
    !rewriteInstruction &&
    // The checker and fixer are a bonus. If writing was slow, skip them so the reply is sent before the host's request time limit.
    Date.now() - routeStartedAt < 190_000
  ) {
    try {
      const pipeline = pipelineRegion === 'scotland'
        ? await runScotlandPipeline(statement, pipelineAnalysis, client)
        : useV3Pipeline
          ? await runNHSV3Pipeline(statement, pipelineAnalysis, client, { title: prevTitle, speciality: prevSpeciality })
          : await runNHSV2Pipeline(statement, pipelineAnalysis, client)
      coverageReport = pipeline
      if (pipeline.patchedStatement) {
        // Clean em-dashes from patched statement (Haiku may still generate them despite the prompt rule)
        const cleaned = pipeline.patchedStatement
          .replace(/^[ \t]*[-_*=]{2,}[ \t]*$/gm, '')
          .replace(/ — /g, ', ').replace(/—/g, ', ')
          .replace(/ – /g, ', ').replace(/–/g, ', ')
          .replace(/ -- /g, ', ').replace(/--/g, ', ')
          .replace(/\*\*/g, '')
          .trim()
        const patchedWc = cleaned.split(/\s+/).filter(Boolean).length
        const wcHardLimit = promptRegion === 'scotland' ? 1100 : 1400
        if (patchedWc <= wcHardLimit) {
          statement = cleaned
        } else {
          console.warn(`PIPELINE_PATCH_OVERRUN: ${patchedWc} words — discarding patch, keeping original`)
        }
      }
      const u = pipeline.tokenUsage
      console.log(
        `PIPELINE[${pipelineRegion}] total tokens: audit_in=${u.auditInputTokens} audit_out=${u.auditOutputTokens}` +
        ` patch_in=${u.patchInputTokens} patch_out=${u.patchOutputTokens}` +
        ` patched=${pipeline.patched} all_pass=${pipeline.allPass}`
      )
    } catch (err) {
      console.error('PIPELINE_ERR (non-fatal, continuing with original statement):', err)
    }
  }

  // 2c. Deterministic banned-word replacement — V2 only; V3 uses flag-mode rewrite instead
  const activePromptVersion = (process.env.PROMPT_VERSION || 'v2').toLowerCase()
  if (activePromptVersion !== 'v3') {
    try {
      const replacementMap = await getReplacementMap()
      const before = statement
      statement = applyReplacements(statement, replacementMap)
      if (statement !== before) {
        console.log('BANNED_WORD_REPLACER: applied replacements')
      }
    } catch (err) {
      console.error('BANNED_WORD_REPLACER_ERR (non-fatal):', err)
    }
  }

  statement = cleanPunctuation(statement, [...(confirmed?.essential ?? []), ...(confirmed?.desirable ?? [])].map(c => c.text).filter(isEducationCriterion))

  // 3. Save to DB — try with pasted_person_spec first; fall back ONLY on schema errors
  const baseRow = {
    client_id: client.id,
    vacancy_url,
    job_title: (jobData as ScrapeResult).jobTitle,
    organisation: (jobData as ScrapeResult).organisation,
    generated_statement: statement,
    key_duties: previousRoleDuties.length > 0 ? previousRoleDuties : (analysis?.keyDuties || []),
    is_rewrite: !!rewriteInstruction,
    rewrite_instruction: rewriteInstruction || null,
    raw_statement: rawStatement,
    prompt_version: promptVersion,
  }
  const { error: insertError } = await supabaseAdmin.from('statements').insert({
    ...baseRow,
    pasted_person_spec: pastedPersonSpec?.trim() || null,
  })
  // Only fall back if the error is a missing column (code 42703) — never fall back on
  // transient/network errors, which could cause a duplicate row if the first insert succeeded
  const isSchemaMismatch = insertError && (
    insertError.code === '42703' ||
    insertError.message?.toLowerCase().includes('column') ||
    insertError.message?.toLowerCase().includes('does not exist')
  )
  if (isSchemaMismatch) {
    await supabaseAdmin.from('statements').insert(baseRow)
  }

  return NextResponse.json({
    statement,
    previousRoleDuties,
    currentRoleDuties: [],
    analysis: publicAnalysis(analysis as Record<string, unknown> | null, !!req.headers.get('x-admin-token')),
    promptRegion,
    jobTitle: (jobData as ScrapeResult).jobTitle,
    organisation: (jobData as ScrapeResult).organisation,
    source: (jobData as ScrapeResult).source,
    coverageReport: req.headers.get('x-admin-token') ? coverageReport : null,
  })
}
