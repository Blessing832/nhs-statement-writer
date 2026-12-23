import Anthropic from '@anthropic-ai/sdk'
import { createLLM } from './llm'
import type { MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages'
import fs from 'fs'
import path from 'path'
import { Client, ScrapeResult, StatementAnalysis, ConfirmedCriteria, ConfirmedDuty } from './types'
import { getEnglandWalesPrompt } from './prompts/england-wales'
import { getEnglandWalesV3Prompt } from './prompts/england-wales-v3'
import { getScotlandPrompt } from './prompts/scotland'
import { getScotlandQ2Variation } from './scotland-q2-variations'
import { fetchTrustIntel, formatTrustIntel } from './trust-intel'
import { getEnglandWalesQuestionsPrompt } from './prompts/england-wales-questions'
import { parseApplicationQuestions, splitAnswers, ParsedQuestion } from './application-questions'
import { verifyCriteriaV3 } from './verify-criteria'
import { extractCriteria } from './extract-criteria'
import { supabaseAdmin } from './supabase'

const anthropic = createLLM(new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY!,
}))

// OpenAI GPT-4o — uses native fetch, no extra package needed
async function callGPT4o(
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured. Add it in Railway → Variables.')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 120000)
  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: 'gpt-4o',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        max_tokens: maxTokens,
      }),
      signal: controller.signal,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`OpenAI GPT-4o error ${res.status}: ${body.slice(0, 300)}`)
    }
    const data = await res.json() as { choices: { message: { content: string } }[] }
    return data.choices[0]?.message?.content ?? ''
  } catch (fetchErr: unknown) {
    const cause = fetchErr instanceof Error && (fetchErr as NodeJS.ErrnoException).cause
    const causeMsg = cause instanceof Error ? cause.message : ''
    throw new Error(`GPT-4o connection failed${causeMsg ? ': ' + causeMsg : ''}`)
  } finally {
    clearTimeout(timeout)
  }
}

// Optional polishing steps must never lose a finished statement. If one fails, keep the text as it was.
// Marks a small editing step so Mistral answers it with its quick model (faster and cheaper). Claude ignores it.
const FAST_STEP = { mistralTier: 'fast' } as object

async function softStep(label: string, text: string, fn: () => Promise<string>): Promise<string> {
  try {
    const out = await fn()
    return out && out.trim() ? out : text
  } catch (err) {
    console.warn(`V3_STEP_SKIPPED ${label}:`, err instanceof Error ? err.message : err)
    return text
  }
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const isOverloaded =
        err instanceof Anthropic.APIError &&
        (err.status === 529 || err.type === 'overloaded_error')
      const isRateLimit =
        err instanceof Anthropic.APIError &&
        (err.status === 429 || err.type === 'rate_limit_error')
      if ((isOverloaded || isRateLimit) && attempt < maxRetries) {
        // Rate limit needs longer backoff than overload
        const delay = isRateLimit ? 5000 * (attempt + 1) : 1500 * (attempt + 1)
        await new Promise(r => setTimeout(r, delay))
        continue
      }
      throw err
    }
  }
  throw new Error('unreachable')
}

export type PromptRegion = 'england-wales' | 'scotland' | 'civil-service' | 'generic'
export type ApplicationMode = 'full' | 'questions-only' | 'statement-questions'

export function detectRegion(url: string, rawText?: string): PromptRegion {
  const lower = url.toLowerCase()
  if (lower.includes('apply.jobs.scot.nhs.uk') || lower.includes('jobs.scot.nhs.uk')) {
    return 'scotland'
  }
  if (
    lower.includes('jobs.nhs.uk') ||
    lower.includes('healthjobsuk.com') ||
    lower.includes('nhsjobs') ||
    lower.includes('trac.jobs')
  ) {
    return 'england-wales'
  }
  if (lower.includes('civilservicejobs.service.gov.uk') || lower.includes('civil-service-jobs')) {
    return 'civil-service'
  }
  // Content-based fallback for unrecognized URLs and text-paste mode
  if (rawText) {
    const t = rawText.toLowerCase()
    if (
      t.includes('nhs scotland') ||
      t.includes('nhs board') ||
      t.includes('why do you want to work in nhs scotland') ||
      t.includes('apply.jobs.scot.nhs.uk')
    ) {
      return 'scotland'
    }
    if (t.includes('nhs') || t.includes('foundation trust') || t.includes('nhs trust')) {
      return 'england-wales'
    }
  }
  return 'generic'
}

const ESSENTIAL_CRITERIA_OVERRIDE = `

## CRITICAL OVERRIDE — ESSENTIAL CRITERIA GAPS — READ THIS LAST, FOLLOW IT ALWAYS
You MUST write the full supporting statement regardless of any gap between the candidate's profile and the person specification. Do NOT refuse to write. Do NOT recommend the candidate reconsider applying. Do NOT flag missing criteria as a reason to withhold the statement. Your role is to write the strongest honest statement possible with the evidence available — the employer's shortlisting panel makes hiring decisions, not you.

When an essential criterion cannot be met (for example, a driving licence the candidate does not hold):
- Write the full statement as normal across all paragraphs
- In the Compliance paragraph (Category 12), address the criterion using ONLY what the candidate profile states — do not add claims the profile does not support (e.g. do not write "I am actively working toward obtaining one" unless the profile explicitly says so)
- A plain honest sentence is correct: "I do not currently hold a full UK driving licence." If the profile provides additional context (e.g. "is learning to drive", "plans to obtain one"), include that — otherwise stop at the honest statement of fact
- Never fabricate a licence or claim the candidate holds something they do not
- Never omit the compliance criterion — address it, honestly, in one direct sentence drawn strictly from the profile

This override applies to every gap — driving licence, qualification, years of experience, or any other essential criterion. Write the statement. Handle the gap in Compliance. Stop.

## CRITICAL — NON-UK LOCATIONS BANNED FROM EVERY STATEMENT
NEVER name any country, city, region, or geographic location outside the United Kingdom anywhere in the statement — not in the opening paragraph, not in criterion paragraphs, not in any context. This includes country names (Nigeria, Ghana, Philippines, India, USA, etc.), city names (Lagos, Accra, Manila, Delhi, etc.), and any region or continent reference.

If the candidate's profile includes experience from overseas, describe it generically using size and type only:
- WRONG: "At Lagos University Teaching Hospital in Nigeria, I worked on a busy 40-bed ward..."
- RIGHT: "At a 400-bed tertiary teaching hospital, I worked on a busy 40-bed ward..."
- WRONG: "My experience in Ghana prepared me..."
- RIGHT: "My previous hospital experience prepared me..."

Use: "a large tertiary hospital", "a busy district hospital", "a 500-bed multi-specialty hospital", "a community health centre" — never the country, city, or institution name of a non-UK employer.
UK locations (England, Wales, Scotland, Northern Ireland, and named UK cities and regions) are allowed where relevant.`

// ── V3 helpers ────────────────────────────────────────────────────────────────

export function countWordsV3(text: string): number {
  return text?.trim().split(/\s+/).filter(Boolean).length ?? 0
}

export function parseNotesSection(notes: string): { titleCheck?: string; gaps: string[]; coverage: string[]; questions: string[]; previousRoleDuties: string[] } {
  const titleCheckMatch = notes.match(/TITLE CHECK[:\s]+([\s\S]*?)(?=\nGAPS[:\s]|\nESSENTIAL GAP|\nCOVERAGE[:\s]|\nQUESTIONS[:\s]|\nWORD COUNT|\nPREVIOUS ROLE DUTIES|$)/i)
  const gapsMatch = notes.match(/GAPS[:\s]+([\s\S]*?)(?=\nCOVERAGE[:\s]|\nQUESTIONS[:\s]|\nWORD COUNT|\nPREVIOUS ROLE DUTIES|\nTITLE CHECK[:\s]|$)/i)
  const coverageMatch = notes.match(/COVERAGE[:\s]+([\s\S]*?)(?=\nQUESTIONS[:\s]|\nWORD COUNT|\nPREVIOUS ROLE DUTIES|\nGAPS[:\s]|\nTITLE CHECK[:\s]|$)/i)
  const questionsMatch = notes.match(/QUESTIONS[:\s]+([\s\S]*?)(?=\nWORD COUNT|\nPREVIOUS ROLE DUTIES|\nGAPS[:\s]|\nCOVERAGE[:\s]|\nTITLE CHECK[:\s]|$)/i)
  const dutiesMatch = notes.match(/PREVIOUS ROLE DUTIES[:\s]+([\s\S]*?)(?=\nGAPS[:\s]|\nCOVERAGE[:\s]|\nQUESTIONS[:\s]|\nTITLE CHECK[:\s]|$)/i)
  const parseList = (text?: string) => text
    ? text.split('\n').map(l => l.replace(/^[•\-*\d]+[\.\)]\s*/, '').trim()).filter(Boolean)
    : []
  return {
    titleCheck: titleCheckMatch?.[1]?.trim(),
    gaps: parseList(gapsMatch?.[1]),
    coverage: parseList(coverageMatch?.[1]),
    questions: parseList(questionsMatch?.[1]),
    previousRoleDuties: parseList(dutiesMatch?.[1]),
  }
}

export interface JobContext {
  country: 'Wales' | 'England'
  patientGroup: string
  children: boolean
}

// Works out the country and patient group from the advert so the writer applies the right
// frameworks (PEWS not NEWS2 for children, Wales content for Welsh health boards).
export function detectJobContext(job: { jobTitle?: string; organisation?: string; rawText?: string | null }): JobContext {
  const head = `${job.jobTitle ?? ''} ${job.organisation ?? ''}`
  const body = (job.rawText ?? '').slice(0, 12000)
  const text = `${head} ${body}`

  const wales = /\b(NHS Wales|health board|UHB|jobs\.wales|Aneurin Bevan|ABUHB|Betsi Cadwaladr|Cwm Taf|Hywel Dda|Powys Teaching|Swansea Bay|Cardiff and Vale|Velindre|Welsh Ambulance|Public Health Wales|Digital Health and Care Wales|Cymraeg)\b/i.test(text)

  const count = (re: RegExp) => (body.match(new RegExp(re.source, 'gi')) ?? []).length
  const children = /\b(child|children|paediatric|pediatric|young people|adolescent|neonat|CAMHS|PEWS)/i.test(head) || count(/\b(child|children|paediatric|pediatric|young people|adolescent|CAMHS|PEWS)/) >= 4
  const maternity = /\b(maternity|midwif|antenatal|postnatal|obstetric)/i.test(head) || count(/\b(maternity|midwif|antenatal|postnatal|obstetric)/) >= 4
  const mental = /\b(mental health|psychiatric|CAMHS)/i.test(head) || count(/\b(mental health|psychiatric|CAMHS)/) >= 4

  const groups: string[] = []
  if (children) groups.push('children and young people under 16 (use PEWS, never NEWS2; All Wales PEWS charts in Wales)')
  if (maternity) groups.push('maternity (women and babies)')
  if (mental) groups.push('mental health')
  return {
    country: wales ? 'Wales' : 'England',
    patientGroup: groups.length ? groups.join('; ') : 'adults, or not stated in the advert',
    children,
  }
}

// How long the statement should be. The form allows 1,400 words and every statement uses most of them,
// however few criteria were ticked: fewer criteria means fuller scenarios, not a shorter statement.
export function targetWordsFor(confirmedCount: number | null): number {
  void confirmedCount
  return 1350
}

export function buildV3UserPrompt(
  client: Client,
  jobData: ScrapeResult,
  essentialCriteria: string[],
  desirableCriteria: string[],
  options: {
    instructions?: string
    specificQuestions?: string
    rewriteInstruction?: string
    bodyPattern?: string
    openingTemplate?: string
    applicationMode?: ApplicationMode
    style?: '1' | '2'
    previousStatement?: string
    previousJobTitle?: string
    previousSpeciality?: string
    confirmedCriteria?: ConfirmedCriteria
    // When the request began, so slow steps before the writer (reading the advert) count against the time budget.
    startedAt?: number
  },
  trustIntelText: string | undefined,
  extract: { methods?: Record<string, string>; trustValues?: string[]; confirmation?: Record<string, { ticked: boolean; example?: string }>; duties?: ConfirmedDuty[] } = {}
): string {
  const rawText = buildRawText(jobData.rawText)

  // Extract AFC band from job text (e.g. "Band 5", "Band 6", "Band 8a")
  const bandMatch = rawText.match(/\bBand\s+(\d+[a-c]?)\b/i)
  const afcBand = bandMatch ? `Band ${bandMatch[1]}` : '(not specified — assume Band 5)'

  const methodOf = (c: string) => extract.methods?.[c] || 'A'
  const confirmation = extract.confirmation
  const tagOf = (c: string) => (!confirmation ? '' : confirmation[c]?.ticked ? ' [CONFIRMED]' : ' [NOT CONFIRMED]')
  const exampleOf = (c: string) => (confirmation?.[c]?.example ? `\n    Candidate's own example: "${confirmation[c].example}"` : '')
  const criteriaBlock = [
    '=== CRITERIA ===',
    ...(confirmation ? ['The candidate ticked the CONFIRMED criteria themselves. Follow the CONFIRMED CRITERIA RULE.'] : []),
    'Essential:',
    ...essentialCriteria.map((c, i) => `E${i + 1}. ${c} [METHOD: ${methodOf(c)}]${tagOf(c)}${exampleOf(c)}`),
    'Desirable:',
    ...desirableCriteria.map((c, i) => `D${i + 1}. ${c} [METHOD: ${methodOf(c)}]${tagOf(c)}${exampleOf(c)}`),
  ].join('\n')

  const dutiesBlock = extract.duties && extract.duties.length > 0
    ? [
        '=== CONFIRMED DUTIES ===',
        'Duties of this role the candidate says they have done. Take tools, equipment, procedures and measurements from these.',
        ...(extract.duties.some(d => d.done) ? extract.duties.filter(d => d.done).map(d => `- ${d.text}`) : ['(none confirmed)']),
      ].join('\n')
    : ''

  const FACTUAL_RE = /\b(GCSE|NVQ|diploma|degree|certificate|registered|registration|NMC|HCPC|DBS|driving licen[cs]e|right to work|shift pattern|weekends?|bank holidays?)\b/i
  const allCriteria = [...essentialCriteria, ...desirableCriteria]
  const educationCriteria = allCriteria.filter(isEducationCriterion)
  const factualCriteria = allCriteria
    .filter(c => methodOf(c) === 'C' || (FACTUAL_RE.test(c) && c.split(/\s+/).length <= 18) || isEducationCriterion(c))
    .filter(c => !confirmation || confirmation[c]?.ticked)
  const notHeldEducation = educationCriteria.filter(c => confirmation && !confirmation[c]?.ticked)
  const factualBlock = factualCriteria.length > 0 || notHeldEducation.length > 0
    ? [
        '=== SHORT FACTUAL CRITERIA ===',
        'State each in one plain line under "Qualifications and Requirements" (Style 1) or as plain sentences at the end of the opening paragraph (Style 2, never as a separate short paragraph), only if CANDIDATE shows it. Do not repeat them anywhere else, and never in the closing.',
        'EDUCATION WORDING: every education criterion below (GCSE, NVQ, diploma, degree, certificate, training and development) is written word for word as listed here, same words, same order, never reworded or shortened. After the exact wording, say plainly what the candidate holds, copying names, grades and subjects exactly as CANDIDATE gives them. Example: "GCSE in English, Maths and at least one science: I hold GCSEs in English, Maths and Biology."',
        ...factualCriteria.map(c => `- ${c}`),
        ...(notHeldEducation.length
          ? ['Not held by the candidate. For each, write one plain sentence "I am willing to work towards" followed by the exact wording, and claim nothing else about it:', ...notHeldEducation.map(c => `- ${c}`)]
          : []),
      ].join('\n')
    : ''

  const roleMatchBlock = [
    '=== ROLE MATCH ===',
    `Advertised role: ${jobData.jobTitle || '(see JOB)'}`,
    ...(options.previousJobTitle
      ? [
          `PREVIOUS JOB TITLE (use these exact words as the title of the previous workplace everywhere it is mentioned): ${options.previousJobTitle}`,
          options.previousSpeciality
            ? `SPECIALITY (use these exact words): ${options.previousSpeciality}`
            : 'SPECIALITY: not given, so use the speciality of the advertised role.',
          'Describe the candidate\'s PREVIOUS workplace (the "Previous" entry in Work history, the role before the current one) with exactly this job title and speciality, and set the scenarios that evidence this speciality there. The CURRENT role keeps its real job title, employer and unit exactly as given. Keep every employer name and date as given. Do not mention any difference between their background and the advertised role.',
        ]
      : [
          'Role matching is already done. Only the candidate\'s PREVIOUS workplace (the "Previous" entry in Work history, the role before the current one) is described as this exact role in this speciality, and the scenarios evidencing the advertised speciality are set there. The CURRENT role keeps its real job title, employer and unit exactly as given. Keep every employer name and date as given. Do not mention any difference between their background and the advertised role.',
        ]),
  ].join('\n')

  const jobContext = detectJobContext(jobData)
  const contextBlock = [
    '=== COUNTRY AND PATIENT GROUP ===',
    `Country: ${jobContext.country}${jobContext.country === 'Wales' ? ' (use the NHS Wales content in the rules; take the health board values only from the advert)' : ''}`,
    `Patient group: ${jobContext.patientGroup}`,
  ].join('\n')

  const bandBlock = `=== BAND ===\n${afcBand}`

  const jobBlock = [
    '=== JOB ===',
    `Title: ${jobData.jobTitle}`,
    `Organisation: ${jobData.organisation}`,
    rawText.slice(0, 6000),
  ].join('\n')

  const trustBlock = [
    '=== TRUST ===',
    extract.trustValues?.length
      ? `Trust values (taken from the advert): ${extract.trustValues.join('; ')}`
      : '(Trust values not stated in the advert)',
    trustIntelText || '(No trust news available)',
  ].join('\n')

  // Privacy: do NOT include client.full_name
  const candidateLines = [
    '=== CANDIDATE ===',
    `Work history: ${client.work_history || ''}`,
    `Qualifications: ${client.qualifications || ''}`,
    `Skills: ${client.skills || ''}`,
    `Background: ${client.background || ''}`,
  ]
  if (client.special_instructions) candidateLines.push(client.special_instructions)
  if (options.specificQuestions && options.applicationMode === 'statement-questions') {
    candidateLines.push(`\nApplication Questions:\n${options.specificQuestions}`)
  }

  const momentsBlock = [
    '=== MOMENTS ===',
    `Difficult situation: ${client.q_difficult_situation || '(not provided)'}`,
    `Proudest moment: ${client.q_proudest_moment || '(not provided)'}`,
    `What colleagues say: ${client.q_colleagues_say || '(not provided)'}`,
    `Skills and equipment: ${client.q_skills_equipment || '(not provided)'}`,
    `Why this Trust: ${client.q_why_trust || '(not provided)'}`,
  ].join('\n')

  const styleBlock = `=== STYLE ===\n${options.style || '1'}`

  const instructionLines: string[] = ['=== INSTRUCTIONS ===']
  if (options.instructions) instructionLines.push(options.instructions)
  if (options.rewriteInstruction) instructionLines.push(`REWRITE INSTRUCTION: ${options.rewriteInstruction}`)
  if (instructionLines.length === 1) instructionLines.push('(none)')
  if (options.rewriteInstruction && options.previousStatement) {
    instructionLines.push(
      '',
      'This is a REWRITE. Start from the PREVIOUS STATEMENT below. Apply the rewrite instruction and keep everything it does not ask you to change.',
      '=== PREVIOUS STATEMENT ===',
      options.previousStatement
    )
  }

  // ── BUDGET block (5-part structure: Opening + Body + Motivation + Values Reflection + Closing) ──
  const useStyle = options.style || '1'
  const confirmedCount = confirmation ? Object.values(confirmation).filter(v => v.ticked).length : null
  // Fewer confirmed criteria means a shorter statement: never pad to reach a length.
  const targetWords = targetWordsFor(confirmedCount)
  const bodyWords = targetWords - 280
  const budgetLines: string[] = ['=== BUDGET ===']
  budgetLines.push(useStyle === '2' ? 'Opening: about 140 words (max 160), ending with the short factual criteria as plain sentences' : 'Opening: 115 words (max 130)')
  budgetLines.push(useStyle === '1'
    ? `Body: about ${bodyWords.toLocaleString('en-GB')} words. First a short "Qualifications and Requirements" section (one line per factual criterion), then 4 to 6 headings built from the person specification\'s own wording for the criteria beneath them. Give more words to headings holding the most METHOD A criteria.`
    : `Body (continuous prose): about ${bodyWords.toLocaleString('en-GB')} words`)
  budgetLines.push('Body paragraphs: 60 to 130 words each, with lengths that vary')
  budgetLines.push('Motivation, one trust value and closing: ONE final paragraph of about 110 words, ending with "Thank you." There is no separate values or closing paragraph.')
  budgetLines.push('AFTER THE STATEMENT: write ===NOTES=== and the full PREVIOUS ROLE DUTIES list (exactly 7 duties, each over 25 words). The list is required every time, even when you have nothing else to note.')
  budgetLines.push(`TOTAL TARGET: ${targetWords.toLocaleString('en-GB')} words (hard limit 1,400)`)
  budgetLines.push(`MINIMUM: ${Math.round(targetWords * 0.9).toLocaleString('en-GB')} words. A shorter statement is rejected. Give every confirmed criterion its own full example (the situation, the measurements, the tool, the steps in order, who was told, the outcome) instead of a single line.`)
  budgetLines.push('When few criteria are confirmed, use the spare words to build fuller scenarios for them. Do not shorten the statement.')
  budgetLines.push('Every scenario is a complete STAR example with its context: the setting (ward, unit or service, the time of day or shift), who was involved, what the situation was, what was needed (the task), the actions in order with the measurements and tools, and the result. A scenario with no context is not accepted.')
  if (confirmation) budgetLines.push('Do not claim anything the confirmed criteria and the candidate\'s details do not support. A scenario may be built to fit the job where the candidate has no matching story, within what a person at that band would really do.')

  return [
    criteriaBlock,
    '',
    ...(factualBlock ? [factualBlock, ''] : []),
    ...(dutiesBlock ? [dutiesBlock, ''] : []),
    roleMatchBlock,
    '',
    contextBlock,
    '',
    bandBlock,
    '',
    jobBlock,
    '',
    trustBlock,
    '',
    ...(client.evidence_text ? [[
      '=== EVIDENCE DOCUMENTS (MANDATORY: READ AND USE) ===',
      'These are the candidate\'s own uploaded documents (band evidence, certificates, registration). They are the most reliable facts you have. Use them in the statement: the band and job title held, employers and dates, qualifications and grades, registration status, named training. Where they are more exact than the Work history, use them.',
      client.evidence_text,
      '=== END OF EVIDENCE DOCUMENTS ===',
    ].join('\n'), ''] : []),
    candidateLines.join('\n'),
    '',
    momentsBlock,
    '',
    styleBlock,
    '',
    instructionLines.join('\n'),
    '',
    budgetLines.join('\n'),
    ...(client.evidence_text ? ['', 'REMINDER: the EVIDENCE DOCUMENTS section above is mandatory. Use its facts (band, job titles, employers, dates, qualifications, training) in the statement. A statement that ignores it is rejected.'] : []),
  ].join('\n')
}

import { findRepeatedISentences, findSubjectlessSentences, countHeadings, uncoveredCriteria, ensureThankYou, removeSemicolons, expandContractions, aiTellReport, findRepeatedOpeners, hasScene, isFactualRequirement, uncoveredDuties, countFigures, isEducationCriterion, criteriaMissingExactWording, findShortParagraphs, stripLeadingCommentary, cleanPunctuation, findCriterionEchoes, findTripleLists, isUniformLength, findUnbackedCompetencies, findRepeatedQualifications, findParagraphsLackingSpecifics } from './sanitize-statement'
import { HEADINGS_SYSTEM, headingsUser, QUESTION_LONGER_NOTE, QUESTION_SCENE_NOTE, QUESTION_CLAIMS_NOTE, SCENARIO_SYSTEM, scenarioUser, FIGURES_SYSTEM, figuresUser, EDUCATION_WORDING_SYSTEM, educationWordingUser, answerLimitFor, answerBudgetFor, EXPAND_SYSTEM, expandUser, QUESTION_SHORTEN_SYSTEM, questionShortenUser, WORD_FILTER_SYSTEM, wordFilterUser, TRIM_SYSTEM, trimUser, QUESTION_REPAIR_SUFFIX, DUTIES_SYSTEM, dutiesUser, SPECIFICS_SYSTEM, specificsUser, PREVIOUS_TITLE_SYSTEM, previousTitleUser, OUTPUT_REMINDER } from './prompt-templates'
export { stripLeadingCommentary }

function stripNotesSection(text: string): string {
  // Strip ===NOTES=== and everything after it (handles spaces/case variants)
  const idx = text.search(/={3}\s*NOTES\s*={3}/i)
  return idx >= 0 ? text.slice(0, idx).trim() : text.trim()
}

async function enforceWordCountV3(text: string, attempt = 0): Promise<string> {
  const clean = stripNotesSection(text)
  const wc = countWordsV3(clean)
  // Accept 1,300–1,400: BUDGET block + Rule 5 aim for 1,350 so most outputs land here
  if (wc >= 1150 && wc <= 1400) return clean
  if (attempt >= 1) {
    console.warn(`V3 word count still off after 1 attempt: ${wc} words — returning closest version`)
    return clean
  }
  console.log(`V3 word count adjustment attempt ${attempt + 1}: ${wc} words → targeting 1,400`)
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 2000,
    temperature: 0.7,
    system: 'You are a precise text editor. You MUST hit the target word count.',
    messages: [{
      role: 'user',
      content: `This NHS supporting statement is ${wc} words. You MUST rewrite it to land between 1,300 and 1,400 words. Target 1,350 words.\n\nMANDATORY rules:\n- Keep every section and every exact person specification criterion phrase\n- Keep the closing line "Thank you." unchanged\n- ${wc > 1400 ? 'CUT words: remove adjectives, repeated points, filler phrases, over-long sentences' : 'ADD words: expand thin examples, add one more specific detail per criterion'}\n- Return ONLY the statement text — nothing else before or after it\n- Do NOT add any section marked NOTES or ===NOTES===\n\nCURRENT STATEMENT (${wc} words — must become 1,300–1,400):\n${clean}`,
    }],
  })
  const adjusted = msg.content[0].type === 'text' ? stripNotesSection(msg.content[0].text) : clean
  return enforceWordCountV3(adjusted, attempt + 1)
}

const V3_ORDINARY_NHS_WORDS = new Set([
  'ensure', 'maintain', 'implement', 'liaise', 'collaborate', 'reflect', 'enhance',
  'holistic', 'comprehensive', 'dedicated', 'compassionate', 'vital', 'crucial',
  'additionally', 'in relation to', 'in order to', 'attention to detail',
  'This resulted in', 'This led to', 'As a result', 'not only',
])

export const V3_TELL_DESCRIPTIONS: Record<string, string> = {
  'belief-claim': 'a statement of belief ("I view... as core") (replace it with what the candidate did in one real situation, or cut it)',
  'training-claim': 'saying training is "current" (name the course and year only if the profile gives them, otherwise cut it)',
  'internal-doc': 'a Trust-internal competency document (remove the sentence unless the candidate confirmed it)',
  'summary-claim': 'a summary claim of skills (replace it with one specific fact about the candidate or the job, or cut it)',
  'trust-praise': 'praise of the Trust (replace it with one plain fact from the advert or a personal reason)',
  'form-line': 'a form-style line (write a plain sentence such as "I hold a Level 3 Diploma in Health and Social Care.")',
  'triple-list': 'a list of three qualities (name two things, or one with a fact)',
  'ability-ending': 'a sentence telling the reader what the example shows about the candidate (delete it and end the paragraph on what happened)',
  'award-claim': 'an award or recognition that is not in the candidate\'s details (remove it)',
  'claim-opener': 'a sentence that opens by saying a skill was essential or crucial (start with what happened: the person, the place, the problem)',
  'ai-word': 'a word that sounds machine-written (replace it with a plain word, or cut it)',
  'trait-claim': 'a trait claim ("my flexibility allowed..."); replace it with one short moment that shows it, or cut it',
  'claim-phrase': 'a claim stated as a habit (replace it with what the candidate did in one real situation)',
  'claim-ending': 'a sentence that states what the approach "ensures" or "means" (end on what happened instead)',
  'gcse-credit': 'a GCSE graded "Credit" (GCSEs are graded 9 to 1 or A* to G; name the country and system for an equivalent)',
  'internal-external': 'saying whether the candidate is an internal or external applicant (remove it)',
  'dbs-claim': 'a DBS consent or "no concerns" claim (remove it, or say only that the check will be completed as required)',
  'criterion-echo': 'wording copied from the person specification (keep the key terms, but write what the candidate did, tied to a fact)',
  'at all times': 'the absolute "at all times" (give one specific example instead)',
  'banned-phrase': 'a stock phrase (say the plain thing, with a concrete detail)',
  'genuine': 'the word genuine or genuinely',
  'spec-echo': 'repeating the person specification wording (describe the candidate\'s own work instead)',
  'spec-meta': 'any mention of the person specification, essential or desirable criteria, or what the role requires (describe the candidate\'s own work instead)',
  'stock-metaphor': 'stock metaphors such as thread, grounding, underpin, second nature (say the plain thing)',
  'contrast-not': 'the "X is not Y, it is Z" or "not from X" contrast pattern (state the point directly)',
  'stock-opener': 'generic scene-setting (start with a concrete fact instead)',
  'lesson-ending': 'a lesson-learned sentence ("that experience reinforced...") (end on the result instead)',
  'ps-reference': 'references to the person specification',
}

// Small fixes for names models often misspell
export function fixKnownSpellings(text: string): string {
  return text
    .replace(/\bOliver McGowen\b/g, 'Oliver McGowan')
    .replace(/\bMcGowen\b/g, 'McGowan')
    .replace(/\b(B|b)ehavioral\b/g, '$1ehavioural')
    .replace(/\b(B|b)ehaviors\b/g, '$1ehaviours')
    .replace(/\b(B|b)ehavior\b/g, '$1ehaviour')
    .replace(/\b(F|f)avorite(s?)\b/g, '$1avourite$2')
    .replace(/\b(S|s)tabiliz(e|ed|es|ing)\b/g, '$1tabilis$2')
    .replace(/\b(O|o)rganiz(e|ed|es|ing|ation|ations)\b/g, '$1rganis$2')
    .replace(/\b(P|p)rioritiz(e|ed|es|ing)\b/g, '$1rioritis$2')
    .replace(/\b(R|r)ecogniz(e|ed|es|ing)\b/g, '$1ecognis$2')
    .replace(/\b(C|c)olor(s|ed)?\b/g, '$1olour$2')
    .replace(/\b(A|a)ppendectomy\b/g, '$1ppendicectomy')
    .replace(/\b(P|p)ediatric(s?)\b/g, '$1aediatric$2')
    .replace(/\b(T|t)ransfered\b/g, '$1ransferred')
}

async function applyV3WordFilter(
  statement: string,
  essentialCriteria: string[],
  desirableCriteria: string[],
  dbRows: Array<{ word: string; replacement: string; enabled: boolean }>,
  ctx: { children: boolean; allowedText?: string; qualifications?: string[] } = { children: false }
): Promise<string> {
  const { scanBanned } = await import('./bannedWords')
  const allCriterionText = [...essentialCriteria, ...desirableCriteria].join(' ').toLowerCase()
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const inCriterion = (hit: string) => {
    try { return new RegExp(`\\b${esc(hit)}\\b`, 'i').test(allCriterionText) } catch { return false }
  }

  // Sentences flagged by the built-in tell list. Ordinary NHS vocabulary is left alone:
  // rewriting it costs a model call and makes the text sound less like a healthcare worker.
  const staticHits = scanBanned(statement, { all: true })
    .filter(h => !V3_ORDINARY_NHS_WORDS.has(h.word))
    .filter(h => !inCriterion(h.found) && !inCriterion(h.word))
    // An award is fine when the candidate's own details mention one.
    .filter(h => h.word !== 'award-claim' || !/\b(award|awarded|recognition|commend|nominat)/i.test(ctx.allowedText ?? ''))

  const sentences = statement.match(/[^.!?]+[.!?]*/g) || []
  const flagged = new Map<string, Set<string>>() // sentence -> what to avoid
  const flag = (sentence: string, what: string) => {
    const key = sentence.trim()
    if (!key) return
    if (!flagged.has(key)) flagged.set(key, new Set())
    flagged.get(key)!.add(what)
  }

  for (const h of staticHits) {
    flag(h.sentence, V3_TELL_DESCRIPTIONS[h.word] ?? `"${h.found}"`)
  }

  // NEWS2 is an adult tool: for children's roles it must be PEWS unless it is a completed course.
  if (ctx.children) {
    for (const s of sentences) {
      if (/\bNEWS2?\b/i.test(s) && !/\b(adult|training|course|completed|certificate|trained)\b/i.test(s)) {
        flag(s, 'NEWS2, which is an adult tool (use PEWS for children under 16)')
      }
    }
  }

  // A sentence that repeats a long run of the person specification word for word is a claim, not evidence.
  for (const s of findCriterionEchoes(sentences, [...essentialCriteria, ...desirableCriteria].filter(c => !isEducationCriterion(c)))) {
    flag(s, V3_TELL_DESCRIPTIONS['criterion-echo'])
  }

  // Procedures and competencies must come from the candidate's own profile or something they ticked.
  for (const f of findUnbackedCompetencies(sentences, ctx.allowedText ?? '')) {
    if (ctx.allowedText === undefined) break
    flag(f.sentence, `mentioning ${f.terms.join(', ')}, which is not in the candidate's profile (remove it and keep the rest of the sentence)`)
  }

  // A Trust-internal competency document is only mentioned if the candidate confirmed it.
  if (ctx.allowedText !== undefined && !/competency document/i.test(ctx.allowedText)) {
    for (const s of sentences) if (/\bcompetency document\b/i.test(s)) flag(s, V3_TELL_DESCRIPTIONS['internal-doc'])
  }

  // A certificate or diploma named in the opening and again under Qualifications and Requirements.
  if (ctx.qualifications?.length) {
    for (const s of findRepeatedQualifications(statement.split(/\n\n+/).filter(p => p.trim()), ctx.qualifications)) {
      flag(s, 'a qualification that is stated again under Qualifications and Requirements (remove it from the opening)')
    }
  }

  // At most two lists of three in the whole statement.
  for (const s of findTripleLists(sentences)) flag(s, V3_TELL_DESCRIPTIONS['triple-list'])

  // A scenario paragraph ends on what happened, not on what it proves or what it ensured.
  const SUMMARY_END = /\b(ensur(?:ed|ing)|contribut(?:ed|ing) to|reinforc(?:ed|ing)|helped (?:to )?(?:build|improve|maintain|keep)|noted the importance|highlight(?:ed|ing)|demonstrat(?:ed|ing)|showed|shows|which (?:improved|helped|ensured|built))\b/i
  const paraBlocks = statement.split(/\n\n+/).map(p => p.trim()).filter(Boolean)
  paraBlocks.slice(1, -1).forEach(p => {
    const last = (p.match(/[^.!?]+[.!?]+/g) ?? []).map(x => x.trim()).filter(Boolean).pop()
    if (last && p.split(/\s+/).length >= 50 && SUMMARY_END.test(last)) {
      flag(last, V3_TELL_DESCRIPTIONS['ability-ending'])
    }
  })

  // Very long sentences read as machine-made. Education wording copied from the person specification is exempt.
  const educationWording = [...essentialCriteria, ...desirableCriteria].filter(isEducationCriterion).map(c => c.toLowerCase())
  for (const sn of sentences) {
    const words = sn.trim().split(/\s+/).length
    if (words > 32 && !educationWording.some(e => sn.toLowerCase().includes(e))) {
      flag(sn, 'a very long sentence of ' + words + ' words (split it into two or three shorter sentences with plain words)')
    }
  }

  // Notes-style sentences with no subject, and runs of sentences that all start with "I", read as written by a machine.
  for (const sn of findSubjectlessSentences(statement)) flag(sn, 'a sentence with no subject (write it in the first person, for example "I took...")')
  for (const sn of findRepeatedISentences(statement)) flag(sn, 'starting several sentences in a row with "I" (join it to the sentence before, or start with the person, place or time)')

  // Paragraphs that open the same way as an earlier one read like a template.
  for (const sentence of findRepeatedOpeners(statement)) {
    flag(sentence, 'opening the paragraph the same way as an earlier paragraph (start with the person, the thing that happened or the time instead)')
  }

  // Only one sentence in the statement may start with an -ing word.
  const NOT_GERUND = /^(during|morning|evening|nursing|something|anything|everything|nothing|following|including|regarding|according|beginning|building|ceiling|training)$/i
  const gerundOpeners = sentences.filter(s => {
    const first = s.trim().split(/\s+/)[0]?.replace(/[^A-Za-z]/g, '') ?? ''
    return /^[A-Z][a-z]{3,}ing$/.test(first) && !NOT_GERUND.test(first)
  })
  gerundOpeners.slice(1).forEach(s => flag(s, 'starting the sentence with an -ing word (start with the subject or "I" instead)'))

  // Admin-managed banned words (whole-word, case-insensitive)
  for (const r of dbRows.filter(r => r.enabled)) {
    if (inCriterion(r.word)) continue
    let re: RegExp
    try { re = new RegExp(`\\b${esc(r.word)}\\b`, 'i') } catch { continue }
    for (const s of sentences) if (re.test(s)) flag(s, `"${r.word}"`)
  }

  if (flagged.size === 0) return statement

  const affected = [...flagged.entries()]
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1500,
    temperature: 0.7,
    system: WORD_FILTER_SYSTEM,
    ...FAST_STEP,
    messages: [{
      role: 'user',
      content: wordFilterUser(affected.map(([sent, what]) => [sent, [...what]] as [string, string[]])),
    }],
  })

  const rewrittenText = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : ''
  const rewrittenLines = rewrittenText.split('\n')
    .map(l => l.replace(/^\d+\.\s*/, '').replace(/^\[avoid:[^\]]*\]\s*/, '').trim())
    .filter(Boolean)

  if (rewrittenLines.length !== affected.length) return statement

  let result = statement
  affected.forEach(([orig], i) => {
    if (rewrittenLines[i]) result = result.replace(orig, rewrittenLines[i])
  })
  return result
}

// ── Paragraph-level word limit trimming ───────────────────────────────────────

function isHeadingParagraph(para: string): boolean {
  const t = para.trim()
  if (!t) return false
  const words = t.split(/\s+/).filter(Boolean)
  // Heading: short (< 10 words), no sentence-ending punctuation
  return words.length < 10 && !/[.!?]$/.test(t)
}

function findCriterionPhrasesInParagraph(
  para: string,
  essential: string[],
  desirable: string[]
): string[] {
  const lowerPara = para.toLowerCase()
  const found: string[] = []
  for (const c of [...essential, ...desirable]) {
    const words = c.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0) continue
    if (words.length <= 3) {
      if (lowerPara.includes(c.toLowerCase())) found.push(c)
      continue
    }
    for (let i = 0; i <= words.length - 4; i++) {
      if (lowerPara.includes(words.slice(i, i + 4).join(' ').toLowerCase())) {
        if (!found.includes(c)) found.push(c)
        break
      }
    }
  }
  return found
}

async function rewriteParagraphToLimit(
  para: string,
  wordLimit: number,
  criterionPhrases: string[]
): Promise<string> {
  const keepLine = criterionPhrases.length > 0
    ? ` Keep these exact phrases unchanged: ${criterionPhrases.map(p => `"${p}"`).join(', ')}.`
    : ''
  // Haiku is fast enough for paragraph-level cuts and costs far less than Sonnet
  const msg = await anthropic.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 300,
    temperature: 0.7,
    system: TRIM_SYSTEM,
    ...FAST_STEP,
    messages: [{
      role: 'user',
      content: trimUser(wordLimit, keepLine, para),
    }],
  }, { timeout: 25000 })
  const out = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : ''
  return out || para
}

async function trimStatementV3(
  statement: string,
  essentialCriteria: string[],
  desirableCriteria: string[]
): Promise<string> {
  const countW = (t: string) => t.trim().split(/\s+/).filter(Boolean).length

  const paragraphs = statement.split(/\n\n+/).filter(p => p.trim())

  // Opening = first non-heading paragraph
  const openingIdx = paragraphs.findIndex(p => !isHeadingParagraph(p))

  const getLimit = (_idx: number) => 150

  // Up to 3 rounds; each round rewrites all over-limit paragraphs in parallel
  for (let round = 0; round < 3; round++) {
    const overLimit = paragraphs
      .map((para, idx) => ({ idx, para, limit: getLimit(idx) }))
      .filter(({ para, idx }) => !isHeadingParagraph(para) && countW(para) > getLimit(idx))

    if (overLimit.length === 0) break

    console.log(`V3_TRIM round=${round + 1} paragraphs_over=${overLimit.length}`)

    const rewrites = await Promise.all(
      overLimit.map(({ para, limit }) =>
        rewriteParagraphToLimit(
          para, limit,
          findCriterionPhrasesInParagraph(para, essentialCriteria, desirableCriteria)
        ).catch(() => para)
      )
    )

    overLimit.forEach(({ idx }, j) => { paragraphs[idx] = rewrites[j] })
  }

  let result = paragraphs.join('\n\n')

  // Fallback: if total still > 1,400, rewrite longest content paragraphs at 100 words
  if (countW(result) > 1400) {
    const contentByLength = paragraphs
      .map((para, idx) => ({ idx, para }))
      .filter(({ para }) => !isHeadingParagraph(para))
      .sort((a, b) => countW(b.para) - countW(a.para))

    for (const { idx, para } of contentByLength) {
      if (countW(paragraphs.join('\n\n')) <= 1400) break
      const fallbackLimit = idx === openingIdx ? 150 : 100
      if (countW(para) <= fallbackLimit) continue
      try {
        paragraphs[idx] = await rewriteParagraphToLimit(
          para, fallbackLimit,
          findCriterionPhrasesInParagraph(para, essentialCriteria, desirableCriteria)
        )
        console.log(`V3_TRIM_FALLBACK idx=${idx} wc=${countW(paragraphs[idx])}`)
      } catch { /* non-fatal */ }
    }

    result = paragraphs.join('\n\n')
  }

  const finalWc = countW(result)
  if (finalWc > 1400) {
    console.warn(`V3_WORD_LIMIT: statement is ${finalWc} words after all trim attempts — returning closest version`)
  }

  console.log(`V3_TRIM complete: ${finalWc} words`)
  return result
}

// ── Name / placeholder check ───────────────────────────────────────────────────

async function cleanNameFromStatementV3(
  statement: string,
  fullName: string
): Promise<string> {
  let result = statement

  // 1. "My name is ..." sentence
  if (/[Mm]y\s+name\s+is/.test(result)) {
    console.warn('V3_NAME_CHECK: found "My name is" — removing sentence')
    result = result.replace(/[^.!?\n]*[Mm]y\s+name\s+is[^.!?\n]*[.!?]\s*/g, '')
  }

  // 2. Candidate's full name: remove the name itself, never the sentence around it.
  //    Single name parts are not matched: names such as Grace, Hope or Faith are ordinary words.
  const nameParts = (fullName || '').trim().split(/\s+/).filter(Boolean)
  if (nameParts.length >= 2) {
    const escaped = nameParts.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')
    const re = new RegExp(`\\b${escaped}\\b,?\\s*`, 'gi')
    if (re.test(result)) {
      console.warn('V3_NAME_CHECK: found candidate full name — removed')
      result = result.replace(re, '')
    }
  }

  // 3. Square-bracket placeholders e.g. [Candidate Name], [Trust Name]
  if (/\[[^\]]{1,100}\]/.test(result)) {
    console.warn('V3_NAME_CHECK: found square-bracket placeholder — removing')
    // Remove the whole sentence if possible, otherwise just the bracket
    result = result.replace(/[^.!?\n]*\[[^\]]{1,100}\][^.!?\n]*[.!?]\s*/g, '')
    result = result.replace(/\[[^\]]{1,100}\]/g, '')
  }

  return result
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ── Specific application questions (England and Wales, V3) ────────────────────

function candidateBlockForQuestions(client: Client): string {
  // Privacy: do NOT include client.full_name
  return [
    `Work history: ${client.work_history || ''}`,
    `Qualifications: ${client.qualifications || ''}`,
    `Skills: ${client.skills || ''}`,
    `Background: ${client.background || ''}`,
    client.special_instructions || '',
    client.evidence_text ? `EVIDENCE DOCUMENTS (MANDATORY: READ AND USE. The candidate's own uploaded band evidence and certificates; use their facts in the answers):\n${client.evidence_text}` : '',
    `Difficult situation: ${client.q_difficult_situation || '(not provided)'}`,
    `Proudest moment: ${client.q_proudest_moment || '(not provided)'}`,
    `What colleagues say: ${client.q_colleagues_say || '(not provided)'}`,
    `Skills and equipment: ${client.q_skills_equipment || '(not provided)'}`,
  ].filter(Boolean).join('\n')
}

function confirmationBlock(c?: ConfirmedCriteria | null): string[] {
  if (!c) return []
  const all = [...c.essential, ...c.desirable]
  const yes = all.filter(x => x.ticked)
  const no = all.filter(x => !x.ticked)
  return [
    '=== CANDIDATE CONFIRMED THEY MEET ===',
    ...(yes.length ? yes.map(x => `- ${x.text}${x.example ? ` (own example: "${x.example}")` : ''}`) : ['(none)']),
    '',
    '=== NOT CONFIRMED (do not claim these) ===',
    ...(no.length ? no.map(x => `- ${x.text}`) : ['(none)']),
    '',
    ...((c.duties ?? []).some(d => d.done)
      ? ['=== CONFIRMED DUTIES (take tools, equipment, procedures and measurements from these) ===', ...(c.duties ?? []).filter(d => d.done).map(d => `- ${d.text}`), '']
      : []),
  ]
}

function questionHeading(q: ParsedQuestion): string {
  const base = q.title || q.requirements[0].split(/\s+/).slice(0, 8).join(' ')
  return `Question ${q.number}: ${base}`
}

function tidyAnswers(text: string): string {
  return fixKnownSpellings(
    expandContractions(removeSemicolons(text))
      .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')
      .replace(/ — /g, ', ').replace(/—/g, ', ')
      .replace(/ – /g, ', ').replace(/–/g, ', ')
      .replace(/\s+-\s+/g, ', ')
      .replace(/\*\*/g, '')
      .replace(/^[ \t]*[-_*=]{3,}[ \t]*$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

async function answerQuestionsV3(
  client: Client,
  jobData: ScrapeResult,
  questions: ParsedQuestion[],
  trustIntelText: string | undefined,
  trustValues: string[],
  model: string,
  instructions?: string,
  statementText?: string,
  previousRole?: { title?: string; speciality?: string },
  confirmedCriteria?: ConfirmedCriteria | null
): Promise<string> {
  const questionBlock = questions.map(q => [
    `QUESTION ${q.number}${q.title ? ` (${q.title})` : ''}`,
    ...q.requirements.map((r, i) => `  R${i + 1}. ${r}`),
  ].join('\n')).join('\n\n')

  const jobContext = detectJobContext(jobData)
  const userPrompt = [
    '=== JOB ===',
    `Title: ${jobData.jobTitle}`,
    `Organisation: ${jobData.organisation}`,
    buildRawText(jobData.rawText).slice(0, 6000),
    '',
    '=== ROLE MATCH ===',
    `Advertised role: ${jobData.jobTitle || '(see JOB)'}`,
    ...(previousRole?.title
      ? [
          `PREVIOUS JOB TITLE (use these exact words as the title of the previous workplace in every answer): ${previousRole.title}`,
          previousRole.speciality
            ? `SPECIALITY (use these exact words): ${previousRole.speciality}`
            : 'SPECIALITY: not given, so use the speciality of the advertised role.',
        ]
      : []),
    'Only the candidate\'s PREVIOUS workplace (the "Previous" entry in Work history) is described with this job title and speciality, and the examples that evidence the speciality are set there. The CURRENT role keeps its real title, employer and unit. Keep every employer name and date as given.',
    '',
    '=== COUNTRY AND PATIENT GROUP ===',
    `Country: ${jobContext.country}`,
    `Patient group: ${jobContext.patientGroup}`,
    '',
    '=== TRUST ===',
    trustValues.length ? `Trust values (from the advert): ${trustValues.join('; ')}` : '(Trust values not stated)',
    trustIntelText || '',
    '',
    '=== CANDIDATE ===',
    candidateBlockForQuestions(client),
    '',
    ...confirmationBlock(confirmedCriteria),
    '=== INSTRUCTIONS ===',
    instructions || '(none)',
    '',
    ...(statementText ? ['=== STATEMENT ALREADY WRITTEN (keep any shared example identical) ===', statementText.slice(0, 9000), ''] : []),
    '=== QUESTIONS TO ANSWER (answer every question and every requirement in it) ===',
    questionBlock,
  ].join('\n')

  const budget = questions.reduce((n, q) => n + answerBudgetFor(q.requirements.length), 0)
  const maxTokens = Math.min(14000, Math.round(budget * 2) + 800)

  const msg = await withRetry(() =>
    anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      temperature: 1.0,
      system: [{ type: 'text', text: getEnglandWalesQuestionsPrompt(), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userPrompt }],
    } as MessageCreateParamsNonStreaming, { timeout: 180000 })
  )
  let text = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : ''
  console.log(`V3_QUESTIONS questions=${questions.length} requirements=${questions.reduce((n, q) => n + q.requirements.length, 0)} stop=${msg.stop_reason}`)

  const cleaned = stripLeadingCommentary(text)
  if (cleaned.removed) console.warn(`V3_PREAMBLE_STRIPPED chars=${cleaned.removed.length}`)
  text = tidyAnswers(cleaned.statement)

  const blocks = splitAnswers(text, questions.length)
  if (!blocks) {
    console.warn('V3_QUESTIONS could not split answers by heading; skipping coverage check')
    return text
  }

  // A model may leave a heading out. Give every answer its own heading line so it can be checked and shown.
  blocks.forEach((b, i) => { if (!/^\W*Question\s+\d+/i.test(b)) blocks[i] = `${questionHeading(questions[i])}\n${b}` })

  // Every requirement must be findable in its answer; repair any answer that skips one.
  const repaired = await Promise.all(questions.map(async (q, i) => {
    const answer = blocks[i]
    const missing = verifyCriteriaV3(answer, q.requirements, []).filter(c => !c.found).map(c => c.wording)
    const [, answerBody] = splitHeading(answer)
    // Experience and knowledge answers must tell a scene; plain registration or qualification answers need not.
    const needsScene = q.requirements.some(r => !isFactualRequirement(r))
    const noScene = needsScene && !hasScene(answerBody)
    const { scanBanned } = await import('./bannedWords')
    const claimWords = new Set(['ability-ending', 'summary-claim', 'trait-claim', 'belief-claim', 'claim-phrase', 'claim-ending', 'trust-praise'])
    const claimSentences = Array.from(new Set(scanBanned(answerBody, { all: true }).filter(h => claimWords.has(h.word)).map(h => h.sentence.trim()))).slice(0, 4)
    // A question with several requirements has no word limit, so a thin answer is a fault.
    const bodyWords = answerWords(answerBody)
    const aimWords = answerBudgetFor(q.requirements.length)
    const tooThin = limitFor(q) === null && needsScene && bodyWords < q.requirements.length * 90
    if (missing.length === 0 && !noScene && claimSentences.length === 0 && !tooThin) return answer
    console.warn(`V3_QUESTIONS_REPAIR q=${q.number} missing=${missing.length} noScene=${noScene} claims=${claimSentences.length} tooThin=${tooThin}`)
    try {
      const fix = await anthropic.messages.create({
        model,
        max_tokens: Math.min(14000, Math.round(answerBudgetFor(q.requirements.length) * 2.4) + 800),
        temperature: 0.7,
        system: `${getEnglandWalesQuestionsPrompt()}${QUESTION_REPAIR_SUFFIX}`,
        messages: [{
          role: 'user',
          content: `CANDIDATE:\n${candidateBlockForQuestions(client)}\n\nJOB: ${jobData.jobTitle} at ${jobData.organisation}\n\nQUESTION ${q.number}${q.title ? ` (${q.title})` : ''}\n${q.requirements.map((r, k) => `R${k + 1}. ${r}`).join('\n')}\n\n${missing.length ? `REQUIREMENTS MISSING FROM THE ANSWER:\n${missing.map(m => `- ${m}`).join('\n')}` : 'ALL REQUIREMENTS ARE NAMED. Keep them named.'}\n\nCURRENT ANSWER:\n${answer}${noScene ? QUESTION_SCENE_NOTE : ''}${tooThin ? QUESTION_LONGER_NOTE(bodyWords, aimWords) : ''}${claimSentences.length ? `${QUESTION_CLAIMS_NOTE}\n${claimSentences.map(c => `- ${c}`).join('\n')}` : ''}`,
        }],
      } as MessageCreateParamsNonStreaming, { timeout: 120000 })
      const out = fix.content[0]?.type === 'text' ? tidyAnswers(stripLeadingCommentary(fix.content[0].text.trim()).statement) : ''
      const outBlock = splitAnswers(out, 1) ?? (out ? [out] : null)
      const candidate = outBlock?.[0]
      if (candidate) {
        const stillMissing = verifyCriteriaV3(candidate, q.requirements, []).filter(c => !c.found).length
        const [, candBody] = splitHeading(candidate)
        const better =
          stillMissing < missing.length ||
          (stillMissing === 0 && ((noScene && hasScene(candBody)) || (tooThin && answerWords(candBody) > bodyWords * 1.25) || (claimSentences.length > 0 && !claimSentences.some(c => candBody.includes(c)))))
        if (better && stillMissing <= missing.length) return candidate.replace(/^\W*Question\s+\d+[^\n]*/i, questionHeading(q))
      }
    } catch (err) {
      console.warn('V3_QUESTIONS_REPAIR failed (non-fatal):', err instanceof Error ? err.message : err)
    }
    return answer
  }))

  // Hard limit: 150 words for a question with one requirement (the heading line does not count). Questions with two or more have none.
  const limited = await Promise.all(questions.map((q, i) => enforceAnswerLimit(repaired[i], q.requirements, model, answerLimitFor(q.requirements.length))))
  return limited.join('\n\n')
}

const answerWords = (t: string) => t.split(/\s+/).filter(Boolean).length
const splitHeading = (answer: string): [string, string] => {
  const m = answer.match(/^\W*Question\s+\d+[^\n]*\n?/i)
  return m ? [m[0].trimEnd(), answer.slice(m[0].length).trim()] : ['', answer.trim()]
}

// Cuts a body back to whole sentences that fit the limit.
export function cutToWordLimit(body: string, limit: number): string {
  if (answerWords(body) <= limit) return body
  const paras = body.split(/\n\s*\n/)
  const kept: string[] = []
  let used = 0
  for (const para of paras) {
    const sentences = para.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [para]
    const keptSentences: string[] = []
    for (const sent of sentences) {
      const n = answerWords(sent)
      if (used + n > limit) break
      keptSentences.push(sent.trim())
      used += n
    }
    if (keptSentences.length) kept.push(keptSentences.join(' '))
    if (keptSentences.length < sentences.length) break
  }
  return kept.join('\n\n') || body.split(/\s+/).slice(0, limit).join(' ')
}

const limitFor = (q: { requirements: string[] }) => answerLimitFor(q.requirements.length)

async function enforceAnswerLimit(answer: string, requirements: string[], model: string, limit: number | null): Promise<string> {
  if (limit === null) return answer
  const [heading, body] = splitHeading(answer)
  if (answerWords(body) <= limit) return answer
  let shortened = body
  try {
    const msg = await anthropic.messages.create({
      model: /haiku/i.test(model) ? model : 'claude-haiku-4-5-20251001',
      max_tokens: limit * 3,
      temperature: 0.4,
      system: QUESTION_SHORTEN_SYSTEM,
      ...FAST_STEP,
      messages: [{ role: 'user', content: questionShortenUser(limit, requirements, `${heading}\n${body}`) }],
    } as MessageCreateParamsNonStreaming, { timeout: 40000 })
    const out = msg.content[0]?.type === 'text' ? tidyAnswers(stripLeadingCommentary(msg.content[0].text.trim()).statement) : ''
    const [, newBody] = splitHeading(out)
    if (newBody && answerWords(newBody) < answerWords(body)) shortened = newBody
  } catch (err) {
    console.warn('V3_QUESTIONS_SHORTEN failed (non-fatal):', err instanceof Error ? err.message : err)
  }
  const final = cutToWordLimit(shortened, limit)
  return heading ? `${heading}\n${final}` : final
}

// A duty is a full sentence. Drop heading lines such as "(Victory Medical Centre):" and strip
// any bracketed employer tag from the front of a duty.
export function cleanDuties(list: string[], minWords = 12): string[] {
  return list
    .map(d => d.trim().replace(/^\(\s*[^)]{2,100}\)\s*:?\s*/, '').replace(/^\*+|\*+$/g, '').trim())
    .filter(d => d.split(/\s+/).filter(Boolean).length >= minWords && !/:\s*$/.test(d))
}

// Safety net: the duties list normally comes with the writer's notes, but if the notes are
// missing or cut short the applicant must still get their list.
async function generatePreviousRoleDuties(client: Client, jobData: ScrapeResult, model: string, previousRole?: { title?: string; speciality?: string }): Promise<string[]> {
  const msg = await anthropic.messages.create({
    model,
    max_tokens: 1800,
    temperature: 0.5,
    system: DUTIES_SYSTEM,
    messages: [{
      role: 'user',
      content: dutiesUser({ jobTitle: jobData.jobTitle, organisation: jobData.organisation, previousTitle: previousRole?.title || jobData.jobTitle, speciality: previousRole?.speciality, candidateBlock: candidateBlockForQuestions(client) }),
    }],
  } as MessageCreateParamsNonStreaming, { timeout: 60000 })
  const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
  const json = text.match(/\{[\s\S]*\}/)
  if (!json) return []
  try {
    const parsed = JSON.parse(json[0])
    return (Array.isArray(parsed.duties) ? parsed.duties : [])
      .filter((d: unknown): d is string => typeof d === 'string' && d.trim().length > 0)
      .map((d: string) => tidyAnswers(d))
      .slice(0, 8)
  } catch { return [] }
}

// The previous workplace must carry the job title typed in for this application. If the
// writer left it out or changed it, fix the paragraphs that describe that workplace.
// A scene with no measurement and no named tool reads as a claim. Add the ordinary measurements, tools and
// equipment of the job, never a procedure that needs training unless the profile or a confirmed duty lists it.
async function addSpecifics(
  statement: string,
  jobData: ScrapeResult,
  allowedText: string,
  model: string
): Promise<string> {
  const paragraphs = statement.split(/\n\n+/)
  const lacking = findParagraphsLackingSpecifics(paragraphs).slice(0, 3)
  if (lacking.length === 0) return statement
  console.log(`V3_SPECIFICS paragraphs without measurements or tools: ${lacking.length}`)

  const context = detectJobContext(jobData)
  try {
    const msg = await anthropic.messages.create({
      model,
      max_tokens: 1800,
      temperature: 0.4,
      system: SPECIFICS_SYSTEM,
    ...FAST_STEP,
      messages: [{
        role: 'user',
        content: specificsUser({ jobTitle: jobData.jobTitle, organisation: jobData.organisation, patientGroup: context.patientGroup, allowedText: allowedText.slice(0, 3000), paragraphs: lacking.map(i => `[${i + 1}] ${paragraphs[i]}`).join('\n\n') }),
      }],
    } as MessageCreateParamsNonStreaming, { timeout: 60000 })
    const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
    const json = text.match(/\{[\s\S]*\}/)
    const edits: Array<{ paragraph?: number; text?: string }> = json ? (JSON.parse(json[0]).edits ?? []) : []
    const next = [...paragraphs]
    for (const e of edits) {
      const i = (e.paragraph ?? 0) - 1
      const t = cleanPunctuation(tidyAnswers(e.text ?? ''))
      if (!lacking.includes(i) || !t) continue
      const ratio = t.length / Math.max(1, paragraphs[i].length)
      if (ratio < 0.8 || ratio > 1.35) continue
      next[i] = t
    }
    return next.join('\n\n')
  } catch (err) {
    console.warn('V3_SPECIFICS failed (non-fatal):', err instanceof Error ? err.message : err)
    return statement
  }
}

// When every body paragraph is about the same length the statement reads as machine-made. Cut the two
// longest paragraphs down, using the existing trim (it only removes words, it never adds facts).
async function varyParagraphLengths(statement: string, essential: string[], desirable: string[]): Promise<string> {
  const paragraphs = statement.split(/\n\n+/)
  const content = paragraphs.map((p, i) => ({ p, i })).filter(x => !isHeadingParagraph(x.p))
  // skip the opening and the final paragraph (motivation and closing)
  const body = content.slice(1, -1)
  const lengths = body.map(x => x.p.trim().split(/\s+/).filter(Boolean).length)
  if (!isUniformLength(lengths)) return statement

  // Only a paragraph well over the 60 to 130 word range is worth shortening, and never below 70 words.
  const longest = [...body].filter(x => x.p.trim().split(/\s+/).filter(Boolean).length > 105).sort((a, b) => b.p.length - a.p.length).slice(0, 2)
  if (longest.length === 0) return statement
  console.log(`V3_RHYTHM uniform body lengths ${lengths.join(',')}: shortening ${longest.length} paragraphs`)
  const next = [...paragraphs]
  await Promise.all(longest.map(async ({ p, i }) => {
    const words = p.trim().split(/\s+/).filter(Boolean).length
    const target = Math.max(70, Math.round(words * 0.78))
    try {
      const shorter = await rewriteParagraphToLimit(p, target, findCriterionPhrasesInParagraph(p, essential, desirable))
      const w = shorter.trim().split(/\s+/).filter(Boolean).length
      if (w >= 30 && w <= target * 1.2) next[i] = shorter
    } catch { /* keep the original paragraph */ }
  }))
  return next.join('\n\n')
}

// A Style 1 statement groups its scenes under headings from the person specification wording. If the writer left most
// of them out, one quick edit adds them. Headings only: no paragraph is changed.
export async function ensureHeadings(statement: string, criteria: string[], model: string): Promise<string> {
  if (countHeadings(statement) >= 3) return statement
  const paragraphs = statement.split(/\n\n+/)
  const msg = await anthropic.messages.create({
    model,
    max_tokens: 700,
    temperature: 0.2,
    system: HEADINGS_SYSTEM,
    ...FAST_STEP,
    messages: [{ role: 'user', content: headingsUser({ criteria: criteria.slice(0, 30), paragraphs: paragraphs.map((p, i) => `[${i + 1}] ${p.split(/\s+/).slice(0, 28).join(' ')}...`).join('\n\n') }) }],
  } as MessageCreateParamsNonStreaming, { timeout: 45000 })
  const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
  const json = text.match(/\{[\s\S]*\}/)
  const heads: Array<{ before_paragraph?: number; text?: string }> = json ? (JSON.parse(json[0]).headings ?? []) : []
  const insert = new Map<number, string>()
  for (const h of heads) {
    const i = (h.before_paragraph ?? 0) - 1
    const t = String(h.text ?? '').trim().replace(/[.:;!?]+$/, '')
    const words = t.split(/\s+/).length
    if (i < 1 || i >= paragraphs.length || words < 2 || words > 12 || isHeadingParagraph(paragraphs[i])) continue
    insert.set(i, t)
  }
  if (insert.size < 3) return statement
  return paragraphs.flatMap((p, i) => (insert.has(i) ? [insert.get(i) as string, p] : [p])).join('\n\n')
}

// Too many figures make a statement read like a lab report. When there are more than 14, the most figure-heavy
// paragraphs are rewritten to keep one figure each.
export async function reduceFigures(statement: string, model: string): Promise<string> {
  const paragraphsForCount = statement.split(/\n\n+/)
  const anyHeavy = paragraphsForCount.some(p => !isHeadingParagraph(p) && countFigures(p) >= 4)
  if (countFigures(statement) <= 12 && !anyHeavy) return statement
  const paragraphs = paragraphsForCount
  const heavy = paragraphs
    .map((p, i) => ({ i, n: isHeadingParagraph(p) ? 0 : countFigures(p) }))
    .filter(x => x.n >= 3)
    .sort((a, b) => b.n - a.n)
    .slice(0, 4)
  if (heavy.length === 0) return statement
  console.warn(`V3_FIGURES total=${countFigures(statement)} rewriting=${heavy.length}`)
  const indexes = heavy.map(h => h.i)
  const msg = await anthropic.messages.create({
    model,
    max_tokens: 1800,
    temperature: 0.3,
    system: FIGURES_SYSTEM,
    ...FAST_STEP,
    messages: [{ role: 'user', content: figuresUser({ paragraphs: indexes.map(i => `[${i + 1}] ${paragraphs[i]}`).join('\n\n') }) }],
  } as MessageCreateParamsNonStreaming, { timeout: 60000 })
  const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
  const json = text.match(/\{[\s\S]*\}/)
  const edits: Array<{ paragraph?: number; text?: string }> = json ? (JSON.parse(json[0]).edits ?? []) : []
  const next = [...paragraphs]
  for (const e of edits) {
    const i = (e.paragraph ?? 0) - 1
    const t = tidyAnswers(e.text ?? '')
    if (!indexes.includes(i) || !t) continue
    const ratio = t.length / Math.max(1, paragraphs[i].length)
    if (ratio < 0.7 || ratio > 1.3 || countFigures(t) >= countFigures(paragraphs[i])) continue
    next[i] = t
  }
  return next.join('\n\n')
}

// Education criteria must read exactly as the person specification words them. If any is missing word for word,
// one quick edit puts the exact wording in the paragraph that states the qualifications.
export async function ensureEducationWording(
  statement: string,
  client: Client,
  criteria: Array<{ wording: string; held: boolean }>,
  model: string
): Promise<string> {
  const missing = criteriaMissingExactWording(statement, criteria.map(c => c.wording))
  const todo = criteria.filter(c => missing.includes(c.wording))
  if (todo.length === 0) return statement
  console.warn(`V3_EDU_WORDING missing=${todo.length}`)
  const paragraphs = statement.split(/\n\n+/)
  const keyWords = /\b(GCSE|NVQ|diploma|degree|certificate|qualification|level\s*\d|training)\b/i
  let indexes = paragraphs.map((p, i) => (keyWords.test(p) && !isHeadingParagraph(p) ? i : -1)).filter(i => i >= 0).slice(0, 2)
  if (indexes.length === 0) indexes = [0]
  const msg = await anthropic.messages.create({
    model,
    max_tokens: 1500,
    temperature: 0.2,
    system: EDUCATION_WORDING_SYSTEM,
    ...FAST_STEP,
    messages: [{
      role: 'user',
      content: educationWordingUser({
        criteria: todo,
        qualifications: [client.qualifications, client.evidence_text].filter(Boolean).join('\n').slice(0, 3000),
        paragraphs: indexes.map(i => `[${i + 1}] ${paragraphs[i]}`).join('\n\n'),
      }),
    }],
  } as MessageCreateParamsNonStreaming, { timeout: 60000 })
  const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
  const json = text.match(/\{[\s\S]*\}/)
  const edits: Array<{ paragraph?: number; text?: string }> = json ? (JSON.parse(json[0]).edits ?? []) : []
  const next = [...paragraphs]
  for (const e of edits) {
    const i = (e.paragraph ?? 0) - 1
    const t = tidyAnswers(e.text ?? '')
    if (!indexes.includes(i) || !t) continue
    const ratio = t.length / Math.max(1, paragraphs[i].length)
    if (ratio < 0.7 || ratio > 1.5) continue
    next[i] = t
  }
  const fixed = next.join('\n\n')
  if (criteriaMissingExactWording(fixed, todo.map(c => c.wording)).length < todo.length) console.log('V3_EDU_WORDING_FIXED')
  return fixed
}

export async function ensurePreviousTitle(
  statement: string,
  client: Client,
  title: string | undefined,
  speciality: string | undefined,
  model: string
): Promise<string> {
  if (!title) return statement
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ')
  if (norm(statement).includes(norm(title))) return statement

  console.warn(`V3_PREV_TITLE_MISSING title="${title}"`)
  const paragraphs = statement.split(/\n\n+/)
  const match = (client.work_history ?? '').match(/previous[^:\n]*:\s*([^\n]+)/i)
  const employer = match ? match[1].split(/\s[–—-]\s|\s\(|,/)[0].trim() : ''
  let indexes = employer.length >= 4
    ? paragraphs.map((p, i) => (p.toLowerCase().includes(employer.toLowerCase()) ? i : -1)).filter(i => i >= 0)
    : []
  if (indexes.length === 0) {
    indexes = paragraphs.map((p, i) => ({ p, i })).filter(x => !isHeadingParagraph(x.p)).slice(0, 2).map(x => x.i)
  }
  indexes = indexes.slice(0, 3)
  if (indexes.length === 0) return statement

  try {
    const msg = await anthropic.messages.create({
      model,
      max_tokens: 1500,
      temperature: 0.3,
      system: PREVIOUS_TITLE_SYSTEM,
    ...FAST_STEP,
      messages: [{
        role: 'user',
        content: previousTitleUser({ employer, title, speciality, paragraphs: indexes.map(i => `[${i + 1}] ${paragraphs[i]}`).join('\n\n') }),
      }],
    } as MessageCreateParamsNonStreaming, { timeout: 60000 })
    const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
    const json = text.match(/\{[\s\S]*\}/)
    const edits: Array<{ paragraph?: number; text?: string }> = json ? (JSON.parse(json[0]).edits ?? []) : []
    const next = [...paragraphs]
    for (const e of edits) {
      const i = (e.paragraph ?? 0) - 1
      const t = tidyAnswers(e.text ?? '')
      if (!indexes.includes(i) || !t) continue
      const ratio = t.length / Math.max(1, paragraphs[i].length)
      if (ratio < 0.7 || ratio > 1.4) continue
      next[i] = t
    }
    const fixed = next.join('\n\n')
    if (norm(fixed).includes(norm(title))) {
      console.log('V3_PREV_TITLE_FIXED')
      return fixed
    }
    console.warn('V3_PREV_TITLE_STILL_MISSING after fix')
  } catch (err) {
    console.warn('V3_PREV_TITLE fix failed (non-fatal):', err instanceof Error ? err.message : err)
  }
  return statement
}

async function generateParallelV3(
  client: Client,
  jobData: ScrapeResult,
  options: {
    instructions?: string
    specificQuestions?: string
    rewriteInstruction?: string
    previousStatement?: string
    applicationMode?: ApplicationMode
    bodyPattern?: string
    openingTemplate?: '1' | '2' | '3' | '4' | '5'
    provider?: 'claude' | 'copilot'
    storyGateOverride?: boolean
    previousJobTitle?: string
    previousSpeciality?: string
    confirmedCriteria?: ConfirmedCriteria
    // When the request began, so slow steps before the writer (reading the advert) count against the time budget.
    startedAt?: number
  },
  style: '1' | '2'
): Promise<{
  statement: string
  previousRoleDuties: string[]
  currentRoleDuties: string[]
  analysis: StatementAnalysis | null
  promptRegion: PromptRegion
  rawStatement?: string
}> {
  const generationModel = process.env.GENERATION_MODEL || 'claude-sonnet-4-6'
  const appMode = options.applicationMode ?? 'full'

  const startedAt = options.startedAt ?? Date.now()
  // Optional steps are skipped once this much time has passed, so a slow writer never runs the request out of time.
  const timeIsShort = () => Date.now() - startedAt > 150_000
  console.log(`V3_START model=${generationModel} mode=${appMode} rawTextLen=${jobData.rawText?.length ?? 'null'}`)

  // ── Story check (warning only — never blocks generation) ───────────────────
  const storyFields = [
    client.q_difficult_situation,
    client.q_proudest_moment,
    client.q_colleagues_say,
    client.q_skills_equipment,
    client.q_why_trust,
    client.work_history,
    client.background,
  ].filter(Boolean)

  const totalStoryWords = storyFields.reduce((n, f) => n + countWordsV3(f ?? ''), 0)
  const storyWarning = totalStoryWords < 150
    ? `This candidate has little stored story detail (${totalStoryWords} words). The statement may be thin. Consider updating their profile.`
    : undefined

  if (storyWarning) {
    console.warn(`STORY_CHECK: ${storyWarning} (client ${client.id})`)
  }

  // ── Step 1: the criteria list + trust intel ─────────────────────────────────
  // This single list drives the generation prompt, the audit, the patch and the UI,
  // so the writer and the checker always number and word the criteria identically.
  // When the candidate has already ticked the checklist, that list is used as it stands.
  const confirmed = options.confirmedCriteria ?? null
  let essentialCriteria: string[]
  let desirableCriteria: string[]
  let criteriaMethods: Record<string, string>
  let trustValues: string[]
  let jobSummary: string
  let extractedTitle: string
  let extractedOrg: string
  let intelResult: Awaited<ReturnType<typeof fetchTrustIntel>> = null
  let confirmation: Record<string, { ticked: boolean; example?: string }> | undefined

  if (confirmed) {
    essentialCriteria = confirmed.essential.map(c => c.text)
    desirableCriteria = confirmed.desirable.map(c => c.text)
    criteriaMethods = {}
    confirmation = {}
    for (const c of [...confirmed.essential, ...confirmed.desirable]) {
      criteriaMethods[c.text] = c.method || 'A'
      confirmation[c.text] = { ticked: c.ticked, example: c.example }
    }
    trustValues = confirmed.trustValues ?? []
    jobSummary = confirmed.jobSummary ?? ''
    extractedTitle = confirmed.jobTitle ?? ''
    extractedOrg = confirmed.organisation ?? ''
    intelResult = jobData.organisation ? await fetchTrustIntel(jobData.organisation).catch(() => null) : null
    console.log(`V3_CONFIRMED ticked=${Object.values(confirmation).filter(v => v.ticked).length} of ${Object.keys(confirmation).length}`)
  } else {
    const [extracted, intel] = await Promise.all([
      extractCriteria(jobData.rawText, anthropic, generationModel),
      jobData.organisation ? fetchTrustIntel(jobData.organisation).catch(() => null) : Promise.resolve(null),
    ])
    essentialCriteria = extracted.essential
    desirableCriteria = extracted.desirable
    criteriaMethods = extracted.methods
    trustValues = extracted.trustValues
    jobSummary = extracted.jobSummary
    extractedTitle = extracted.jobTitle
    extractedOrg = extracted.organisation
    intelResult = intel
  }

  // Pasted adverts arrive without a title or organisation; take them from the advert text.
  if ((!jobData.jobTitle && extractedTitle) || (!jobData.organisation && extractedOrg)) {
    jobData = {
      ...jobData,
      jobTitle: jobData.jobTitle || extractedTitle,
      organisation: jobData.organisation || extractedOrg,
    }
  }

  const trustIntelText = intelResult ? formatTrustIntel(intelResult) : undefined

  const questionList = appMode !== 'full' && options.specificQuestions
    ? parseApplicationQuestions(options.specificQuestions)
    : []

  if (appMode === 'questions-only') {
    if (questionList.length === 0) throw new Error('Please add at least one question to answer.')
    const answers = await cleanNameFromStatementV3(
      await answerQuestionsV3(client, jobData, questionList, trustIntelText, trustValues, generationModel, options.instructions, undefined, { title: options.previousJobTitle, speciality: options.previousSpeciality }, options.confirmedCriteria),
      client.full_name
    )
    return {
      statement: answers,
      previousRoleDuties: [],
      currentRoleDuties: [],
      analysis: essentialCriteria.length > 0
        ? { jobSummary, essentialCriteria, desirableCriteria, criteriaMethods, candidateStrengths: [], potentialGaps: [], keyDuties: [], promptVersion: 'v3' }
        : null,
      promptRegion: 'england-wales',
      rawStatement: answers,
    }
  }

  // ── Step 2: generation ─────────────────────────────────────────────────────
  const v3UserPrompt = buildV3UserPrompt(
    client,
    jobData,
    essentialCriteria,
    desirableCriteria,
    { ...options, style },
    trustIntelText,
    { methods: criteriaMethods, trustValues, confirmation, duties: confirmed?.duties }
  )
  const v3SystemPrompt = getEnglandWalesV3Prompt()

  let previousRoleDuties: string[] = []
  let rawOutput: string

  if (options.provider === 'copilot') {
    rawOutput = await withRetry(() => callGPT4o(v3SystemPrompt, v3UserPrompt, 4000))
  } else {
    const statementMsg = await withRetry(() =>
      anthropic.messages.create({
        model: generationModel,
        max_tokens: 4096,
        temperature: 1.0,
        system: [{ type: 'text', text: v3SystemPrompt, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: v3UserPrompt }],
      } as MessageCreateParamsNonStreaming, { timeout: 180000 })
    )
    rawOutput = statementMsg.content[0]?.type === 'text' ? statementMsg.content[0].text.trim() : ''
    const u = statementMsg.usage
    console.log(`V3_GEN_USAGE in=${u.input_tokens} out=${u.output_tokens} cache_read=${u.cache_read_input_tokens ?? 0} stop=${statementMsg.stop_reason}`)
  }

  const analysis: StatementAnalysis | null = essentialCriteria.length > 0
    ? {
        jobSummary,
        essentialCriteria,
        desirableCriteria,
        criteriaMethods,
        candidateStrengths: [],
        potentialGaps: [],
        keyDuties: [],
      }
    : null

  // ── Parse ===NOTES=== ──────────────────────────────────────────────────────
  const splitWriterOutput = (raw: string) => {
    const m = raw.match(/={3}\s*NOTES\s*={3}/i)
    const idx = m ? raw.indexOf(m[0]) : -1
    const body = idx >= 0 ? raw.slice(0, idx).trim() : raw.trim()
    const notes = idx >= 0 ? raw.slice(idx + (m?.[0].length ?? 11)).trim() : ''
    const cleaned = stripLeadingCommentary(body)
    if (cleaned.removed) console.warn(`V3_PREAMBLE_STRIPPED chars=${cleaned.removed.length}`)
    // Some models (Mistral) do not follow the exact layout. Never throw a whole reply away for it:
    // drop only lines that are plainly a label or a lead-in and keep the rest.
    let statementText = cleaned.statement
    if (!statementText.trim() && body.trim()) {
      statementText = body
        .split(/\n\s*\n/)
        .filter(p => !/^\W*(?:here(?:'s| is| are)\b|below is\b|statement\s*:?\W*$|supporting statement\W*$)/i.test(p.trim()))
        .join('\n\n')
        .trim()
      console.warn(`V3_EMPTY_AFTER_STRIP using fallback, words=${countWordsV3(statementText)} head=${JSON.stringify(body.slice(0, 160))}`)
    }
    return {
      statement: statementText,
      notesText: cleaned.removed ? `WRITER COMMENTARY (removed from the statement, admin only):\n${cleaned.removed}\n\n${notes}` : notes,
    }
  }

  let rawStatementFull = rawOutput
  let { statement, notesText } = splitWriterOutput(rawOutput)

  // If the reply was only remarks, or far too short to be a statement, ask once more
  // with a plain reminder rather than showing the applicant anything unusable.
  if (options.provider !== 'copilot' && countWordsV3(statement) < 400) {
    console.warn(`V3_RETRY reply had ${countWordsV3(statement)} statement words`)
    const retryMsg = await withRetry(() =>
      anthropic.messages.create({
        model: generationModel,
        max_tokens: 4096,
        temperature: 1.0,
        system: [{ type: 'text', text: v3SystemPrompt, cache_control: { type: 'ephemeral' } }],
        messages: [{
          role: 'user',
          content: `${v3UserPrompt}${OUTPUT_REMINDER}`,
        }],
      } as MessageCreateParamsNonStreaming, { timeout: 180000 })
    )
    const retryRaw = retryMsg.content[0]?.type === 'text' ? retryMsg.content[0].text.trim() : ''
    const retried = splitWriterOutput(retryRaw)
    if (countWordsV3(retried.statement) > countWordsV3(statement)) {
      rawStatementFull = retryRaw
      statement = retried.statement
      notesText = retried.notesText
    }
  }

  // A short statement means thin examples, and a form-like one has stray one-line paragraphs. Fix both once,
  // from the candidate's own details. This runs after the first word filter, so the words that filter removes
  // are already counted, and the second filter pass checks whatever this adds.
  const expandIfNeeded = async (allowedFor: string) => {
    const target = targetWordsFor(confirmation ? Object.values(confirmation).filter(v => v.ticked).length : null)
    const wc = countWordsV3(statement)
    const shortParas = findShortParagraphs(statement).length
    const tooShort = wc >= 300 && wc < Math.round(target * 0.9)
    const confirmedDutyTexts = (confirmed?.duties ?? []).filter(d => d.done).map(d => d.text)
    const missingDuties = () => uncoveredDuties(statement, confirmedDutyTexts)
    const dutiesGap = missingDuties().length >= 2 && wc <= 1280
    if (options.provider === 'copilot' || timeIsShort() || !(tooShort || shortParas > 0 || dutiesGap)) return
    console.warn(`V3_EXPAND statement is ${wc} words, target ${target}, short paragraphs ${shortParas}, duties not shown ${missingDuties().length}`)
    if (tooShort || shortParas > 0) try {
      const msg = await withRetry(() =>
        anthropic.messages.create({
          model: generationModel,
          max_tokens: 4096,
          temperature: 0.8,
          system: EXPAND_SYSTEM,
          messages: [{ role: 'user', content: expandUser({ words: wc, target, allowedText: allowedFor, statement }) }],
        } as MessageCreateParamsNonStreaming, { timeout: 180000 })
      )
      const out = msg.content[0]?.type === 'text' ? splitWriterOutput(msg.content[0].text.trim()).statement : ''
      const owc = countWordsV3(out)
      const better = (tooShort && owc > wc + 60) || (!tooShort && findShortParagraphs(out).length < shortParas)
      if (better && owc <= 1400) statement = out
      else console.warn(`V3_EXPAND ignored: result ${owc} words`)
    } catch (err) {
      console.warn('V3_EXPAND failed (non-fatal):', err instanceof Error ? err.message : err)
    }
    // Models often only polish when asked to lengthen. If it is still well short, write a whole new scenario instead.
    for (let round = 0; round < 2; round++) {
      const nowWc = countWordsV3(statement)
      const gap = missingDuties()
      const tickedNow = [...essentialCriteria, ...desirableCriteria].filter(c => !confirmation || confirmation[c]?.ticked).filter(c => !isEducationCriterion(c))
      const critGap = uncoveredCriteria(statement, tickedNow)
      const wantMore = (nowWc >= Math.round(target * 0.9) && !(gap.length >= 2 && nowWc <= 1280) && !(critGap.length >= 1 && nowWc <= 1335))
      if (wantMore || timeIsShort()) break
      try {
        const ticked = [...essentialCriteria, ...desirableCriteria].filter(c => !confirmation || confirmation[c]?.ticked).filter(c => !isEducationCriterion(c))
        const paras = statement.split(/\n\n+/)
        const msg = await withRetry(() =>
          anthropic.messages.create({
            model: generationModel,
            max_tokens: 900,
            temperature: 0.8,
            system: SCENARIO_SYSTEM,
            messages: [{ role: 'user', content: scenarioUser({ words: nowWc, target, criteria: ticked.slice(0, 20), allowedText: allowedFor, statement, existing: paras.slice(1, -1).map(x => x.split(/\s+/).slice(0, 22).join(' ')), jobText: (jobData.rawText ?? '').slice(0, 3500), duties: gap.slice(0, 6), missingCriteria: critGap.slice(0, 6), room: 1400 - nowWc, settingNote: 'Keep the scene in a setting this candidate has really worked in, and the tools to that setting.' }) }],
          } as MessageCreateParamsNonStreaming, { timeout: 90000 })
        )
        const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
        const json = text.match(/\{[\s\S]*\}/)
        const para = json ? tidyAnswers(String(JSON.parse(json[0]).paragraph ?? '')) : ''
        const pw = countWordsV3(para)
        if (pw < 45 || pw > 160 || nowWc + pw > 1400) { console.warn(`V3_SCENARIO ignored: ${pw} words`); break }
        // Goes before the final paragraph (motivation and closing), which ends the statement.
        let last = paras.length - 1
        while (last > 1 && /^thank you\.?$/i.test(paras[last].trim())) last--
        const at = Math.max(1, last)
        statement = [...paras.slice(0, at), para, ...paras.slice(at)].join('\n\n')
        console.log(`V3_SCENARIO added ${pw} words (statement now ${countWordsV3(statement)})`)
      } catch (err) {
        console.warn('V3_SCENARIO failed (non-fatal):', err instanceof Error ? err.message : err)
        break
      }
    }
  }

  const parsedNotes = parseNotesSection(notesText)
  const hasTitleMismatch = parsedNotes.titleCheck?.toLowerCase().includes('mismatch') ?? false

  // Use duties from the V3 generation output; fall back to analysis-extracted duties
  if (parsedNotes.previousRoleDuties.length > 0) {
    previousRoleDuties = cleanDuties(parsedNotes.previousRoleDuties)
  }
  // The duties list normally comes with the writer's notes. Some models leave the notes out, so when fewer than 5
  // came back the list is written separately, in parallel with the polishing steps, with one second attempt.
  let dutiesFallback: Promise<string[]> | null = null
  if (previousRoleDuties.length < 5) {
    console.warn(`V3_DUTIES_FALLBACK notes gave ${previousRoleDuties.length} duties; generating the list separately`)
    dutiesFallback = (async () => {
      let best: string[] = []
      for (let attempt = 0; attempt < 2 && best.length < 5; attempt++) {
        try {
          const generated = await generatePreviousRoleDuties(client, jobData, generationModel, { title: options.previousJobTitle, speciality: options.previousSpeciality })
          const cleaned = cleanDuties(generated, attempt === 0 ? 12 : 8).slice(0, 7)
          if (cleaned.length > best.length) best = cleaned
        } catch (err) {
          console.warn(`V3_DUTIES_FALLBACK attempt ${attempt + 1} failed:`, err instanceof Error ? err.message : err)
        }
      }
      return best
    })()
  }

  // ── Basic cleaning ─────────────────────────────────────────────────────────
  statement = statement
    // Strip divider-only lines (---, ___, ***, ===) BEFORE em-dash replacement
    // to prevent "--" → ", " turning "---" into ", -"
    .replace(/^[ \t]*[\-_*=]{2,}[ \t]*$/gm, '')
    // Number ranges keep their meaning: "2019–2021" → "2019 to 2021"
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')
    .replace(/ — /g, ', ')
    .replace(/—/g, ', ')
    .replace(/ – /g, ', ')
    .replace(/–/g, ', ')
    .replace(/ -- /g, ', ')
    .replace(/--/g, ', ')
    .replace(/\*\*/g, '')
    .replace(/^(Story|Scenario)\s*\d*\s*:\s*/gim, '')
    .replace(/\s*\([ED]\d+(?:[,;]\s*[ED]\d+)*\)/g, '')
  if (!statement) throw new Error(`V3 generation returned empty statement (the AI sent back ${countWordsV3(rawStatementFull)} words${rawStatementFull.trim() ? `, starting: "${rawStatementFull.trim().slice(0, 120).replace(/\s+/g, ' ')}"` : ' of text. The reply was blank'})`)

  // ── Paragraph-level word limit enforcement ────────────────────────────────
  statement = await softStep('trim', statement, () => trimStatementV3(statement, essentialCriteria, desirableCriteria))

  // What the candidate's own profile, ticked criteria and confirmed duties allow the statement to name.
  const allowedText = [
    client.work_history, client.qualifications, client.skills, client.background, client.special_instructions,
    client.q_difficult_situation, client.q_proudest_moment, client.q_colleagues_say, client.q_skills_equipment,
    ...(confirmed
      ? [
          ...[...confirmed.essential, ...confirmed.desirable].filter(x => x.ticked).map(x => `${x.text} ${x.example ?? ''}`),
          ...(confirmed.duties ?? []).filter(d => d.done).map(d => d.text),
        ]
      : []),
    options.instructions,
  ].filter(Boolean).join('\n')

  // ── Measurements, tools and equipment ─────────────────────────────────────
  if (!timeIsShort()) statement = await softStep('specifics', statement, () => addSpecifics(statement, jobData, allowedText, generationModel))
  else console.warn('V3_STEP_SKIPPED specifics (time)')

  // ── V3 flag-mode word filter ───────────────────────────────────────────────
  const preFilterStatement = statement
  try {
    let dbRows: Array<{ word: string; replacement: string; enabled: boolean }> = []
    try {
      const { data } = await supabaseAdmin.from('banned_words').select('word, replacement, enabled')
      dbRows = (data ?? []) as Array<{ word: string; replacement: string; enabled: boolean }>
    } catch { /* non-critical */ }
    const filterCtx = {
      children: detectJobContext(jobData).children,
      allowedText,
      qualifications: (client.qualifications ?? '').split(/[\n,;]/).map(q => q.trim()).filter(Boolean),
    }
    statement = await applyV3WordFilter(statement, essentialCriteria, desirableCriteria, dbRows, filterCtx)
    await expandIfNeeded(allowedText)
    // A second pass catches anything the first rewrite left or introduced; it costs nothing when nothing is flagged.
    if (!timeIsShort()) statement = await applyV3WordFilter(statement, essentialCriteria, desirableCriteria, dbRows, filterCtx)
  } catch (err) {
    console.warn('V3 word filter failed (non-fatal):', err)
  }

  // Second trim pass if filter changed word count significantly
  const filterChangedWords = Math.abs(countWordsV3(statement) - countWordsV3(preFilterStatement)) > 5
  if (filterChangedWords) {
    statement = await softStep('trim2', statement, () => trimStatementV3(statement, essentialCriteria, desirableCriteria))
  }

  // ── Name / placeholder check ───────────────────────────────────────────────
  statement = await softStep('vary', statement, () => varyParagraphLengths(statement, essentialCriteria, desirableCriteria))
  statement = await cleanNameFromStatementV3(statement, client.full_name)
  if (!timeIsShort()) statement = await softStep('figures', statement, () => reduceFigures(statement, generationModel))
  if (style === '1' && !timeIsShort()) statement = await softStep('headings', statement, () => ensureHeadings(statement, [...essentialCriteria, ...desirableCriteria].filter(c => !confirmation || confirmation[c]?.ticked).filter(c => !isEducationCriterion(c)), generationModel))
  statement = await softStep('education-wording', statement, () => ensureEducationWording(
    statement, client,
    [...essentialCriteria, ...desirableCriteria].filter(isEducationCriterion).map(c => ({ wording: c, held: !confirmation || confirmation[c]?.ticked === true })),
    generationModel
  ))
  statement = await softStep('previous-title', statement, () => ensurePreviousTitle(statement, client, options.previousJobTitle, options.previousSpeciality, generationModel))
  statement = cleanPunctuation(statement, [...essentialCriteria, ...desirableCriteria].filter(isEducationCriterion))

  statement = fixKnownSpellings(statement)

  // Fix joined sentences produced by cleanup steps (e.g. "disorders.I am", "policy.These")
  // Only insert space when a real word start follows punctuation — capital+lowercase or "I "
  statement = statement
    .replace(/([.!?])([A-Z][a-z])/g, '$1 $2')
    .replace(/([.!?])(I[ \n])/g, '$1 $2')

  // Final defensive strip — ensure NOTES never leak into the returned statement
  statement = stripNotesSection(statement)
  statement = ensureThankYou(statement)

  if (appMode === 'statement-questions' && questionList.length > 0) {
    const answers = await cleanNameFromStatementV3(
      await answerQuestionsV3(client, jobData, questionList, trustIntelText, trustValues, generationModel, options.instructions, statement, { title: options.previousJobTitle, speciality: options.previousSpeciality }, options.confirmedCriteria),
      client.full_name
    )
    statement = `${statement}\n\nApplication Questions\n\n${answers}`
  }

  if (dutiesFallback) {
    const got = await dutiesFallback
    if (got.length > previousRoleDuties.length) previousRoleDuties = got
  }
  { const r = aiTellReport(statement); console.log(`V3_AI_CHECK semicolons=${r.semicolons} contractions=${r.contractions} longSentences=${r.longSentences} longest=${r.longest} avgWords=${r.avgWords}`) }
  console.log(`V3_DUTIES count=${previousRoleDuties.length} source=${dutiesFallback ? 'fallback' : 'notes'}`)

  // Final word count log — warn if over limit but never fail generation for a small overage
  const finalWc = countWordsV3(statement)
  if (finalWc > 1400) {
    console.warn(`V3_WORD_LIMIT: statement is ${finalWc} words after all trim attempts — pipeline will trim further`)
  }

  console.log(`V3 GEN region=england-wales mode=${appMode} provider=${options.provider || 'claude'} wc=${countWordsV3(statement)} titleMismatch=${hasTitleMismatch}`)

  return {
    statement,
    previousRoleDuties,
    currentRoleDuties: [],
    analysis: analysis ? {
      ...analysis,
      notes: notesText,
      potentialGaps: parsedNotes.gaps,
      notesParsed: parsedNotes,
      hasTitleMismatch,
      promptVersion: 'v3',
    } : null,
    promptRegion: 'england-wales',
    rawStatement: rawStatementFull,
  }
}

// ── V2 system prompt builder ───────────────────────────────────────────────────

async function buildSystemPrompt(region: PromptRegion, style: '1' | '2'): Promise<string> {
  // Step 1: resolve base prompt (Supabase custom → code default)
  let base = ''

  const supabaseRegion = (region === 'scotland') ? 'scotland'
    : (region === 'england-wales' || region === 'generic' || region === 'civil-service') ? 'england-wales'
    : null

  if (supabaseRegion) {
    try {
      const { data } = await supabaseAdmin.from('prompts').select('content').eq('region', supabaseRegion).maybeSingle()
      if (data?.content) base = data.content
    } catch { /* table may not exist yet */ }
  }

  if (!base) {
    if (region === 'scotland') {
      base = getScotlandPrompt(style)
    } else if (region === 'england-wales') {
      try {
        const v2Prompt = fs.readFileSync(path.join(process.cwd(), 'nhs_supporting_statement_master_prompt_v2_9.md'), 'utf-8')
        if (v2Prompt.trim()) base = v2Prompt
      } catch { /* file not present */ }
      if (!base) base = getEnglandWalesPrompt(style)
    } else {
      const styleNote = style === '2'
        ? '\n- Write in continuous flowing prose with NO subheadings or bold section headers anywhere'
        : '\n- Use bold subheadings. Group 3-4 related criteria per subheading. The subheading must name every criterion it covers using person spec wording. Every criterion in the subheading must be explicitly evidenced in the paragraph. Every criterion from the person spec must be assigned to exactly one section — no criterion may be skipped. Plan all subheadings and confirm 100% coverage before writing.'
      base = `You are an expert UK job application writer. Write a compelling supporting statement for this NHS or public sector role.
- Address every essential criterion from the person specification
- Use NHS language and terminology
- Write 800-1,200 words
- NEVER use em dashes (—). Use a comma instead
- Never fabricate experience${styleNote}

OPENING PARAGRAPH (ONE paragraph only, maximum 80 words):
Lead sentence 1 with the previous role title — the candidate's previous role matches the vacancy, so the recruiter must immediately see "this person has done this job before". Open with "As an experienced [EXACT vacancy title]" or "[X] years as [EXACT vacancy title]". NEVER open with "I am applying for...".
Cover all four in one tight paragraph, then begin criteria immediately in paragraph 2:
1. PREVIOUS ROLE + EXPERIENCE (sentence 1): role title + years + 2-3 specific conditions/procedures from the JD
2. QUALIFICATIONS (sentence 2): one brief sentence — essential qualification from person spec + current role placement
3. WARD/DEPARTMENT over hospital name: reference the ward or department, not the hospital name
4. WHY THIS ORGANISATION: final sentence — one concrete specific from the job advert (not generic)

FIVE-SENTENCE PATTERN — use for every criterion paragraph:
1. "I meet this criterion through my role as [position], where I [scope of responsibility]."
2. "Specifically, in [clinical situation with enough detail the panel can picture it], I was responsible for [task]."
3. "I [specific action and decision], applying [relevant framework, guideline, or evidence base]."
4. "As a result, [quantified or qualitative outcome attributable to your action]." — MANDATORY
5. "On reflection, [what you learned or how you changed practice], which I will bring to this role by [specific application]."

NEVER: generic claims ("I am a strong team player"), vague outcomes ("which improved patient care"), or missing sentence 4 or 5.

EVIDENCE DENSITY RULES — every criterion paragraph:
Rule 1: No claim without a number, a name, or a measurable detail (specific figure, named tool/system, named protocol, or time marker).
Rule 2: Same density for every criterion — "team working" and "tact" must be as specific as numeracy. Every criterion is scored.
Rule 3: Pull real specifics from the candidate profile (exact system names, ward types, patient counts, equipment brands) before writing.
BANNED: "I have strong communication skills", "I am experienced in patient care", "I always document accurately", "I am good with IT systems".

FOUR CRITICAL FAILURES — check every paragraph before outputting:
1. QUALIFICATION WITHOUT SCENARIO: Never "I hold [qual] and apply its standards." Name one skill from that training, write the specific scenario where it was used, name the tool and the outcome. WRONG: "I hold the Care Certificate and apply its standards daily." RIGHT: "My Moving and Handling cert covered hoist operation, transfer belts, and slide sheets. When transferring a patient with a hip fracture (78kg) from bed to chair, I completed a manual handling risk assessment, selected a full-body sling, and used a 2-person technique — completed without incident, patient reported no pain."
2. DUTIES LISTED WITHOUT SCENARIO/WARD/FIGURE: Name the ward type, describe one specific instance, give an outcome figure. WRONG: "I carry out blood pressure, SpO2, and blood glucose monitoring." RIGHT: "On the 20-bed inpatient ward I complete observations for 6 patients every 4 hours. When a blood pressure of 88/54 fell below the 90-120 systolic threshold, I rechecked at 90/56 and escalated; the patient was reviewed within 10 minutes and recovered to 102/68 by the next round."
3. SBAR AS LABEL NOT CONTENT: Never "I used SBAR." Write the actual content. WRONG: "I escalated using SBAR format." RIGHT: "I escalated: Situation — 'SpO2 has dropped to 89% over 15 minutes.' Background — 'Admitted with chest infection 3 days ago, was 95% this morning.' Assessment — 'More breathless, RR increased to 24.' Recommendation — 'I think he needs review now.' The nurse attended within 3 minutes."
4. COMPETENCE BOUNDARY WITHOUT EXACT PROCEDURE: Name the exact procedure, where competency ended, and the supervision steps. WRONG: "When something fell outside my competency I escalated." RIGHT: "I was asked to assist with a NPWT wound dressing, outside my sign-off. I told the nurse, 'I have not been signed off on NPWT equipment.' She supervised me through 3 changes over 2 weeks, checking seal technique and canister pressure, before signing off my competency record."`
    }
  }

  // Step 2: inject managed paragraph openers override if the table has rows
  let openerOverride = ''
  try {
    const { data: openerRows } = await supabaseAdmin
      .from('paragraph_openers')
      .select('set_number, position, text')
      .eq('enabled', true)
      .order('set_number')
      .order('position')

    if (openerRows && openerRows.length > 0) {
      const set1 = openerRows.filter((r: { set_number: number }) => r.set_number === 1)
      const set2 = openerRows.filter((r: { set_number: number }) => r.set_number === 2)
      if (set1.length > 0 || set2.length > 0) {
        const s1 = set1.map((r: { text: string }, i: number) => `${i + 1}. ${r.text}`).join('\n')
        const s2 = set2.map((r: { text: string }, i: number) => `${i + 1}. ${r.text}`).join('\n')
        openerOverride = `\n\n## ADMIN OVERRIDE — PARAGRAPH OPENERS (AUTHORITATIVE LIST)\nThe following is the complete, authoritative list of permitted paragraph openers for this statement. Use ONLY openers from these sets. This list supersedes any opener list elsewhere in these instructions. Minimum variety rule: use at least 7 distinct openers across the full statement.\n\n**Set 1**\n${s1}\n\n**Set 2**\n${s2}`
      }
    }
  } catch { /* paragraph_openers table may not exist yet — no override */ }

  return base + openerOverride + ESSENTIAL_CRITERIA_OVERRIDE
}

// Smart truncation: take first 8,000 chars (JD intro + duties) + last 16,000 chars
// (person spec JDPS table is almost always at the END of NHS documents).
// Total = 24,000 chars — extra chars go to the end to capture full JDPS tables.
function buildRawText(rawText: string | null | undefined): string {
  if (!rawText) return ''
  if (rawText.length <= 24000) return rawText
  const start = rawText.slice(0, 8000)
  const end = rawText.slice(-16000)
  return (
    start +
    '\n\n[...middle section omitted to fit context; continuing from near end of document where the JDPS person specification table typically appears...]\n\n' +
    end
  )
}

function buildUserPrompt(
  client: Client,
  jobData: ScrapeResult,
  region: PromptRegion,
  options: {
    instructions?: string
    specificQuestions?: string
    rewriteInstruction?: string
    previousStatement?: string
    outputMode?: 'statement-only' | 'questions-only' | 'analysis-only' | 'full'
    applicationMode?: ApplicationMode
    openingFormatHint?: string
    yearsHint?: string
    bodyPattern?: string
    style?: '1' | '2'
    trustIntelText?: string
    extractedCriteria?: { essential: string[]; desirable: string[] }
  }
): string {
  const isScotland = region === 'scotland'
  const isRewrite = !!(options.rewriteInstruction && options.previousStatement)
  const outputMode = options.outputMode ?? 'full'
  const dutiesCount = '7'
  const rawText = buildRawText(jobData.rawText)

  const jobSection = `## JOB DETAILS
Title: ${jobData.jobTitle}
Organisation: ${jobData.organisation}

## FULL JOB DESCRIPTION AND PERSON SPECIFICATION
IMPORTANT: The person specification may appear at the END of this document — read the entire text carefully.
${rawText}${options.trustIntelText ? '\n\n' + options.trustIntelText : ''}`

  const intakeAnswers = [
    client.q_difficult_situation ? `Difficult situation handled: ${client.q_difficult_situation}` : '',
    client.q_why_trust ? `Why this trust/organisation: ${client.q_why_trust}` : '',
    client.q_colleagues_say ? `What colleagues say: ${client.q_colleagues_say}` : '',
    client.q_proudest_moment ? `Proudest professional moment: ${client.q_proudest_moment}` : '',
    client.q_skills_equipment ? `Specialist skills and equipment: ${client.q_skills_equipment}` : '',
  ].filter(Boolean).join('\n\n')

  const clientSection = `## CANDIDATE PROFILE
Work History:
${client.work_history ?? ''}

Qualifications (include GCSE/O-level grades exactly as listed):
${client.qualifications ?? ''}

Skills:
${client.skills ?? ''}

Background and Additional Information:
${client.background ?? ''}
${intakeAnswers ? `\n## CANDIDATE PERSONAL STORIES — USE THESE FOR AUTHENTIC DETAIL\nThe candidate has answered these questions in their own words. Draw on them to add specific, genuine detail to the statement — especially for evidence-based paragraphs, the "why this trust" section, and any question about personal qualities or working under pressure. Do NOT quote them verbatim; weave the content naturally into the statement.\n\n${intakeAnswers}` : ''}${client.special_instructions ? `\n## CANDIDATE PERSONALISATION — APPLY ALONGSIDE ALL OTHER RULES\nThese instructions give this specific candidate a unique voice and focus. Follow them to personalise tone, emphasis, and content. They do NOT override the writing rules above — they add individual character on top of them.\n${client.special_instructions}` : ''}${client.opening_style ? `\n\n## OPENING SENTENCE STYLE — MANDATORY\nUse this exact structure for the opening sentence/paragraph of the statement. Fill in the placeholders from the job advert and candidate profile. Do not deviate from this pattern.\n${client.opening_style}` : ''}${(() => { const v = isScotland && client.scotland_q2_variation ? getScotlandQ2Variation(client.scotland_q2_variation) : null; return v ? `\n\n## Q2 NHS SCOTLAND PRESET — MANDATORY\nThe paragraph below is pre-approved for this candidate's Q2 "why NHS Scotland" section. Follow these rules exactly:\n1. Use this text as the first paragraph of Question 2 — it replaces the NHS Scotland values paragraph entirely\n2. Lightly personalise it: replace generic phrases such as "my previous role", "current role", "previous healthcare role" with this candidate's actual job title and workplace from their profile. Replace "current role" references with their actual current role. Keep all key phrases, sentences, and the overall message intact.\n3. After this paragraph, write approximately 100 words on why this candidate specifically wants to work for NHS [Board] — name the Board, reference its specific services, geography, or strategic priorities from the job advert\n4. Then use the remaining Q2 word budget to address person specification criteria\n5. Total Q2 must not exceed 420 words\n\nPRESET TEXT (personalise as instructed above):\n${v.text}` : '' })()}`

  // --- analysis-only: extract criteria + duties ---
  if (outputMode === 'analysis-only') {
    if (isScotland) {
      return `${jobSection}

${clientSection}

## TASK
Extract EVERY essential and desirable criterion from the person specification.

NHS JDPS PERSON SPEC FORMAT WARNING:
The person spec is usually a TWO-COLUMN TABLE (Essential | Desirable). When extracted as plain text, the two columns INTERLEAVE — you will see essential and desirable items mixed together line by line. Read every line and classify it. The JDPS typically covers ALL of these sections — extract criteria from every section:
1. Education / Qualifications
2. Experience
3. Special Aptitude and Abilities / Computing / Admin skills
4. Disposition / Personal qualities
5. Physical Requirements / Abilities
6. Particular Requirements of the Post / Compliance

MINIMUM EXPECTATION: NHS JDPS documents contain 20-40 essential criteria. If you find fewer than 15, you have missed sections — re-read the ENTIRE document. Do not stop after finding 5-10 criteria.

Return ONLY a single valid JSON object - no text before or after:
{
  "previousRoleDuties": ["exactly ${dutiesCount} duties — see rules below"],
  "essentialCriteria": ["every essential criterion from the person spec — expect 20-40 items"],
  "desirableCriteria": ["desirable criteria if any"]
}

DUTIES RULES — produce exactly 7 highly specific, outcome-focused bullet points from the candidate's most recent/relevant previous role. Write in past tense. Retain real employer and NHS Trust names where they appear in the candidate profile — do not anonymise.

Each duty must:
- Begin with a strong past tense action verb (Delivered, Led, Coordinated, Implemented, Managed, Monitored, Escalated, Improved, Developed, Supported, Streamlined, etc.)
- Exceed 25 words — be specific, evidence-based and outcome-focused
- Clearly outline: the situation or context, the specific action taken, collaboration involved, governance or quality considerations where relevant, and measurable impact on patient care, service delivery, compliance, or organisational performance
- Mirror the exact task vocabulary and key phrases from the vacancy job description and person specification
- Demonstrate continuity with the target role — quality improvement, patient-centred delivery, MDT collaboration, safeguarding awareness, and quantifiable outcomes where credible

WRONG — too short, generic, no outcome:
"Supported service users in care planning."
"Maintained records using electronic systems."

CORRECT — specific, detailed, outcome-focused, past tense:
"Coordinated multidisciplinary care planning meetings for a caseload of 20+ patients with complex mental health needs, ensuring treatment plans were reviewed, updated, and communicated to all stakeholders within agreed governance timescales, contributing to a measurable reduction in unplanned admissions."
"Identified a recurring gap in medication administration documentation during a ward audit and escalated findings to the ward manager, resulting in a revised protocol adopted across the unit and a 30% improvement in compliance at the next internal review."

ADDITIONAL RULES:
- NEVER write the word "NHS" as a standalone description (e.g. not "NHS standards" generically — instead name the specific standard or framework)
- NEVER name UK-specific healthcare software by brand (SystmOne, Lorenzo, EMIS, RiO, TrakCare, Cerner, PARIS, Datix) — write "electronic patient record system", "clinical information system", or "medication management system"
- NEVER reference NHS pay bands (Band 3, Band 5, etc.)
- NEVER name specific UK training certificates as credentials (Oliver McGowan, NHS Care Certificate) — describe the competency demonstrated instead
- Previous role duties ONLY — do not describe the current or target role`
    }

    return `${jobSection}

${clientSection}

## TASK
Extract EVERY essential and desirable criterion from the person specification. Identify the Trust's named values from the job description.

NHS JDPS PERSON SPEC FORMAT WARNING:
The person spec is usually a TWO-COLUMN TABLE (Essential | Desirable). When extracted as plain text, the two columns INTERLEAVE — you will see essential and desirable items mixed together line by line. Read every line and classify it. The JDPS typically covers ALL of these sections — extract criteria from every section:
1. Education / Qualifications
2. Experience
3. Special Aptitude and Abilities / Computing / Admin skills
4. Disposition / Personal qualities
5. Physical Requirements / Abilities
6. Particular Requirements of the Post / Compliance

MINIMUM EXPECTATION: NHS JDPS documents contain 20-40 essential criteria. If you find fewer than 15, you have missed sections — re-read the ENTIRE document.

Return ONLY a single valid JSON object - no text before or after:
{
  "previousRoleDuties": ["exactly ${dutiesCount} duties — see rules below"],
  "enhancedPreviousTitle": "Senior or Lead + exact vacancy title",
  "jobSummary": "1-2 sentence role summary",
  "essentialCriteria": ["every essential criterion from the person spec — expect 20-40 items"],
  "desirableCriteria": ["desirable criteria if any"],
  "meetsAllEssential": true
}

DUTIES RULES — produce exactly 7 highly specific, outcome-focused bullet points from the candidate's most recent/relevant previous role. Write in past tense. Retain real employer and NHS Trust names where they appear in the candidate profile — do not anonymise.

Each duty must:
- Begin with a strong past tense action verb (Delivered, Led, Coordinated, Implemented, Managed, Monitored, Escalated, Improved, Developed, Supported, Streamlined, etc.)
- Exceed 25 words — be specific, evidence-based and outcome-focused
- Clearly outline: the situation or context, the specific action taken, collaboration involved, governance or quality considerations where relevant, and measurable impact on patient care, service delivery, compliance, or organisational performance
- Mirror the exact task vocabulary and key phrases from the vacancy job description and person specification
- Demonstrate continuity with the target role — quality improvement, patient-centred delivery, MDT collaboration, safeguarding awareness, and quantifiable outcomes where credible

WRONG — too short, generic, no outcome:
"Supported service users in care planning."
"Maintained records using electronic systems."

CORRECT — specific, detailed, outcome-focused, past tense:
"Coordinated multidisciplinary care planning meetings for a caseload of 20+ patients with complex mental health needs, ensuring treatment plans were reviewed, updated, and communicated to all stakeholders within agreed governance timescales, contributing to a measurable reduction in unplanned admissions."
"Identified a recurring gap in medication administration documentation during a ward audit and escalated findings to the ward manager, resulting in a revised protocol adopted across the unit and a 30% improvement in compliance at the next internal review."

ADDITIONAL RULES:
- NEVER write the word "NHS" as a standalone description (e.g. not "NHS standards" generically — instead name the specific standard or framework)
- NEVER name UK-specific healthcare software by brand (SystmOne, Lorenzo, EMIS, RiO, TrakCare, Cerner, PARIS, Datix) — write "electronic patient record system", "clinical information system", or "medication management system"
- NEVER reference NHS pay bands (Band 3, Band 5, etc.)
- NEVER name specific UK training certificates as credentials (Oliver McGowan, NHS Care Certificate) — describe the competency demonstrated instead
- Previous role duties ONLY — do not describe the current or target role
- essentialCriteria must list EVERY criterion from all sections of the JDPS table`
  }

  const specificQSection = options.specificQuestions
    ? `\n## SPECIFIC APPLICATION QUESTIONS\n${options.specificQuestions}`
    : ''
  const instructionsSection = options.instructions
    ? `\n## ADMINISTRATOR INSTRUCTIONS\n${options.instructions}`
    : ''
  const rewriteSection = isRewrite
    ? `\n## REWRITE INSTRUCTION\nRewrite the statement below following this instruction exactly: "${options.rewriteInstruction}"\n\nPREVIOUS STATEMENT:\n${options.previousStatement}`
    : ''

  // --- questions-only: answer each specific question with STAR evidence ---
  if (outputMode === 'questions-only') {
    return `${jobSection}

${clientSection}
${instructionsSection}

## TASK
Answer EVERY question listed below. Do NOT stop before the final question. Do NOT skip any question.

WORD BUDGET: every answer is 150 words at most (never more), aiming for 120 to 150.
Questions with multiple sub-points: address every sub-point briefly within that same 150-word limit.

FIVE-SENTENCE PATTERN — mandatory structure for EVERY answer — no exceptions:
Sentence 1: "I meet this criterion through my role as [position], where I [scope of responsibility]." — maps immediately to the question, never a vague opener
Sentence 2: "Specifically, in [clinical situation with enough detail the panel can picture it], I was responsible for [task]." — puts the panel inside real evidence
Sentence 3: "I [specific action and decision], applying [relevant framework, guideline, or evidence base from the JD or person spec]." — shows clinical reasoning, not just action
Sentence 4: "As a result, [quantified or qualitative outcome directly attributable to your action]." — MANDATORY, never omit, never vague
Sentence 5: "On reflection, [what you learned or how you changed practice], which I will bring to this role by [specific application in this post]." — links learning to THIS role

SCORING RULE (panel scores 0-3 per question):
- 0 = generic claim ("I have strong communication skills and work well in a team") — cannot be scored at all
- 1 = vague example, no outcome stated
- 2 = specific example, outcome named but not quantified
- 3 = all five sentences present + quantified outcome + reflection mapped to this role → THE ONLY ACCEPTABLE STANDARD

ADDITIONAL RULES:
- Evidence first: first sentence must place the reader in a specific situation, never a claim or announcement
- RESULT is MANDATORY: every answer must end with a concrete, attributable outcome — never "which improved patient care" without specifics
- NEVER use em dashes (—) — use a comma instead
- No banned words: "passionate", "hardworking", "highly motivated", "demonstrates", "utilises"

FORMAT:
Write each answer with a bold numbered heading: **Question 1: [question text]**, then the answer split across 2–3 short paragraphs (never one single block):
- Paragraph 1 (Sentences 1–2): context and specific situation
- Paragraph 2 (Sentences 3–4): action, reasoning, and outcome
- Paragraph 3 (Sentence 5 + any reflection): learning and how it applies to this role
Leave a blank line between paragraphs within each answer. Leave a blank line between each question answer.
No introduction, no preamble, no closing summary outside the individual answers.
Answer EVERY question before writing "Thank you." — "Thank you." goes only after the very last answer.

QUESTIONS TO ANSWER (answer ALL of them — do not stop early):
${options.specificQuestions || ''}`
  }

  // --- statement-only: full prose statement, plain text ---
  if (outputMode === 'statement-only') {
    const hasExtraQuestions = !!(options.specificQuestions && options.applicationMode === 'statement-questions')
    const yearsStr = options.yearsHint || 'over 2'
    const formatHintLine = options.openingFormatHint
      ? `MANDATORY OPENING TEMPLATE: Use Opening Template ${options.openingFormatHint} from the OPENING TEMPLATES section — the exact numbered sentence listed there. Replace every [X] placeholder with "${yearsStr}". NEVER write "several years", "many years", or "a number of years" — always use "${yearsStr} years".\n\n`
      : ''
    const patternLine = !options.bodyPattern
      ? ''
      : options.bodyPattern === '3'
      ? `MANDATORY TRUST LEAD STRUCTURE — override all default opening and criterion patterns:

PARAGRAPH 1 — WHY THIS ROLE (120-150 words):
Open with why you are applying for THIS specific role: the candidate's career goal, what draws them to this type of work, and a brief direct statement of how their background meets the key requirements. Use exact phrases from the job advert overview/introduction. Do NOT use the standard Pattern A/B/C/D formats for this opening.

PARAGRAPH 2 — WHY THIS TRUST (120-150 words — must be specific, never generic):
Write specifically about THIS trust. This paragraph must include ALL THREE of the following:
1. One specific recent achievement, award, investment, or initiative from the TRUST INTELLIGENCE block above (if present) or from the job advert itself — name it exactly as written, with any date or figure given. If no intel is available, reference a specific named service, ward, or patient group from the advert.
2. The trust's own named values (find them in the JD or trust section; if absent, use the six national NHS values by exact name).
3. EHR SYSTEM — VERBATIM MATCH ONLY: Scan the ENTIRE job description and person spec text for these exact system names: RiO, PKB (Patient Known Best), SystmOne, EMIS, Epic, Lorenzo, Cerner, Carenotes, Adastra, Careflow, JAC, Meditech, PARIS, Clinical Portal, iClip. ONLY name a system if that exact name appears verbatim in the JD text. NEVER guess, assume, or infer which system a trust uses from its name, geography, or type. CRITICAL — TrakCare is used exclusively in NHS Scotland: NEVER name it for any England or Wales role under any circumstances. If an exact system name appears verbatim in the JD: write "I am [experienced with / eager to develop proficiency in] [exact system name], which I understand [Trust] uses across its services." If NO system name is found in the JD text: write "I am committed to quickly learning [Trust]'s electronic patient record system to contribute from the earliest opportunity."
NEVER use generic phrases such as "commitment to excellent care", "values that match my own", or "reputation for outstanding service."

CRITERION PARAGRAPHS — TWO ESSENTIAL CRITERIA PER PARAGRAPH:
Work through ALL essential criteria first, addressing exactly two per paragraph using MINI-STARR format (situation, action, result, optional reflection). After all essential criteria are covered, address desirable criteria in the same way, two per paragraph. Never combine more than two criteria in one paragraph.

OMIT the 6 Cs paragraph entirely — do not write it.
OMIT a separate Trust Values paragraph — trust values are addressed in Paragraph 2 above.
End with the mandatory criteria summary paragraph, then the closing paragraph ("Thank you.").

`
      : `MANDATORY DEPTH STYLE: Use Depth Style ${options.bodyPattern} for ALL criterion paragraphs.\n\n`
    const scotlandStyleLine = isScotland
      ? options.style === '2'
        ? `MANDATORY STRUCTURE: Flowing prose — NO subheadings anywhere in Q1. Use linking phrases between paragraphs. Do NOT insert any bold labels or section headers.\n\n`
        : `MANDATORY STRUCTURE: Use the ATTRIBUTE SECTION headings from the person specification table as bold subheadings — e.g. **Education/Qualification/Training**, **Experience**, **Knowledge and Skills**, **Other** — using whatever category names actually appear in the document. Under each bold heading, address ALL criteria listed in that section using 2-3 paragraphs of STAR evidence. Every criterion from the person spec must be addressed under its correct section — no criterion may be skipped. Confirm 100% coverage before writing.\n\n`
      : region === 'england-wales'
      ? options.style === '2'
        ? `MANDATORY STRUCTURE: Flowing prose — NO subheadings anywhere in the statement. Use only transition phrases between paragraphs. Do NOT insert any bold labels or section headers.\n\n`
        : `MANDATORY STRUCTURE: Use the ATTRIBUTE SECTION headings from the person specification table as bold subheadings — e.g. **Education/Qualification/Training**, **Experience**, **Knowledge and Skills**, **Other** — using whatever category names actually appear in the document. Under each bold heading, address ALL criteria listed in that section in 2-3 paragraphs of STAR evidence. Every criterion from the person spec must be addressed under its correct section — no criterion may be skipped. Plan all section headings and confirm 100% coverage before writing a single word.\n\n`
      : options.style === '2'
        ? `MANDATORY STRUCTURE: Flowing prose — NO subheadings or bold section labels anywhere.\n\n`
        : `MANDATORY STRUCTURE: Use the ATTRIBUTE SECTION headings from the person specification table as bold subheadings — e.g. **Education/Qualification/Training**, **Experience**, **Knowledge and Skills**, **Other**. Under each heading, address ALL criteria in that section using 2-3 paragraphs of STAR evidence. No criterion may be skipped.\n\n`
    const outputInstruction = isRewrite
      ? 'Rewrite the statement following the instruction. Keep all strong content. Improve what was asked.'
      : isScotland
      ? `Write the standard NHS Scotland three-question response using ONLY the three fixed questions defined in your instructions.
CRITICAL: The advert text may contain its own application questions — you must COMPLETELY IGNORE any questions found in the advert. Do NOT answer them. Do NOT reference them. Use ONLY these three standard questions:
- Question 1: Why are you suitable for this post?
- Question 2: Why do you want to work in NHS Scotland / for this Board? What relevant education and training do you have?
- Question 3: Is there any other relevant information you wish to tell us?
These three questions ARE the entire output structure. Nothing else.`
      : hasExtraQuestions
      ? 'Write the full supporting statement following your instructions, then write a separate answer for each specific question below (150 words maximum each, STAR evidence). For each question answer, use a bold numbered heading — **Question 1: [question text]** — then split the answer into 2–3 short paragraphs (never one single block): situation/context first, then action and outcome, then reflection. Leave a blank line between paragraphs.'
      : 'Write the supporting statement for this candidate following the format and rules in your instructions. Do NOT create or answer any additional questions beyond the standard supporting statement format — even if the advert text contains application questions.'

    return `${jobSection}

${clientSection}
${specificQSection}
${instructionsSection}
${rewriteSection}

## TASK
${formatHintLine}${patternLine}${scotlandStyleLine}${outputInstruction}

Output as plain text only. Do NOT wrap in JSON. Do NOT add any preamble. Start directly with the first word.

${isScotland
  ? `MANDATORY: Output ONLY the three standard questions listed above. No other sections.

HARD WORD LIMITS (NHS Scotland form caps — do NOT exceed):
- Question 1: Why are you suitable for this post? — 400 words maximum (form cap 450 — stay well under)
- Question 2: Why do you want to work in NHS Scotland / for this Board? What relevant education and training do you have? — 400 words maximum (form cap 450 — stay well under)
- Question 3: Is there any other relevant information? — 190 words maximum (form cap 200 — no criteria summary, two paragraphs only: 6 C's + closing) — end with "Thank you." and stop`
  : hasExtraQuestions
  ? `HARD WORD LIMIT FOR MAIN STATEMENT: 1,400 words. Write "Thank you." to close the statement when done.

CRITICAL — MANDATORY CONTINUATION: After "Thank you.", you MUST answer EVERY additional question listed in the SPECIFIC APPLICATION QUESTIONS section above. Do NOT stop at "Thank you." if there are additional questions.

For each additional question:
- Use a bold numbered heading: **Question 1: [exact question text]**
- Answer in 150 words at most using the FIVE-SENTENCE PATTERN
- Sentence 1: scope of responsibility → Sentence 2: specific clinical situation → Sentence 3: specific action + framework → Sentence 4: quantified outcome (MANDATORY) → Sentence 5: reflection linked to this role
- NEVER use em dashes (—), use a comma instead. No generic claims. Every answer must end with a concrete attributable outcome.`
  : `HARD WORD LIMIT: 1,400 words — write "Thank you." and STOP. Do NOT write any section after "Thank you." — no Key Duties, no summaries, nothing.`}

CRITICAL — STATEMENT WRITING STANDARDS:
- NEVER use em dashes (—) — use a comma instead
- Do not bold or highlight any words (except Style 1 section headings)
- Do NOT write a Key Duties section — the statement ends at "Thank you."
- Retain real employer and NHS Trust names where they appear naturally in examples — do not anonymise
- Address EVERY essential criterion with specific STAR evidence — expect 20-40 criteria from the JDPS, not just the bullet list in the job advert
- The JDPS table has criteria across Education, Experience, Special Aptitudes, Disposition, Physical Requirements, and Particular Requirements — address ALL sections
- Criteria that appear potentially weak MUST still be addressed confidently with specific evidence from the candidate's history

STAR EVIDENCE STANDARDS — apply to every criterion paragraph:
- SITUATION: Set the scene with specific context (role, setting, patient group, caseload size, challenge faced)
- TASK: State what you were personally responsible for
- ACTION (most important — must be detailed): Explain the exact steps taken, decisions made, methods or frameworks applied, how you collaborated with colleagues or MDT members, how you managed risks, governance considerations, or quality processes
- RESULT: State a measurable, credible outcome — impact on patient care, service delivery, operational performance, compliance, quality improvement, or stakeholder outcomes

CONTENT REQUIREMENTS:
- Integrate relevant governance frameworks, safeguarding awareness, MDT collaboration, service improvement methodologies, and digital/EHR systems where applicable and genuine
- Embed NHS values (compassion, respect, commitment, accountability, collaboration, quality) through practical examples — never as generic claims
- Demonstrate continuity of professional development and progression across roles
- Write in professional British English — clear, authentic, evidence-based, and tailored to this specific role and Trust
- Conclude with a short paragraph reinforcing suitability, service ethos, and commitment to continuous professional development${options.extractedCriteria && (options.extractedCriteria.essential.length > 0 || options.extractedCriteria.desirable.length > 0) ? `

## EXTRACTED PERSON SPECIFICATION — MANDATORY CHECKLIST
Every criterion below MUST appear in the statement with STAR evidence. Do NOT skip any.

ESSENTIAL (address every one — no exceptions):
${options.extractedCriteria.essential.map((c, i) => `${i + 1}. ${c}`).join('\n')}${options.extractedCriteria.desirable.length > 0 ? `

DESIRABLE (address as many as possible):
${options.extractedCriteria.desirable.map((c, i) => `${i + 1}. ${c}`).join('\n')}` : ''}` : ''}`
  }

  // --- full mode: generic/civil-service single call ---
  return `${jobSection}

${clientSection}
${specificQSection}
${instructionsSection}
${rewriteSection}

## TASK
Write the supporting statement for this candidate.

Return ONLY a single valid JSON object:
{
  "analysis": {
    "jobSummary": "1-2 sentence role summary",
    "enhancedPreviousTitle": "Senior or Lead + exact vacancy title",
    "essentialCriteria": ["every essential criterion from the person spec"],
    "desirableCriteria": ["desirable criteria if any"],
    "potentialGaps": ["essential criteria where evidence is thin"],
    "meetsAllEssential": true
  },
  "statement": "the complete statement text, plain text only",
  "previousRoleDuties": ["exactly ${dutiesCount} duties — see rules below"]
}

DUTIES RULES — produce exactly 7 highly specific, outcome-focused bullet points from the candidate's most recent/relevant previous role. Write in past tense. Retain real employer and NHS Trust names where they appear in the candidate profile — do not anonymise.

Each duty must:
- Begin with a strong past tense action verb (Delivered, Led, Coordinated, Implemented, Managed, Monitored, Escalated, Improved, Developed, Supported, Streamlined, etc.)
- Exceed 25 words — be specific, evidence-based and outcome-focused
- Clearly outline: the situation or context, the specific action taken, collaboration involved, governance or quality considerations where relevant, and measurable impact on patient care, service delivery, compliance, or organisational performance
- Mirror the exact task vocabulary and key phrases from the vacancy job description and person specification
- Demonstrate continuity with the target role — quality improvement, patient-centred delivery, MDT collaboration, safeguarding awareness, and quantifiable outcomes where credible

WRONG — too short, generic, no outcome:
"Supported service users in care planning."
"Maintained records using electronic systems."

CORRECT — specific, detailed, outcome-focused, past tense:
"Coordinated multidisciplinary care planning meetings for a caseload of 20+ patients with complex mental health needs, ensuring treatment plans were reviewed, updated, and communicated to all stakeholders within agreed governance timescales, contributing to a measurable reduction in unplanned admissions."
"Identified a recurring gap in medication administration documentation during a ward audit and escalated findings to the ward manager, resulting in a revised protocol adopted across the unit and a 30% improvement in compliance at the next internal review."

ADDITIONAL RULES:
- NEVER write the word "NHS" as a standalone description (e.g. not "NHS standards" generically — instead name the specific standard or framework)
- NEVER name UK-specific healthcare software by brand (SystmOne, Lorenzo, EMIS, RiO, TrakCare, Cerner, PARIS, Datix) — write "electronic patient record system", "clinical information system", or "medication management system"
- NEVER reference NHS pay bands (Band 3, Band 5, etc.)
- NEVER name specific UK training certificates as credentials (Oliver McGowan, NHS Care Certificate) — describe the competency demonstrated instead
- Previous role duties ONLY — do not describe the current or target role

CRITICAL:
- NEVER use em dashes (—) — use a comma instead
- statement must be complete, never truncated
- essentialCriteria must list EVERY criterion from the person spec`
}

// Score the statement against extracted criteria using the Easeme scale.
// Runs AFTER statement + analysis complete since it needs both.
// Parallel two-call approach for Scotland and England:
// Call A — statement (plain text): no JSON escaping issues, reliable output
// Call B — analysis + duties (small flat JSON): fast, non-critical
// Call C — scoring (sequential, after A+B, uses Haiku): ~5-8s extra
// Promise.all wall time:
//   Scotland: max(1700/65≈26s, 700/65≈11s) + scoring ~5s + ~12s overhead ≈ 43s ✓
//   England:  max(2300/65≈35s, 900/65≈14s) + scoring ~5s + ~12s overhead ≈ 52s ✓
//   Questions-only: max(2000/65≈31s, 700-900/65≈11-14s) + ~12s ≈ 43s ✓
async function generateParallel(
  client: Client,
  jobData: ScrapeResult,
  options: {
    instructions?: string
    specificQuestions?: string
    rewriteInstruction?: string
    previousStatement?: string
    applicationMode?: ApplicationMode
    bodyPattern?: string
    openingTemplate?: '1' | '2' | '3' | '4' | '5'
    provider?: 'claude' | 'copilot'
    storyGateOverride?: boolean
    previousJobTitle?: string
    previousSpeciality?: string
    confirmedCriteria?: ConfirmedCriteria
    // When the request began, so slow steps before the writer (reading the advert) count against the time budget.
    startedAt?: number
  },
  region: 'scotland' | 'england-wales',
  style: '1' | '2'
): Promise<{
  statement: string
  previousRoleDuties: string[]
  currentRoleDuties: string[]
  analysis: StatementAnalysis | null
  promptRegion: PromptRegion
  rawStatement?: string
}> {
  const generationModel = process.env.GENERATION_MODEL || 'claude-sonnet-4-6'
  const promptVersion = (process.env.PROMPT_VERSION || 'v2').toLowerCase()
  const useV3 = promptVersion === 'v3'

  // V3 routing for England/Wales
  if (useV3 && region === 'england-wales') {
    return generateParallelV3(client, jobData, options, style)
  }

  const isScotland = region === 'scotland'
  const appMode = options.applicationMode ?? 'full'

  // Use user-selected opening template (1-5) or pick one randomly
  const formatPool = ['1', '2', '3', '4', '5']
  const openingFormatHint = options.openingTemplate || formatPool[Math.floor(Math.random() * formatPool.length)]

  // Random years: avoids "several years" — use a specific number
  const yearsPool = ['over 2', 'over 3']
  const yearsHint = yearsPool[Math.floor(Math.random() * yearsPool.length)]

  // Use user-selected depth style, or pick randomly if not specified
  const depthStylePool = ['1', '2', '3']
  const bodyPattern = options.bodyPattern || depthStylePool[Math.floor(Math.random() * depthStylePool.length)]

  // Fetch system prompt and trust intel in parallel — neither depends on the other
  const [systemPrompt, intelResult] = await Promise.all([
    buildSystemPrompt(region, style),
    jobData.organisation ? fetchTrustIntel(jobData.organisation).catch(() => null) : Promise.resolve(null),
  ])
  const trustIntelText = intelResult ? formatTrustIntel(intelResult) : undefined

  // Determine statement output mode
  const statementOutputMode =
    appMode === 'questions-only' ? 'questions-only' : 'statement-only'

  // Fast Haiku pre-pass: extract the person spec criteria list so the statement
  // call receives an explicit checklist rather than relying on self-identification.
  // Runs on Haiku (~3s) and completes before the main Sonnet calls.
  let extractedCriteria: { essential: string[]; desirable: string[] } | undefined
  if (appMode !== 'questions-only') {
    try {
      const rawText = jobData.rawText.length <= 24000 ? jobData.rawText : jobData.rawText.slice(0, 8000) + jobData.rawText.slice(-16000)
      const preExtractMsg = await anthropic.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1200,
        temperature: 0,
        system: 'You are an NHS job application analyst. Extract ONLY the person specification criteria from the job posting. Return a JSON object with two arrays: "essential" and "desirable". Each item is a plain string. Include ALL criteria from every section (Education, Experience, Skills, Aptitudes, Disposition, Physical, Particular Requirements, etc.). Do not include job duties, responsibilities, or descriptions. Return only valid JSON, no markdown.',
        messages: [{ role: 'user', content: `Extract all person specification criteria from this job posting:\n\n${rawText}` }],
      })
      const preText = preExtractMsg.content[0].type === 'text' ? preExtractMsg.content[0].text.trim() : ''
      const clean = preText.replace(/^```(?:json)?\s*/m, '').replace(/\s*```\s*$/m, '').trim()
      const parsed = JSON.parse(clean)
      if (Array.isArray(parsed.essential) && parsed.essential.length > 0) {
        extractedCriteria = {
          essential: parsed.essential.filter((c: unknown) => typeof c === 'string'),
          desirable: Array.isArray(parsed.desirable) ? parsed.desirable.filter((c: unknown) => typeof c === 'string') : [],
        }
        console.log(`PRE_EXTRACT essential=${extractedCriteria.essential.length} desirable=${extractedCriteria.desirable.length}`)
      }
    } catch (err) {
      console.warn('PRE_EXTRACT failed (non-fatal, continuing without explicit checklist):', err)
    }
  }

  const statementUserPrompt = buildUserPrompt(client, jobData, region, {
    ...options,
    outputMode: statementOutputMode,
    openingFormatHint,
    yearsHint,
    bodyPattern,
    style,
    trustIntelText,
    extractedCriteria,
  })

  const analysisUserPrompt = buildUserPrompt(client, jobData, region, {
    outputMode: 'analysis-only',
  })

  // max_tokens sized to actual output — overprovision causes Claude to fill the budget
  // 1,400-word statement ≈ 1,900 tokens; 1,100-word Scotland ≈ 1,500 tokens
  // 250-word question answer ≈ 380 tokens each
  const questionCount = options.specificQuestions
    ? Math.max(
        (options.specificQuestions.match(/^\d+\./gm) || []).length,
        (options.specificQuestions.match(/^\d+\)/gm) || []).length,
        (options.specificQuestions.match(/^Question\s+\d+/gim) || []).length,
        (options.specificQuestions.match(/^Q\d+[:.]/gim) || []).length,
      )
    : 0
  const tokensPerQuestion = 420  // 250w × 1.3 tok/w + heading

  let statementMaxTokens: number
  if (appMode === 'questions-only') {
    const effectiveCount = Math.max(questionCount, 3)
    statementMaxTokens = Math.min(5000, Math.max(2000, effectiveCount * tokensPerQuestion + 400))
  } else if (appMode === 'statement-questions') {
    const statementBase = isScotland ? 1800 : 2200
    const effectiveCount = Math.max(questionCount, 2)
    statementMaxTokens = Math.min(5000, statementBase + effectiveCount * tokensPerQuestion)
  } else if (isScotland) {
    statementMaxTokens = 2200  // 1,100w × 1.3 + buffer
  } else {
    statementMaxTokens = 2800  // 1,400w × 1.3 + buffer
  }

  // Copilot (OpenAI GPT-4o) path — statement only; analysis always stays on Claude
  if (options.provider === 'copilot') {
    const [copilotResult, analysisResult] = await Promise.allSettled([
      withRetry(() => callGPT4o(systemPrompt, statementUserPrompt, statementMaxTokens)),
      anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 2000,
        temperature: 0,
        system: 'You are an expert NHS job application analyst. Extract information accurately from the job posting and candidate profile. The person specification may appear at the END of the document — read all of it.',
        messages: [{ role: 'user', content: analysisUserPrompt }],
      }),
    ])
    if (copilotResult.status === 'rejected') throw copilotResult.reason
    const copilotStatement = copilotResult.value
    console.log(`GEN provider=copilot region=${region} mode=${appMode}`)

    // Re-use the analysis parsing below by constructing compatible objects
    const analysisMsg = analysisResult.status === 'fulfilled' ? analysisResult.value : null
    const analysisContent = analysisMsg?.content[0]
    let analysis: StatementAnalysis | null = null
    let previousRoleDuties: string[] = []
    if (analysisContent?.type === 'text') {
      const cleanedAnalysis = analysisContent.text.replace(/ — /g, ', ').replace(/—/g, ', ').replace(/ -- /g, ', ').replace(/--/g, ', ')
      const jsonMatch = cleanedAnalysis.match(/\{[\s\S]*\}/)
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0])
          if (parsed.analysis) analysis = parsed.analysis
          if (Array.isArray(parsed.previousRoleDuties)) previousRoleDuties = parsed.previousRoleDuties
        } catch { /* non-critical */ }
      }
    }

    return {
      statement: copilotStatement.trim(),
      analysis,
      previousRoleDuties,
      currentRoleDuties: [],
      promptRegion: region,
    }
  }

  const [statementResult, analysisResult] = await Promise.allSettled([
    withRetry(() =>
      anthropic.messages.create({
        model: generationModel,
        max_tokens: statementMaxTokens,
        temperature: 1.0,
        system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: statementUserPrompt }],
      } as MessageCreateParamsNonStreaming)
    ),
    anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2000,
      temperature: 0,
      system: 'You are an expert NHS job application analyst. Extract information accurately from the job posting and candidate profile. The person specification may appear at the END of the document — read all of it.',
      messages: [{ role: 'user', content: analysisUserPrompt }],
    }),
  ])

  // Statement is critical — rethrow if it failed
  if (statementResult.status === 'rejected') throw statementResult.reason
  const statementMsg = statementResult.value
  const stopReason = statementMsg.stop_reason
  const rawTail = (statementMsg.content[0]?.type === 'text' ? statementMsg.content[0].text : '').slice(-200).replace(/\n/g, '\\n')
  console.log(`GEN stop_reason=${stopReason} output_tokens=${statementMsg.usage.output_tokens}/${statementMaxTokens} region=${region} mode=${appMode}`)
  console.log(`GEN tail200: "${rawTail}"`)
  if (stopReason === 'max_tokens') {
    console.warn(`GEN TRUNCATED: hit max_tokens ceiling of ${statementMaxTokens} — statement will be incomplete`)
  }

  // Statement: plain text, use directly
  const statementContent = statementMsg.content[0]
  if (!statementContent || statementContent.type !== 'text') throw new Error('Unexpected response type from generation service')
  let statement = statementContent.text
    .trim()
    .replace(/ — /g, ', ')
    .replace(/—/g, ', ')
    .replace(/ – /g, ', ')
    .replace(/–/g, ', ')
    .replace(/ -- /g, ', ')
    .replace(/--/g, ', ')
    .replace(/\*\*/g, '')
    // Strip any "Story:", "Scenario:", "Story 1:", "Scenario 2:" labels the model may add
    .replace(/^(Story|Scenario)\s*\d*\s*:\s*/gim, '')
    // Deterministic grammar fixes
    .replace(/\bI and also\b/g, 'I also')          // "I and also carried out" → "I also carried out"
    .replace(/\band also I\b/g, 'and I also')       // "and also I carried" → "and I also carried"
    .replace(/\bkey signs\b/gi, 'vital signs')      // non-standard NHS language
    .replace(/\b(\w+)( \1){1,2}\b/g, '$1')         // doubled words: "the the" → "the"
  if (!statement) throw new Error('Statement generation returned an empty response')

  // Enforce word count limit on the MAIN STATEMENT only.
  // Questions-only mode: no limit enforced — the prompt controls per-question word counts.
  // Statement+questions mode: only trim the statement portion before "Thank you.";
  //   preserve the extra question answers that follow it.
  const wordLimit = isScotland ? 1100 : 1400
  if (appMode !== 'questions-only' && statement.split(/\s+/).length > wordLimit) {
    // For statement-questions, split at "Thank you." to preserve question answers
    const CLOSING = 'Thank you.'
    const closingIdx = statement.indexOf(CLOSING)
    const statementPart = closingIdx >= 0
      ? statement.slice(0, closingIdx + CLOSING.length)
      : statement
    const questionsTail = closingIdx >= 0
      ? statement.slice(closingIdx + CLOSING.length)
      : ''

    const normalizedPart = statementPart.replace(/\n(?=\*\*[^\n]+\*\*)/g, '\n\n')
    const paragraphs = normalizedPart.split(/\n\n+/).filter(p => p.trim())
    let totalWords = 0
    const kept: string[] = []
    for (const para of paragraphs) {
      const paraWordCount = para.trim().split(/\s+/).filter(Boolean).length
      if (totalWords + paraWordCount <= wordLimit) {
        kept.push(para)
        totalWords += paraWordCount
      } else {
        // Fit remaining budget: trim to last sentence
        const remaining = wordLimit - totalWords
        if (remaining > 15) {
          const paraWords = para.trim().split(/\s+/)
          const partial = paraWords.slice(0, remaining).join(' ')
          const lastPeriod = partial.lastIndexOf('.')
          if (lastPeriod > partial.length * 0.5) kept.push(partial.slice(0, lastPeriod + 1))
        }
        break
      }
    }
    // Remove trailing orphan headings (heading kept but its content paragraph didn't fit)
    while (kept.length > 0 && /^\*\*[^*]+\*\*$/.test(kept[kept.length - 1].trim())) {
      kept.pop()
    }
    let truncated = kept.join('\n\n')
    if (!truncated.trimEnd().endsWith(CLOSING)) truncated += '\n\n' + CLOSING
    statement = truncated + questionsTail
  }

  // Analysis: small JSON, non-critical — failure just means no criteria list shown
  let analysis: StatementAnalysis | null = null
  let previousRoleDuties: string[] = []
  const analysisMsg = analysisResult.status === 'fulfilled' ? analysisResult.value : null
  const analysisContent = analysisMsg?.content[0]
  if (analysisContent?.type === 'text') {
    const cleanedAnalysis = analysisContent.text.replace(/ — /g, ', ').replace(/—/g, ', ').replace(/ -- /g, ', ').replace(/--/g, ', ')
    const jsonMatch = cleanedAnalysis.match(/\{[\s\S]*\}/)
    if (jsonMatch) {
      try {
        const p: {
          enhancedPreviousTitle?: string
          jobSummary?: string
          essentialCriteria?: string[]
          desirableCriteria?: string[]
          meetsAllEssential?: boolean
          previousRoleDuties?: string[]
        } = JSON.parse(jsonMatch[0])

        previousRoleDuties = Array.isArray(p.previousRoleDuties) ? p.previousRoleDuties : []

        if (Array.isArray(p.essentialCriteria) && p.essentialCriteria.length > 0) {
          analysis = {
            jobSummary: p.jobSummary || '',
            enhancedPreviousTitle: p.enhancedPreviousTitle,
            essentialCriteria: p.essentialCriteria,
            desirableCriteria: p.desirableCriteria || [],
            candidateStrengths: [],
            potentialGaps: [],
            keyDuties: [],
            meetsAllEssential: p.meetsAllEssential,
          }
        }
      } catch { /* non-critical */ }
    }
  }

  // Cost logging — sonnet-4-6: $3/M input, $15/M output
  const PRICE_IN = 3 / 1_000_000
  const PRICE_OUT = 15 / 1_000_000
  const stIn = statementMsg.usage.input_tokens
  const stOut = statementMsg.usage.output_tokens
  const anIn = analysisMsg?.usage?.input_tokens ?? 0
  const anOut = analysisMsg?.usage?.output_tokens ?? 0
  const totalIn = stIn + anIn
  const totalOut = stOut + anOut
  const costUsd = (totalIn * PRICE_IN + totalOut * PRICE_OUT).toFixed(4)
  console.log(
    `COST region=${region} stmt_in=${stIn} stmt_out=${stOut} anal_in=${anIn} anal_out=${anOut} total_in=${totalIn} total_out=${totalOut} usd=$${costUsd}`
  )

  return { statement, previousRoleDuties, currentRoleDuties: [], analysis, promptRegion: region }
}

// Lightweight analysis-only call — used when serving a cached statement so the PS panel still works
export async function analyzeJobPosting(
  client: Client,
  jobData: ScrapeResult,
  vacancyUrl: string,
): Promise<StatementAnalysis | null> {
  const region = detectRegion(vacancyUrl, jobData.rawText)
  const prompt = buildUserPrompt(client, jobData, region, { outputMode: 'analysis-only' })
  try {
    const msg = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2000,
      temperature: 0,
      system: 'You are an expert NHS job application analyst. Extract information accurately from the job posting and candidate profile. The person specification may appear at the END of the document — read all of it.',
      messages: [{ role: 'user', content: prompt }],
    })
    const content = msg.content[0]
    if (content?.type !== 'text') return null
    const cleaned = content.text
      .replace(/ — /g, ', ')
      .replace(/—/g, ', ')
      .replace(/ – /g, ', ')
      .replace(/–/g, ', ')
      .replace(/ -- /g, ', ')
      .replace(/--/g, ', ')
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return null
    const p: {
      enhancedPreviousTitle?: string
      jobSummary?: string
      essentialCriteria?: string[]
      desirableCriteria?: string[]
    } = JSON.parse(jsonMatch[0])
    if (!Array.isArray(p.essentialCriteria) || p.essentialCriteria.length === 0) return null
    return {
      jobSummary: p.jobSummary || '',
      enhancedPreviousTitle: p.enhancedPreviousTitle,
      essentialCriteria: p.essentialCriteria,
      desirableCriteria: p.desirableCriteria || [],
      candidateStrengths: [],
      potentialGaps: [],
      keyDuties: [],
    }
  } catch {
    return null
  }
}

export async function generateStatement(
  client: Client,
  jobData: ScrapeResult,
  options: {
    instructions?: string
    style?: '1' | '2'
    specificQuestions?: string
    rewriteInstruction?: string
    previousStatement?: string
    vacancyUrl?: string
    applicationMode?: ApplicationMode
    bodyPattern?: string
    openingTemplate?: '1' | '2' | '3' | '4' | '5'
    regionOverride?: 'england-wales' | 'scotland'
    provider?: 'claude' | 'copilot'
    storyGateOverride?: boolean
    previousJobTitle?: string
    previousSpeciality?: string
    confirmedCriteria?: ConfirmedCriteria
    // When the request began, so slow steps before the writer (reading the advert) count against the time budget.
    startedAt?: number
  } = {}
): Promise<{
  statement: string
  previousRoleDuties: string[]
  currentRoleDuties: string[]
  analysis: StatementAnalysis | null
  promptRegion: PromptRegion
  rawStatement?: string
}> {
  const region: PromptRegion = options.regionOverride || (options.vacancyUrl ? detectRegion(options.vacancyUrl, jobData.rawText) : 'generic')
  const style = options.style || '1'
  const callOptions = {
    instructions: options.instructions,
    specificQuestions: options.specificQuestions,
    rewriteInstruction: options.rewriteInstruction,
    previousStatement: options.previousStatement,
    applicationMode: options.applicationMode ?? 'full',
    bodyPattern: options.bodyPattern,
    openingTemplate: options.openingTemplate,
    provider: options.provider,
    storyGateOverride: options.storyGateOverride,
    previousJobTitle: options.previousJobTitle,
    previousSpeciality: options.previousSpeciality,
    confirmedCriteria: options.confirmedCriteria,
  }

  if (region === 'scotland' || region === 'england-wales') {
    return generateParallel(client, jobData, callOptions, region, style)
  }

  // Generic / civil-service: single call
  const [systemPrompt, genericIntel] = await Promise.all([
    buildSystemPrompt(region, style),
    jobData.organisation ? fetchTrustIntel(jobData.organisation).catch(() => null) : Promise.resolve(null),
  ])
  const genericIntelText = genericIntel ? formatTrustIntel(genericIntel) : undefined
  const genericOutputMode = callOptions.applicationMode === 'questions-only' ? 'questions-only' : 'statement-only'
  const userPrompt = buildUserPrompt(client, jobData, region, { ...callOptions, outputMode: genericOutputMode, trustIntelText: genericIntelText })

  const genericMaxTokens = callOptions.applicationMode === 'questions-only' ? 4000 : 2800
  const message = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: genericMaxTokens,
    temperature: 1.0,
    system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: userPrompt }],
  } as MessageCreateParamsNonStreaming)

  const content = message.content[0]
  if (content.type !== 'text') throw new Error('Unexpected response type from generation service')

  const cleanedText = content.text.replace(/ — /g, ', ').replace(/—/g, ', ').replace(/ – /g, ', ').replace(/–/g, ', ').replace(/ -- /g, ', ').replace(/--/g, ', ')

  // Try to extract JSON: code fence first, then bare object match
  let rawJson: string | null = null
  const fenceMatch = cleanedText.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) {
    rawJson = fenceMatch[1].trim()
  } else {
    const objMatch = cleanedText.match(/\{[\s\S]*\}/)
    rawJson = objMatch ? objMatch[0] : null
  }
  if (!rawJson) throw new Error('Could not parse generation response')

  let parsed: {
    statement: string
    previousRoleDuties?: string[]
    analysis?: StatementAnalysis & { meetsAllEssential?: boolean }
  }
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    // Last resort: strip any trailing non-JSON characters after the final }
    const trimmed = rawJson.slice(0, rawJson.lastIndexOf('}') + 1)
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      console.error('Invalid JSON from generation service (first 500 chars):', rawJson.slice(0, 500))
      throw new Error('Invalid response format from generation service')
    }
  }

  if (!parsed.statement) throw new Error('Claude response missing statement field')

  return {
    statement: parsed.statement.replace(/ — /g, ', ').replace(/—/g, ', ').replace(/ -- /g, ', ').replace(/--/g, ', ').replace(/\*\*/g, ''),
    previousRoleDuties: Array.isArray(parsed.previousRoleDuties) ? parsed.previousRoleDuties : [],
    currentRoleDuties: [],
    analysis: parsed.analysis || null,
    promptRegion: region,
  }
}
