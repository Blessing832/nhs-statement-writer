import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminToken } from '@/lib/auth'
import { mistralReasoningFor } from '@/lib/llm'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// Admin-only live test of the Mistral connection. Sends tiny requests with the models the writer uses
// and reports exactly what Mistral answered. The key is never returned.
export async function POST(req: NextRequest) {
  if (!verifyAdminToken(req)) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const key = process.env.MISTRAL_API_KEY
  if (!key) return NextResponse.json({ ok: false, summary: 'MISTRAL_API_KEY is not set on the server.', checks: [] })
  const base = (process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai').replace(/\/$/, '')
  const writer = process.env.MISTRAL_WRITER_MODEL || 'mistral-large-latest'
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
