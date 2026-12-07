import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code')?.trim().toUpperCase()
  if (!code) return NextResponse.json({ error: 'Missing code' }, { status: 400 })

  const lookup = (columns: string) =>
    supabaseAdmin.from('clients').select(columns).eq('client_code', code).eq('is_active', true).single()

  let { data, error } = await lookup('id, full_name, statement_limit, show_balance')
  if (error && /show_balance|statement_limit/.test(error.message)) {
    // The balance column has not been added yet: log in as before, with no balance.
    ;({ data, error } = await lookup('id, full_name'))
  }

  if (error || !data) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const row = data as unknown as { id: string; full_name: string; statement_limit?: number | null; show_balance?: boolean }

  // The balance is only sent when the admin has switched it on for this applicant and they have a limit.
  let balance: { used: number; limit: number; remaining: number } | null = null
  if (row.show_balance === true && typeof row.statement_limit === 'number') {
    const { count } = await supabaseAdmin
      .from('statements')
      .select('*', { count: 'exact', head: true })
      .eq('client_id', row.id)
    const used = count ?? 0
    balance = { used, limit: row.statement_limit, remaining: Math.max(0, row.statement_limit - used) }
  }

  return NextResponse.json({ full_name: row.full_name, balance })
}
