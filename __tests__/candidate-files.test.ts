/** @jest-environment node */
import { NextRequest } from 'next/server'

const uploads: string[] = []
jest.mock('../lib/auth', () => ({ verifyAdminToken: (r: Request) => r.headers.get('x-admin-token') === 'ok' }))
jest.mock('../lib/supabase', () => {
  const table = {
    select: () => table, eq: () => table, single: async () => ({ data: { id: 'c1' } }),
    insert: () => table, delete: () => table, order: async () => ({ data: [], error: null }),
  }
  return { supabaseAdmin: {
    from: () => table,
    storage: { createBucket: async () => ({ error: null }), from: () => ({
      upload: async (p: string) => { uploads.push(p); return { error: null } },
      remove: async () => ({}), createSignedUrl: async () => ({ data: { signedUrl: 'https://x' } }),
    }) },
  } }
})

import { POST, GET } from '../app/api/admin/clients/[id]/files/route'

const ctx = { params: Promise.resolve({ id: 'c1' }) }
const post = (file: File | null, token = 'ok', category = 'Band evidence') => {
  const fd = new FormData()
  if (file) fd.append('file', file)
  fd.append('category', category)
  return POST(new NextRequest('http://t/api', { method: 'POST', body: fd, headers: { 'x-admin-token': token } }), ctx)
}

describe('candidate files upload', () => {
  it('needs the admin token', async () => {
    expect((await post(new File(['x'], 'a.pdf'), 'bad')).status).toBe(401)
    expect((await GET(new NextRequest('http://t/api'), ctx)).status).toBe(401)
  })
  it('rejects missing, wrong-type and oversized files', async () => {
    expect((await post(null)).status).toBe(400)
    expect((await post(new File(['x'], 'run.exe'))).status).toBe(400)
    expect((await post(new File([new Uint8Array(11 * 1024 * 1024)], 'big.pdf'))).status).toBe(400)
    expect((await post(new File(['x'], 'a.pdf'), 'ok', 'Nonsense')).status).toBe(400)
  })
  it('stores a good file under the candidate folder with a safe name', async () => {
    const res = await post(new File(['hello'], '../Band 5 proof.pdf'))
    expect(res.status).toBe(200)
    expect(uploads[0]).toMatch(/^c1\/[0-9a-f-]{36}-[^/]*Band 5 proof\.pdf$/)
    expect(uploads[0].split('/').length).toBe(2)
  })
})
