/** @jest-environment node */
import Anthropic from '@anthropic-ai/sdk'
import { createLLM, selectProvider } from '../lib/llm'

const ok = () => new Response(JSON.stringify({ model: 'm', choices: [{ finish_reason: 'stop', message: { content: 'Hello there' } }] }), { status: 200 })
const busy = () => new Response('{"message":"busy"}', { status: 429, headers: { 'retry-after': '0.01' } })

describe('Mistral calls survive a short hiccup', () => {
  const llm = createLLM(new Anthropic({ apiKey: 'x' }))
  const call = () => llm.messages.create({ model: 'claude-sonnet-4-6', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] })
  beforeEach(() => { process.env.MISTRAL_API_KEY = 'k'; selectProvider('mistral') })

  it('tries again after a 429 and then succeeds', async () => {
    const f = jest.spyOn(global, 'fetch').mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok())
    const msg = await call()
    expect((msg.content[0] as { text: string }).text).toBe('Hello there')
    expect(f).toHaveBeenCalledTimes(3)
    f.mockRestore()
  })
  it('retries a dropped connection', async () => {
    const f = jest.spyOn(global, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(ok())
    await expect(call()).resolves.toBeDefined()
    f.mockRestore()
  })
  it('gives up after repeated failures with a clear error', async () => {
    const f = jest.spyOn(global, 'fetch').mockImplementation(async () => busy())
    await expect(call()).rejects.toThrow(/429/)
    f.mockRestore()
  })
})
