/** @jest-environment node */
import { NextRequest } from 'next/server'

let clientRow: Record<string, unknown> | null = null
let clientError: { message: string } | null = null
let used = 0
let columnMissing = false

jest.mock('../lib/supabase', () => {
  const make = (table: string) => {
    const q: Record<string, unknown> = {}
    let cols = ''
    q.select = (c: string, opts?: unknown) => { cols = c; void opts; return q }
    q.eq = () => q
    q.single = async () => {
      if (columnMissing && /show_balance/.test(cols)) return { data: null, error: { message: 'column clients.show_balance does not exist' } }
      return { data: clientRow, error: clientError }
    }
    q.then = (res: (v: unknown) => unknown) => res({ count: used })
    void table
    return q
  }
  return { supabaseAdmin: { from: make } }
})

import { GET } from '../app/api/client-info/route'
const get = async () => (await GET(new NextRequest('http://t/api/client-info?code=abc'))).json()

describe('statement balance on login', () => {
  beforeEach(() => { used = 3; columnMissing = false; clientError = null })

  it('shows the balance only when the admin switched it on and there is a limit', async () => {
    clientRow = { id: 'c1', full_name: 'A B', statement_limit: 10, show_balance: true }
    expect((await get()).balance).toEqual({ used: 3, limit: 10, remaining: 7 })
  })
  it('hides it when the switch is off', async () => {
    clientRow = { id: 'c1', full_name: 'A B', statement_limit: 10, show_balance: false }
    expect((await get()).balance).toBeNull()
  })
  it('hides it for unlimited applicants', async () => {
    clientRow = { id: 'c1', full_name: 'A B', statement_limit: null, show_balance: true }
    expect((await get()).balance).toBeNull()
  })
  it('never shows a negative balance', async () => {
    used = 12
    clientRow = { id: 'c1', full_name: 'A B', statement_limit: 10, show_balance: true }
    expect((await get()).balance.remaining).toBe(0)
  })
  it('still logs in when the balance column has not been added', async () => {
    columnMissing = true
    clientRow = { id: 'c1', full_name: 'A B' }
    const body = await get()
    expect(body.full_name).toBe('A B')
    expect(body.balance).toBeNull()
  })
  it('does not send the internal id or limit to the browser', async () => {
    clientRow = { id: 'c1', full_name: 'A B', statement_limit: 10, show_balance: true }
    const body = await get()
    expect(body.id).toBeUndefined()
    expect(body.statement_limit).toBeUndefined()
  })
})
