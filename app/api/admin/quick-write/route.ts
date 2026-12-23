import { NextRequest, NextResponse } from 'next/server'
import { generateStatement, detectRegion } from '@/lib/claude'
import { scrapeJobUrl } from '@/lib/job-scraper'
import type { Client, ScrapeResult } from '@/lib/types'
import { verifyAdminToken } from '@/lib/auth'
import { parseProvider, selectProvider, mistralConfigured } from '@/lib/llm'
import { stripLeadingCommentary } from '@/lib/sanitize-statement'

export const maxDuration = 300

export async function POST(req: NextRequest) {
  if (!verifyAdminToken(req)) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  // Any failure, including an unexpected one, comes back as a readable message and never as a blank server error.
  try {
    return await handle(req)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[quick-write] unexpected error:', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const routeStartedAt = Date.now()

  const {
    name,
    work_history,
    qualifications,
    skills,
    background,
    vacancy_url,
    jobDescText,
    person_spec,
    instructions,
    style,
    applicationMode,
    bodyPattern,
    openingTemplate,
    specificQuestions,
    rewriteInstruction,
    previousStatement,
    cachedJobData,
    regionOverride,
    provider,
    storyGateOverride,
    previousJobTitle,
    previousSpeciality,
    aiProvider,
    q_difficult_situation,
    q_why_trust,
    q_colleagues_say,
    q_proudest_moment,
    q_skills_equipment,
  } = await req.json()

  // The previous job title is compulsory; the speciality is optional. They set how the previous workplace is shown.
  const cleanField = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '')
  const prevTitle = cleanField(previousJobTitle)
  const prevSpeciality = cleanField(previousSpeciality)
  if (!prevTitle) {
    return NextResponse.json({ error: 'Please enter the previous job title before generating.' }, { status: 400 })
  }
  const chosenProvider = parseProvider(aiProvider)
  if (chosenProvider === 'mistral' && !mistralConfigured()) {
    return NextResponse.json({ error: 'Misty is not set up yet. Please choose Opic under Writer option.' }, { status: 400 })
  }
  selectProvider(chosenProvider)
  const previousRoleLine = `PREVIOUS ROLE FOR THIS APPLICATION: describe the candidate's previous workplace (the "Previous" entry in Work history) with the job title "${prevTitle}"${prevSpeciality ? ` in the speciality "${prevSpeciality}"` : ''}. Set the examples there${prevSpeciality ? ' to evidence this speciality' : ' in the speciality of the advertised role'}. Keep the employer name and dates as given, and do not change the current role.`
  const instructionsWithRole = [typeof instructions === 'string' ? instructions.trim() : '', previousRoleLine].filter(Boolean).join('\n\n')

  const hasUrl = !!vacancy_url?.trim()
  const hasText = !!jobDescText?.trim()

  if (!name) {
    return NextResponse.json({ error: 'Candidate name is required' }, { status: 400 })
  }
  if (!hasUrl && !hasText && !cachedJobData) {
    return NextResponse.json({ error: 'A job advert URL or job description text is required' }, { status: 400 })
  }

  // Step 1: Use cached job data for rewrites, otherwise scrape or build from text
  let jobData: ScrapeResult
  if (cachedJobData) {
    jobData = cachedJobData as ScrapeResult
  } else if (hasText) {
    // Text-paste mode: build jobData directly from pasted text
    jobData = {
      rawText: jobDescText.trim(),
      jobTitle: '',
      organisation: '',
      jobDescription: jobDescText.trim(),
      personSpec: '',
      source: 'manual',
    }
    if (person_spec?.trim()) {
      jobData = {
        ...jobData,
        rawText: jobData.rawText + '\n\n=== PASTED PERSON SPECIFICATION ===\n' + person_spec.trim(),
      }
    }
  } else {
    try {
      jobData = await scrapeJobUrl(vacancy_url)
    } catch (err: unknown) {
      if (!person_spec?.trim()) {
        const message = err instanceof Error ? err.message : 'Could not read job advert'
        return NextResponse.json({ error: message }, { status: 422 })
      }
      jobData = {
        rawText: '',
        jobTitle: '',
        organisation: '',
        jobDescription: '',
        personSpec: '',
        source: 'manual',
      }
    }

    // Merge pasted/uploaded person spec into rawText
    if (person_spec?.trim()) {
      jobData = {
        ...jobData,
        rawText: (jobData.rawText || '') + '\n\n=== PASTED PERSON SPECIFICATION ===\n' + person_spec.trim(),
      }
    }
  }

  // Step 2: Build a temporary client object from the pasted info
  const tempClient: Client = {
    id: 'one-time',
    client_code: 'ONETIME',
    full_name: name,
    work_history: work_history || '',
    qualifications: qualifications || '',
    skills: skills || '',
    background: background || '',
    special_instructions: '',
    opening_style: '',
    scotland_q2_variation: '',
    subscription_start: new Date().toISOString(),
    subscription_end: new Date(Date.now() + 86400000).toISOString(),
    is_active: true,
    created_at: new Date().toISOString(),
    q_difficult_situation: q_difficult_situation || '',
    q_why_trust: q_why_trust || '',
    q_colleagues_say: q_colleagues_say || '',
    q_proudest_moment: q_proudest_moment || '',
    q_skills_equipment: q_skills_equipment || '',
  }

  // Step 3: Generate the statement
  try {
    const generated = await generateStatement(tempClient, jobData, {
      instructions: instructionsWithRole,
      previousJobTitle: prevTitle,
      previousSpeciality: prevSpeciality,
      startedAt: routeStartedAt,
      style: style || '1',
      vacancyUrl: vacancy_url || 'text-paste',
      applicationMode: applicationMode || 'full',
      bodyPattern: bodyPattern || undefined,
      openingTemplate: openingTemplate || undefined,
      specificQuestions: specificQuestions || undefined,
      rewriteInstruction: rewriteInstruction || undefined,
      previousStatement: previousStatement || undefined,
      // Quick Write is for NHS adverts, so anything that is not clearly Scotland uses the England and Wales writer with all the latest rules.
      regionOverride: regionOverride || (detectRegion(vacancy_url || 'text-paste', jobData.rawText) === 'scotland' ? 'scotland' : 'england-wales'),
      provider: provider === 'copilot' ? 'copilot' : 'claude',
      storyGateOverride: storyGateOverride === true,
    })

    const rawStatement = (generated as { rawStatement?: string }).rawStatement ?? undefined

    // Same clean-up as the main writer: no leftover remarks, no dashes.
    const sanitized = stripLeadingCommentary(generated.statement)
    if (!sanitized.statement.trim()) {
      return NextResponse.json({ error: 'The statement could not be written this time. Please try again.' }, { status: 503 })
    }
    // generateStatement has already cleaned the punctuation (and kept education wording exact), so it is not cleaned twice.
    const finalStatement = sanitized.statement

    return NextResponse.json({
      statement: finalStatement,
      previousRoleDuties: generated.previousRoleDuties,
      currentRoleDuties: generated.currentRoleDuties,
      analysis: generated.analysis,
      jobTitle: jobData.jobTitle,
      organisation: jobData.organisation,
      promptRegion: generated.promptRegion,
      cachedJobData: jobData,
      rawStatement,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[quick-write] Claude error:', message)
    if (message.startsWith('STORY_GATE:')) {
      return NextResponse.json({ error: message, storyGate: true }, { status: 422 })
    }
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
