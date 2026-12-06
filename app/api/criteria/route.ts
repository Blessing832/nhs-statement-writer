import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { supabaseAdmin } from '@/lib/supabase'
import { extractCriteria } from '@/lib/extract-criteria'
import { verifyCriteriaV3 } from '@/lib/verify-criteria'
import { CriteriaChecklistData } from '@/lib/types'
import { createLLM, parseProvider, mistralConfigured, selectProvider } from '@/lib/llm'
import { loadEvidenceText } from '@/lib/candidate-evidence'

export const maxDuration = 120

const anthropic = createLLM(new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! }))

// Step 2 of writing a statement: read the advert and return the person specification as a
// checklist. Criteria whose key terms already appear in the candidate's profile come back
// pre-ticked (a suggestion only: the candidate decides).
export async function POST(req: NextRequest) {
  const { client_code, jobData, pastedPersonSpec, aiProvider } = await req.json().catch(() => ({}))
  if (!client_code || !jobData) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }

  const { data: client } = await supabaseAdmin
    .from('clients')
    .select('*')
    .eq('client_code', String(client_code).toUpperCase())
    .eq('is_active', true)
    .single()
  if (!client) return NextResponse.json({ error: 'Invalid or inactive client code' }, { status: 401 })
  client.evidence_text = await loadEvidenceText(client.id, client.full_name)
  console.log(`EVIDENCE_LOADED client=${client.id} chars=${client.evidence_text.length}`)

  const chosenProvider = parseProvider(aiProvider)
  if (chosenProvider === 'mistral' && !mistralConfigured()) {
    return NextResponse.json({ error: 'Misty is not set up yet. Please choose Opic under Writer option.' }, { status: 400 })
  }
  selectProvider(chosenProvider)

  const rawText = [
    typeof jobData.rawText === 'string' ? jobData.rawText : '',
    typeof pastedPersonSpec === 'string' && pastedPersonSpec.trim()
      ? `\n\n=== PASTED PERSON SPECIFICATION ===\n${pastedPersonSpec.trim()}`
      : '',
  ].join('')

  const extracted = await extractCriteria(rawText, anthropic, process.env.GENERATION_MODEL || 'claude-sonnet-4-6')

  const profile = [
    client.work_history, client.qualifications, client.skills, client.background, client.special_instructions,
    client.q_difficult_situation, client.q_proudest_moment, client.q_colleagues_say, client.q_skills_equipment,
  ].filter(Boolean).join('\n')
  const found = verifyCriteriaV3(profile, extracted.essential, extracted.desirable)
  const suggested = new Map(found.map(f => [f.wording, f.found]))

  const toItem = (text: string) => ({
    text,
    method: extracted.methods[text] ?? 'A',
    suggested: suggested.get(text) === true,
  })

  const body: CriteriaChecklistData = {
    essential: extracted.essential.map(toItem),
    desirable: extracted.desirable.map(toItem),
    trustValues: extracted.trustValues,
    jobSummary: extracted.jobSummary,
    jobTitle: extracted.jobTitle,
    organisation: extracted.organisation,
    duties: extracted.duties,
  }
  return NextResponse.json(body)
}
