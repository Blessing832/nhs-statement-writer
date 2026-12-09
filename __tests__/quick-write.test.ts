/** @jest-environment node */
import { NextRequest } from 'next/server'

const calls: Array<Record<string, unknown>> = []
jest.mock('../lib/auth', () => ({ verifyAdminToken: (r: Request) => r.headers.get('x-admin-token') === 'ok' }))
jest.mock('../lib/job-scraper', () => ({ scrapeJobUrl: jest.fn() }))
jest.mock('../lib/claude', () => ({
  detectRegion: jest.requireActual('../lib/claude').detectRegion,
  generateStatement: jest.fn(async (_c: unknown, _j: unknown, opts: Record<string, unknown>) => {
    calls.push(opts)
    return { statement: 'Here is the statement.\n\nI work as a healthcare assistant on a ward and I check observations every shift, and I record them in the notes.\n\nThank you.', previousRoleDuties: [], currentRoleDuties: [], analysis: null, promptRegion: 'england-wales' }
  }),
}))

import { POST } from '../app/api/admin/quick-write/route'
const post = (body: Record<string, unknown>, token = 'ok') =>
  POST(new NextRequest('http://t/api/admin/quick-write', { method: 'POST', headers: { 'x-admin-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const base = { name: 'A', work_history: 'w', jobDescText: 'Band 3 healthcare assistant job with the trust and duties', previousJobTitle: 'Theatre HCA' }

describe('Quick Write uses the same writer as the main page', () => {
  beforeEach(() => { calls.length = 0 })

  it('needs the admin token and a previous job title', async () => {
    expect((await post(base, 'bad')).status).toBe(401)
    expect((await post({ ...base, previousJobTitle: '' })).status).toBe(400)
  })
  it('passes the previous job, the England writer and the start time to the writer', async () => {
    const res = await post({ ...base, previousSpeciality: 'Theatres' })
    expect(res.status).toBe(200)
    expect(calls[0].previousJobTitle).toBe('Theatre HCA')
    expect(calls[0].previousSpeciality).toBe('Theatres')
    expect(calls[0].regionOverride).toBe('england-wales')
    expect(typeof calls[0].startedAt).toBe('number')
    expect(String(calls[0].instructions)).toContain('PREVIOUS ROLE FOR THIS APPLICATION')
  })
  it('removes leftover remarks and refuses Misty when it is not set up', async () => {
    const ok = await (await post(base)).json()
    expect(ok.statement.startsWith('I work as')).toBe(true)
    delete process.env.MISTRAL_API_KEY
    const res = await post({ ...base, aiProvider: 'mistral' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Misty')
  })
  it('returns a readable error, never a blank one, when the writer throws', async () => {
    const claude = jest.requireMock('../lib/claude')
    claude.generateStatement.mockRejectedValueOnce(new Error('boom'))
    const res = await post(base)
    expect(res.status).toBe(500)
    expect((await res.json()).error).toBe('boom')
  })
})
