import { AsyncLocalStorage } from 'async_hooks'
import Anthropic from '@anthropic-ai/sdk'

// One switch for which AI company answers a request. The writing pipeline calls
// anthropic.messages.create in about twenty places; wrapping the client here lets a single
// per-request choice (Claude or Mistral) cover every step without changing each call.

export type AiProvider = 'claude' | 'mistral'

const store = new AsyncLocalStorage<{ provider: AiProvider }>()

export function parseProvider(value: unknown): AiProvider {
  return value === 'mistral' ? 'mistral' : 'claude'
}

// Sets the provider for the rest of the current request.
export function selectProvider(provider: AiProvider): void {
  store.enterWith({ provider })
}

export function currentProvider(): AiProvider {
  return store.getStore()?.provider ?? 'claude'
}

export function mistralConfigured(): boolean {
  return !!process.env.MISTRAL_API_KEY
}

// Claude model ids map onto Mistral by role: the cheap Haiku steps (reading the advert, checking,
// trimming) use the fast model, everything else (writing, repairs) uses the writer model.
export function mistralModelFor(claudeModel: string, tier?: 'fast'): string {
  const fast = process.env.MISTRAL_FAST_MODEL || 'mistral-small-latest'
  const writer = process.env.MISTRAL_WRITER_MODEL || 'mistral-medium-latest'
  return tier === 'fast' || /haiku/i.test(claudeModel) ? fast : writer
}

type Params = {
  // Mistral only: use the quick model for a small editing step. Never sent to Claude.
  mistralTier?: 'fast'
  model: string
  max_tokens: number
  temperature?: number
  system?: string | Array<{ type: string; text?: string }>
  messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>
}

function textOf(content: string | Array<{ type: string; text?: string }> | undefined): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  return content.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n')
}

// Reasoning settings by model. Large always thinks first and only accepts "low", "medium" or "high" (it cannot be
// switched off). Small accepts "none". Medium does not think, so it is sent no setting at all.
// MISTRAL_REASONING_EFFORT overrides ("off" sends nothing).
export function mistralReasoningFor(model: string): string | null {
  const set = process.env.MISTRAL_REASONING_EFFORT
  if (set) return set === 'off' ? null : set
  if (/small|ministral/i.test(model)) return 'none'
  if (/large|magistral/i.test(model)) return 'low'
  return null
}

export function toMistralRequest(params: Params): Record<string, unknown> {
  const messages: Array<{ role: string; content: string }> = []
  const system = textOf(params.system as string | Array<{ type: string; text?: string }> | undefined)
  if (system) messages.push({ role: 'system', content: system })
  for (const m of params.messages) {
    if (m.role === 'system') messages.push({ role: 'system', content: textOf(m.content) })
    else messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: textOf(m.content) })
  }
  const body: Record<string, unknown> = {
    model: mistralModelFor(params.model, params.mistralTier),
    messages,
    // Reasoning models spend part of this limit on hidden thinking, so give them room.
    max_tokens: Math.min(24000, params.max_tokens * 4),
  }
  const effort = mistralReasoningFor(String(body.model))
  if (effort) body.reasoning_effort = effort
  if (typeof params.temperature === 'number') body.temperature = Math.min(1.5, Math.max(0, params.temperature))
  return body
}

interface MistralResponse {
  id?: string
  model?: string
  choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> }; finish_reason?: string }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

export function fromMistralResponse(json: MistralResponse): Anthropic.Message {
  const choice = json.choices?.[0]
  const raw = choice?.message?.content
  const text = typeof raw === 'string' ? raw : (raw ?? []).filter(c => c.type === 'text').map(c => c.text ?? '').join('')
  return {
    id: json.id ?? 'mistral',
    type: 'message',
    role: 'assistant',
    model: json.model ?? 'mistral',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: choice?.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: json.usage?.prompt_tokens ?? 0,
      output_tokens: json.usage?.completion_tokens ?? 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  } as unknown as Anthropic.Message
}

async function mistralCreate(params: Params, options?: { timeout?: number }): Promise<Anthropic.Message> {
  const key = process.env.MISTRAL_API_KEY
  if (!key) throw new Anthropic.APIError(401, { type: 'authentication_error', message: 'MISTRAL_API_KEY is not set' }, 'MISTRAL_API_KEY is not set', undefined)

  const base = (process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai').replace(/\/$/, '')
  const controller = new AbortController()
  const timer = options?.timeout ? setTimeout(() => controller.abort(), options.timeout) : null
  try {
    // Mistral limits requests per second and sometimes answers 429 or 5xx for a moment. The pipeline makes several
    // calls close together, so a short wait and another try keeps one hiccup from failing the whole statement.
    const send = async (body: Record<string, unknown>): Promise<Response> => {
      const started = Date.now()
      for (let attempt = 0; ; attempt++) {
        let res: Response | null = null
        try {
          res = await fetch(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify(body),
            signal: controller.signal,
          })
        } catch (e) {
          if (e instanceof Error && e.name === 'AbortError') throw e
          if (attempt >= 3) throw e
        }
        const retryable = res === null || res.status === 429 || res.status >= 500
        if (!retryable || attempt >= 3) {
          if (res) console.log(`MISTRAL_CALL model=${String(body.model)} status=${res.status} secs=${Math.round((Date.now() - started) / 100) / 10} tries=${attempt + 1}`)
          return res as Response
        }
        const wait = Math.min(10000, Number(res?.headers?.get?.('retry-after')) * 1000 || 1500 * 2 ** attempt)
        console.warn(`MISTRAL_RETRY status=${res?.status ?? 'network'} attempt=${attempt + 1} wait=${wait}ms`)
        await new Promise(r => setTimeout(r, wait))
      }
    }
    const reqBody = toMistralRequest(params)
    let reqBodyUsed: Record<string, unknown> = reqBody
    let res = await send(reqBody)
    if ((res.status === 400 || res.status === 422) && 'reasoning_effort' in reqBody) {
      // This model does not take the reasoning setting: ask again without it.
      const { reasoning_effort: _unused, ...plain } = reqBody
      void _unused
      reqBodyUsed = plain
      res = await send(plain)
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300)
      throw new Anthropic.APIError(res.status, { type: 'api_error', message: body }, `Mistral error ${res.status}: ${body}`, undefined)
    }
    const json = await res.json()
    const msg = fromMistralResponse(json)
    const first = msg.content[0]
    if (!first || first.type !== 'text' || !first.text.trim()) {
      // A blank reply is never useful. Say what Mistral actually sent so the cause is visible.
      const why = (json?.choices?.[0]?.finish_reason as string | undefined) ?? 'none'
      const peek = JSON.stringify(json?.choices?.[0] ?? json ?? {}).slice(0, 300)
      console.error(`MISTRAL_EMPTY model=${json?.model} finish=${why} body=${peek}`)
      throw new Anthropic.APIError(502, { type: 'api_error', message: `Mistral sent back a blank reply (model ${json?.model ?? 'unknown'}, finish reason: ${why}). Details: ${peek}` }, `Mistral sent back a blank reply (model ${json?.model ?? 'unknown'}, finish reason: ${why}). Details: ${peek}`, undefined)
    }
    // If Mistral ran out of room mid-sentence, ask it to carry on from exactly where it stopped.
    let text = first.text
    let last = msg
    const sentBody = reqBodyUsed
    for (let i = 0; i < 3 && last.stop_reason === 'max_tokens'; i++) {
      console.warn(`MISTRAL_CONTINUE round=${i + 1} words=${text.trim().split(/\s+/).length}`)
      const more = await send({
        ...sentBody,
        messages: [...(sentBody.messages as unknown[]), { role: 'assistant', content: text, prefix: true }],
      })
      if (!more.ok) break
      last = fromMistralResponse(await more.json())
      const piece = last.content[0]?.type === 'text' ? last.content[0].text : ''
      if (!piece.trim()) break
      text += piece
    }
    if (text !== first.text) {
      msg.content = [{ type: 'text', text, citations: null } as unknown as Anthropic.TextBlock]
      msg.stop_reason = last.stop_reason
    }
    return msg
  } catch (err) {
    if (err instanceof Anthropic.APIError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Anthropic.APIError(408, { type: 'timeout_error', message: 'Mistral request timed out' }, 'Mistral request timed out', undefined)
    }
    throw err
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function withoutTier(params: Params): Params {
  const { mistralTier, ...rest } = params
  void mistralTier
  return rest
}

// Wraps the real Claude client. Requests go to Mistral when the current request chose it.
export function createLLM(real: Anthropic): Anthropic {
  const wrapper = {
    messages: {
      create: (params: Params, options?: { timeout?: number }) =>
        currentProvider() === 'mistral'
          ? mistralCreate(params, options)
          : (real.messages.create as unknown as (p: Params, o?: unknown) => Promise<Anthropic.Message>)(withoutTier(params), options),
    },
  }
  return wrapper as unknown as Anthropic
}
