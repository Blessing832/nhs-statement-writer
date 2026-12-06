import Anthropic from '@anthropic-ai/sdk'
import type { MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages'
import { ConfirmedCriteria, ConfirmedCriterion, ConfirmedDuty } from './types'

export interface ExtractedCriteria {
  essential: string[]
  desirable: string[]
  methods: Record<string, string>
  trustValues: string[]
  jobSummary: string
  jobTitle: string
  organisation: string
  duties: string[]
}

export const EXTRACT_SYSTEM = `You are an NHS job application analyst. Read the whole job posting; the person specification is often at the END.
Return ONLY valid JSON, no markdown, in this shape:
{"essential":[{"text":"...","method":"A"}],"desirable":[{"text":"...","method":"A"}],"trustValues":["..."],"jobSummary":"...","jobTitle":"...","organisation":"...","duties":["..."]}
Rules:
- "essential" and "desirable": EVERY person specification criterion from every section (Qualifications, Experience, Knowledge, Skills, Aptitudes, Values, Other requirements). One criterion per item, in the order they appear, using the advert's exact wording. Split a bullet only when it clearly lists separate requirements. Do not include job duties.
- "method": how the advert says the criterion is assessed: A (application form), I (interview), T (test), C (certificate or document check), or a combination such as "A/I". If the advert does not say, use "C" for a bare qualification, professional registration, DBS, driving licence or right-to-work requirement, and "A" for everything else.
- "trustValues": the organisation's own stated values exactly as written in the advert (for example "Kind", "Respectful", "Teamwork"). Empty array if the advert does not state them.
- "jobSummary": one or two plain sentences on the role, the service and the band.
- "jobTitle" and "organisation": the advertised job title and the employing organisation exactly as written in the advert, or "" if not stated.
- "duties": the main duties and responsibilities of the post taken from the job description or main duties section (NOT the person specification). One duty per item, short, in the advert's own wording, in the order given, at most 25. Empty array if the advert lists none.`

function parseExtract(msg: Anthropic.Message | null): ExtractedCriteria | null {
  if (!msg) return null
  try {
    const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return null
    const parsed = JSON.parse(jsonMatch[0])
    const methods: Record<string, string> = {}
    const read = (arr: unknown): string[] => {
      if (!Array.isArray(arr)) return []
      const out: string[] = []
      for (const item of arr) {
        const t = typeof item === 'string' ? item : (item as { text?: unknown })?.text
        if (typeof t !== 'string' || !t.trim()) continue
        const clean = t.trim()
        const method = typeof item === 'object' && item && typeof (item as { method?: unknown }).method === 'string'
          ? ((item as { method: string }).method.toUpperCase().match(/[AITC]/g) ?? ['A']).join('/')
          : 'A'
        if (!out.includes(clean)) { out.push(clean); methods[clean] = method }
      }
      return out
    }
    const essential = read(parsed.essential)
    if (essential.length === 0) return null
    const desirable = read(parsed.desirable).filter(c => !essential.includes(c))
    return {
      essential,
      desirable,
      methods,
      trustValues: Array.isArray(parsed.trustValues) ? parsed.trustValues.filter((v: unknown) => typeof v === 'string' && v.trim()).slice(0, 8) : [],
      jobSummary: typeof parsed.jobSummary === 'string' ? parsed.jobSummary : '',
      jobTitle: typeof parsed.jobTitle === 'string' ? parsed.jobTitle.trim() : '',
      organisation: typeof parsed.organisation === 'string' ? parsed.organisation.trim() : '',
      duties: Array.isArray(parsed.duties)
        ? parsed.duties.filter((d: unknown): d is string => typeof d === 'string' && d.trim().length > 3).map((d: string) => d.trim().slice(0, 300)).slice(0, 25)
        : [],
    }
  } catch { return null }
}

// Reads the person specification out of the advert. Fast model first, then the stronger model
// if the first answer is missing or cut off, because a statement without its criteria is useless.
export async function extractCriteria(
  rawText: string | null | undefined,
  anthropic: Anthropic,
  strongModel: string
): Promise<ExtractedCriteria> {
  const safe = rawText ?? ''
  const forExtract = safe.length <= 24000 ? safe : safe.slice(0, 8000) + safe.slice(-16000)

  const run = (model: string) => anthropic.messages.create({
    model,
    max_tokens: 4000,
    temperature: 0,
    system: EXTRACT_SYSTEM,
    messages: [{ role: 'user', content: `Job posting:\n\n${forExtract}` }],
  } as MessageCreateParamsNonStreaming, { timeout: 90000 }).catch(() => null)

  const fast = await run('claude-haiku-4-5-20251001')
  let result = parseExtract(fast)
  if (!result) {
    console.warn(`V3_EXTRACT fast extraction failed (stop_reason=${fast?.stop_reason ?? 'no-response'}), retrying on ${strongModel}`)
    result = parseExtract(await run(strongModel))
  }
  const out = result ?? { essential: [], desirable: [], methods: {}, trustValues: [], jobSummary: '', jobTitle: '', organisation: '', duties: [] }
  console.log(`V3_EXTRACT essential=${out.essential.length} desirable=${out.desirable.length} trustValues=${out.trustValues.length}`)
  return out
}

// Checks and trims the checklist a browser sends back, so only plain text of sensible size gets near a prompt.
export function normaliseConfirmed(raw: unknown): ConfirmedCriteria | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  const list = (v: unknown): ConfirmedCriterion[] => {
    if (!Array.isArray(v)) return []
    const out: ConfirmedCriterion[] = []
    for (const item of v.slice(0, 80)) {
      if (!item || typeof item !== 'object') continue
      const i = item as Record<string, unknown>
      const t = text(i.text, 500)
      if (!t) continue
      const method = text(i.method, 8)
      const example = typeof i.example === 'string' ? i.example.replace(/[ \t]+/g, ' ').trim().slice(0, 900) : ''
      out.push({ text: t, method: method || undefined, ticked: i.ticked === true, example: i.ticked === true && example ? example : undefined })
    }
    return out
  }
  const essential = list(r.essential)
  const desirable = list(r.desirable)
  if (essential.length + desirable.length === 0) return null
  const duties: ConfirmedDuty[] = Array.isArray(r.duties)
    ? r.duties.slice(0, 40).flatMap((d): ConfirmedDuty[] => {
        if (!d || typeof d !== 'object') return []
        const t = text((d as Record<string, unknown>).text, 300)
        return t ? [{ text: t, done: (d as Record<string, unknown>).done === true }] : []
      })
    : []
  return {
    essential,
    desirable,
    duties,
    trustValues: Array.isArray(r.trustValues) ? r.trustValues.map(v => text(v, 80)).filter(Boolean).slice(0, 8) : [],
    jobSummary: text(r.jobSummary, 600),
    jobTitle: text(r.jobTitle, 200),
    organisation: text(r.organisation, 200),
  }
}
