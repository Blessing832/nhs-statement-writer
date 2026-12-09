import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminToken } from '@/lib/auth'
import Anthropic from '@anthropic-ai/sdk'
import { mistralReasoningFor, createLLM, selectProvider } from '@/lib/llm'
import { getEnglandWalesV3Prompt } from '@/lib/prompts/england-wales-v3'
import { buildV3UserPrompt, generateStatement } from '@/lib/claude'
import { runNHSV3Pipeline } from '@/lib/nhs-v3-pipeline'
import { WORD_FILTER_SYSTEM, wordFilterUser } from '@/lib/prompt-templates'
import type { Client, ScrapeResult } from '@/lib/types'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Admin-only live test of the Mistral connection. Sends tiny requests with the models the writer uses
// and reports exactly what Mistral answered. The key is never returned.
// A real writing test: the same prompt and request shape as a live statement, with a made-up candidate and advert,
// timed from start to finish, so a slow or failing step shows up here instead of in front of an applicant.
async function fullTest() {
  selectProvider('mistral')
  const llm = createLLM(new Anthropic({ apiKey: 'unused' }))
  const client = {
    work_history: 'Current: Healthcare Assistant, Band 3, Acute Medical Ward, Example NHS Trust, March 2022 to present. Previous: Care Assistant, Meadow Care Home, 2019 to 2022.',
    qualifications: 'Level 2 Diploma in Care. Care Certificate. Basic Life Support. Manual Handling.',
    skills: 'Observations, NEWS2, fluid balance charts, patient hygiene care, handovers.',
    background: 'Wants to move into an emergency department.',
    special_instructions: '',
    q_difficult_situation: '', q_proudest_moment: '', q_colleagues_say: '', q_skills_equipment: '', q_why_trust: '',
  } as unknown as Client
  const job = {
    jobTitle: 'Healthcare Assistant', organisation: 'Example NHS Foundation Trust', jobDescription: '', personSpec: '',
    rawText: 'Band 3 Healthcare Assistant, Emergency Department. Essential: Level 2 Diploma in Care or equivalent; experience of taking observations; good communication skills; able to work as part of a team; willingness to work shifts. Desirable: experience in an acute setting.',
  } as ScrapeResult
  const essential = ['Level 2 Diploma in Care or equivalent', 'Experience of taking observations', 'Good communication skills', 'Able to work as part of a team', 'Willingness to work shifts']
  const request = buildV3UserPrompt(client, job, essential, ['Experience in an acute setting'], { previousJobTitle: 'Care Assistant', style: '1' }, undefined)

  const out: Array<Record<string, unknown>> = []
  const time = async (label: string, run: () => Promise<Anthropic.Message>) => {
    const t = Date.now()
    try {
      const m = await run()
      const text = m.content[0]?.type === 'text' ? m.content[0].text : ''
      out.push({ label, ok: text.trim().length > 0, seconds: Math.round((Date.now() - t) / 100) / 10, words: text.split(/\s+/).filter(Boolean).length, stop: m.stop_reason, inputTokens: m.usage?.input_tokens, outputTokens: m.usage?.output_tokens, start: text.slice(0, 120) })
    } catch (e) {
      out.push({ label, ok: false, seconds: Math.round((Date.now() - t) / 100) / 10, error: e instanceof Error ? e.message.slice(0, 400) : 'failed' })
    }
  }
  await time('Main statement (large model)', () => llm.messages.create({
    model: 'claude-sonnet-4-6', max_tokens: 4096, temperature: 1.0,
    system: [{ type: 'text', text: getEnglandWalesV3Prompt() }],
    messages: [{ role: 'user', content: request }],
  } as never, { timeout: 280000 }))
  await time('Small editing step (quick model)', () => llm.messages.create({
    model: 'claude-sonnet-4-6', max_tokens: 1500, temperature: 0.7, mistralTier: 'fast',
    system: WORD_FILTER_SYSTEM,
    messages: [{ role: 'user', content: wordFilterUser([['I am passionate about delivering excellent patient care.', ['a claim of passion']]]) }],
  } as never, { timeout: 60000 }))
  const total = out.reduce((n, r) => n + Number(r.seconds || 0), 0)
  const bad = out.filter(r => !r.ok)
  return {
    ok: bad.length === 0,
    summary: bad.length ? `${bad.length} step(s) failed: ${bad.map(b => `${b.label}: ${b.error ?? 'blank reply'}`).join('; ')}` : `Both steps worked. The main statement took ${out[0]?.seconds}s. A full run has about 6 to 10 more steps after it.`,
    totalSeconds: Math.round(total * 10) / 10,
    checks: out,
  }
}

// The whole writing path (every step after the main statement), timed step by step with a made-up candidate and
// a made-up application question. It shows which step is slow or fails, and the total against the host's time limit.
async function pipelineTest() {
  selectProvider('mistral')
  const stamp = Date.now()
  const lines: string[] = []
  const origLog = console.log, origWarn = console.warn
  const grab = (...a: unknown[]) => {
    const t = a.map(x => (typeof x === 'string' ? x : '')).join(' ')
    if (/^(MISTRAL_|V3_)/.test(t)) lines.push(`${Math.round((Date.now() - stamp) / 100) / 10}s ${t.slice(0, 160)}`)
  }
  console.log = (...a: unknown[]) => { grab(...a); origLog(...a) }
  console.warn = (...a: unknown[]) => { grab(...a); origWarn(...a) }

  const client = {
    full_name: 'Test Candidate',
    work_history: 'Current: Healthcare Assistant, Band 3, Acute Medical Ward, Example NHS Trust, March 2022 to present. Previous: Care Assistant, Meadow Care Home, 2019 to 2022.',
    qualifications: 'Level 2 Diploma in Care. Care Certificate. Basic Life Support. Manual Handling.',
    skills: 'Observations, NEWS2, fluid balance charts, patient hygiene care, handovers.',
    background: 'Wants to move into an emergency department.',
    special_instructions: '',
    q_difficult_situation: '', q_proudest_moment: '', q_colleagues_say: '', q_skills_equipment: '', q_why_trust: '',
  } as unknown as Client
  const job = {
    jobTitle: 'Healthcare Assistant', organisation: 'Example NHS Foundation Trust', jobDescription: '', personSpec: '',
    rawText: 'Band 3 Healthcare Assistant, Emergency Department. Essential: Level 2 Diploma in Care or equivalent; experience of taking observations; good communication skills; able to work as part of a team; willingness to work shifts. Desirable: experience in an acute setting.',
  } as ScrapeResult
  const result: Record<string, unknown> = {}
  try {
    const run = generateStatement(client, job, {
      applicationMode: 'statement-questions',
      specificQuestions: '1. Tell us about a time you worked as part of a team and what you learned.\n2. Why do you want to work in the emergency department?',
      previousJobTitle: 'Care Assistant', previousSpeciality: 'Emergency care', style: '1',
      // A made-up advert has no web address to tell the country from, so say it outright.
      regionOverride: 'england-wales',
    })
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Still running after 270 seconds. The host cuts requests off at about 300, so this is too slow.')), 270000))
    const g = await Promise.race([run, timeout])
    result.writeSeconds = Math.round((Date.now() - stamp) / 100) / 10
    result.words = g.statement.split(/\s+/).filter(Boolean).length
    result.duties = g.previousRoleDuties.length
    const t2 = Date.now()
    try {
      if (g.analysis) await runNHSV3Pipeline(g.statement, g.analysis, client, { title: 'Care Assistant', speciality: 'Emergency care' })
      result.checkerSeconds = Math.round((Date.now() - t2) / 100) / 10
    } catch (e) { result.checkerError = e instanceof Error ? e.message.slice(0, 300) : 'failed' }
  } catch (e) {
    result.error = e instanceof Error ? e.message.slice(0, 500) : 'failed'
  } finally {
    console.log = origLog; console.warn = origWarn
  }
  const total = Math.round((Date.now() - stamp) / 100) / 10
  return {
    ok: !result.error && !result.checkerError,
    summary: result.error ? `Failed after ${total}s: ${result.error}` : `Finished in ${total}s (limit about 300s).${result.checkerError ? ` The checker failed: ${result.checkerError}` : ''}`,
    totalSeconds: total,
    result,
    note: 'Do not write any other statement while this test runs: lines from other people\'s runs on the server would be mixed into the step list.',
    steps: lines.slice(0, 80),
  }
}

// The same real writing request sent to several Mistral models at once, to see which is fast enough and writes well.
async function compareModels() {
  const key = process.env.MISTRAL_API_KEY as string
  const base = (process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai').replace(/\/$/, '')
  const client = {
    work_history: 'Current: Healthcare Assistant, Band 3, Acute Medical Ward, Example NHS Trust, March 2022 to present. Previous: Care Assistant, Meadow Care Home, 2019 to 2022.',
    qualifications: 'Level 2 Diploma in Care. Care Certificate. Basic Life Support. Manual Handling.',
    skills: 'Observations, NEWS2, fluid balance charts, patient hygiene care, handovers.', background: 'Wants to move into an emergency department.',
    special_instructions: '', q_difficult_situation: '', q_proudest_moment: '', q_colleagues_say: '', q_skills_equipment: '', q_why_trust: '',
  } as unknown as Client
  const job = { jobTitle: 'Healthcare Assistant', organisation: 'Example NHS Foundation Trust', jobDescription: '', personSpec: '',
    rawText: 'Band 3 Healthcare Assistant, Emergency Department. Essential: Level 2 Diploma in Care or equivalent; experience of taking observations; good communication skills; able to work as part of a team; willingness to work shifts. Desirable: experience in an acute setting.' } as ScrapeResult
  const request = buildV3UserPrompt(client, job, ['Level 2 Diploma in Care or equivalent', 'Experience of taking observations', 'Good communication skills', 'Able to work as part of a team', 'Willingness to work shifts'], ['Experience in an acute setting'], { previousJobTitle: 'Care Assistant', style: '1' }, undefined)
  const system = getEnglandWalesV3Prompt()

  const models = Array.from(new Set([process.env.MISTRAL_WRITER_MODEL || 'mistral-medium-latest', 'mistral-large-latest', 'mistral-small-latest']))
  const one = async (model: string) => {
    const t = Date.now()
    const send = async (withEffort: boolean) => {
      const effort = withEffort ? mistralReasoningFor(model) : null
      return fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, max_tokens: 16384, temperature: 1.0, ...(effort ? { reasoning_effort: effort } : {}), messages: [{ role: 'system', content: system }, { role: 'user', content: request }] }),
        signal: AbortSignal.timeout(250000),
      })
    }
    try {
      let res = await send(true)
      if (res.status === 400 || res.status === 422) res = await send(false)
      const raw = await res.text()
      if (!res.ok) return { model, ok: false, seconds: Math.round((Date.now() - t) / 100) / 10, error: raw.slice(0, 250) }
      const j = JSON.parse(raw)
      const c = j.choices?.[0]?.message?.content
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x: { type?: string }) => x.type === 'text').map((x: { text?: string }) => x.text ?? '').join('') : ''
      return {
        model, ok: text.trim().length > 0, seconds: Math.round((Date.now() - t) / 100) / 10,
        words: text.split(/\s+/).filter(Boolean).length, outputTokens: j.usage?.completion_tokens, finish: j.choices?.[0]?.finish_reason,
        thinking: Array.isArray(c) && c.some((x: { type?: string }) => x.type === 'thinking'),
        start: text.slice(0, 160),
        text,
      }
    } catch (e) {
      return { model, ok: false, seconds: Math.round((Date.now() - t) / 100) / 10, error: e instanceof Error ? e.message.slice(0, 250) : 'failed' }
    }
  }
  const claude = async () => {
    const t = Date.now()
    const model = process.env.GENERATION_MODEL || 'claude-sonnet-4-6'
    try {
      const a = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY as string })
      const m = await a.messages.create({ model, max_tokens: 4096, temperature: 1.0, system, messages: [{ role: 'user', content: request }] }, { timeout: 250000 })
      const text = m.content[0]?.type === 'text' ? m.content[0].text : ''
      return { model: `${model} (Opic)`, ok: text.trim().length > 0, seconds: Math.round((Date.now() - t) / 100) / 10, words: text.split(/\s+/).filter(Boolean).length, outputTokens: m.usage?.output_tokens, finish: m.stop_reason, thinking: false, start: text.slice(0, 160), text }
    } catch (e) {
      return { model: `${model} (Opic)`, ok: false, seconds: Math.round((Date.now() - t) / 100) / 10, error: e instanceof Error ? e.message.slice(0, 250) : 'failed' }
    }
  }
  const results = await Promise.all([...models.map(one), claude()])
  return { ok: results.some(r => r.ok), summary: 'The same writing request sent to each model at once, with the full text below so you can compare how each one sounds. Pick one that finishes in well under 60 seconds and reads like a person wrote it.', results }
}

export async function POST(req: NextRequest) {
  if (!verifyAdminToken(req)) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  if (new URL(req.url).searchParams.get('full') === '3') {
    if (!process.env.MISTRAL_API_KEY) return NextResponse.json({ ok: false, summary: 'MISTRAL_API_KEY is not set on the server.', checks: [] })
    return NextResponse.json(await compareModels())
  }
  if (new URL(req.url).searchParams.get('full') === '2') {
    if (!process.env.MISTRAL_API_KEY) return NextResponse.json({ ok: false, summary: 'MISTRAL_API_KEY is not set on the server.', checks: [] })
    return NextResponse.json(await pipelineTest())
  }
  if (new URL(req.url).searchParams.get('full') === '1') {
    if (!process.env.MISTRAL_API_KEY) return NextResponse.json({ ok: false, summary: 'MISTRAL_API_KEY is not set on the server.', checks: [] })
    return NextResponse.json(await fullTest())
  }
  const key = process.env.MISTRAL_API_KEY
  if (!key) return NextResponse.json({ ok: false, summary: 'MISTRAL_API_KEY is not set on the server.', checks: [] })
  const base = (process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai').replace(/\/$/, '')
  const writer = process.env.MISTRAL_WRITER_MODEL || 'mistral-medium-latest'
  const fast = process.env.MISTRAL_FAST_MODEL || 'mistral-small-latest'

  const run = async (label: string, model: string, system: string | null, user: string, maxTokens: number) => {
    const started = Date.now()
    try {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model, max_tokens: maxTokens, temperature: 0.7,
          ...(mistralReasoningFor(model) ? { reasoning_effort: mistralReasoningFor(model) } : {}),
          messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
        }),
        signal: AbortSignal.timeout(90000),
      })
      const text = await res.text()
      let parsed: { model?: string; choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>; usage?: unknown } = {}
      try { parsed = JSON.parse(text) } catch { /* not JSON */ }
      const content = parsed.choices?.[0]?.message?.content
      const reply = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c: { type?: string }) => c.type === 'text').map((c: { text?: string }) => c.text ?? '').join('') : ''
      const thinking = Array.isArray(content) && content.some((c: { type?: string }) => c.type === 'thinking')
      return {
        label, model, status: res.status, seconds: Math.round((Date.now() - started) / 100) / 10,
        finish: parsed.choices?.[0]?.finish_reason ?? null,
        contentType: Array.isArray(content) ? 'array' : typeof content,
        words: reply.trim().split(/\s+/).filter(Boolean).length,
        sample: res.ok ? (reply.slice(0, 200) || text.slice(0, 200)) : text.slice(0, 300),
        ok: res.ok && reply.trim().length > 2,
        thinking,
      }
    } catch (e) {
      return { label, model, status: 0, seconds: Math.round((Date.now() - started) / 100) / 10, finish: null, contentType: 'none', words: 0, sample: e instanceof Error ? e.message : 'failed', ok: false }
    }
  }

  const checks = await Promise.all([
    run('Quick model, short reply', fast, null, 'Reply with the single word: ready', 20),
    run('Writing model, short reply', writer, null, 'Reply with the single word: ready', 20),
    run('Writing model with system prompt and 150-word reply', writer, 'You write plain British English for NHS job applications.', 'Write a 150 word paragraph in the first person about checking a patient\'s observations on a ward. The first word must be "I".', 600),
    run('Writing model, long reply (500 words)', writer, 'You write plain British English for NHS job applications.', 'Write about 500 words in the first person describing a shift as a healthcare assistant. Start with the word "I".', 1500),
  ])
  const bad = checks.filter(c => !c.ok)
  return NextResponse.json({
    ok: bad.length === 0,
    summary: bad.length === 0 ? 'Mistral answered every test.' : `${bad.length} of ${checks.length} tests failed: ${bad.map(b => `${b.label} (${b.status || 'no answer'}${b.finish ? `, ${b.finish}` : ''})`).join('; ')}`,
    models: { writer, fast },
    checks,
  })
}
