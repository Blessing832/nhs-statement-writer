import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { supabaseAdmin } from '@/lib/supabase'
import { verifyAdminToken } from '@/lib/auth'
import { extractFileText } from '@/lib/file-text'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const BUCKET = 'candidate-files'
const MAX_BYTES = 10 * 1024 * 1024
const FILE_CATEGORIES = ['Band evidence', 'Certificate', 'Registration (NMC / HCPC)', 'CV', 'Reference', 'Other'] as const
const ALLOWED = /\.(pdf|png|jpe?g|webp|heic|docx?|xlsx?|txt)$/i
const MISSING_TABLE = 'The candidate_files table does not exist yet. Run supabase-migration-candidate-files.sql in the Supabase SQL editor.'

let bucketReady = false
async function ensureBucket() {
  if (bucketReady) return
  const { error } = await supabaseAdmin.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_BYTES })
  // "already exists" is fine
  if (!error || /already exists|duplicate/i.test(error.message)) bucketReady = true
}

const safeName = (n: string) => n.replace(/[^\w.\- ()]/g, '_').replace(/\s+/g, ' ').slice(0, 120) || 'file'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!verifyAdminToken(req)) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { id } = await params

  let { data, error } = await supabaseAdmin
    .from('candidate_files')
    .select('id, category, file_name, storage_path, mime_type, size_bytes, created_at, extracted_text')
    .eq('client_id', id)
    .order('created_at', { ascending: false })
  if (error && /extracted_text/i.test(error.message)) {
    ;({ data, error } = (await supabaseAdmin
      .from('candidate_files')
      .select('id, category, file_name, storage_path, mime_type, size_bytes, created_at')
      .eq('client_id', id)
      .order('created_at', { ascending: false })) as unknown as typeof data extends infer T ? { data: T; error: typeof error } : never)
  }
  if (error) {
    const missing = /relation|does not exist|schema cache/i.test(error.message)
    return NextResponse.json({ error: missing ? MISSING_TABLE : error.message }, { status: missing ? 409 : 500 })
  }

  const files = await Promise.all((data ?? []).map(async (f) => {
    const { data: signed } = await supabaseAdmin.storage.from(BUCKET).createSignedUrl(f.storage_path, 60 * 30, { download: f.file_name })
    const { storage_path: _p, extracted_text: text, ...rest } = f as typeof f & { extracted_text?: string | null }
    void _p
    return { ...rest, url: signed?.signedUrl ?? null, used: !!text && text.trim().length > 0 }
  }))
  return NextResponse.json({ files, categories: FILE_CATEGORIES })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!verifyAdminToken(req)) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { id } = await params

  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  const category = String(form?.get('category') || 'Other')
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: 'Choose a file to upload.' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'That file is over 10 MB. Please upload a smaller one.' }, { status: 400 })
  if (!ALLOWED.test(file.name)) return NextResponse.json({ error: 'Upload a PDF, image, Word, Excel or text file.' }, { status: 400 })
  if (!(FILE_CATEGORIES as readonly string[]).includes(category)) return NextResponse.json({ error: 'Unknown file type.' }, { status: 400 })

  const { data: client } = await supabaseAdmin.from('clients').select('id').eq('id', id).single()
  if (!client) return NextResponse.json({ error: 'Candidate not found.' }, { status: 404 })

  await ensureBucket()
  const name = safeName(file.name)
  const storagePath = `${id}/${crypto.randomUUID()}-${name}`
  const buffer = Buffer.from(await file.arrayBuffer())
  const extracted = await extractFileText(buffer, name)
  const { error: upErr } = await supabaseAdmin.storage.from(BUCKET).upload(storagePath, buffer, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  })
  if (upErr) return NextResponse.json({ error: `Upload failed: ${upErr.message}` }, { status: 500 })

  const row = { client_id: id, category, file_name: name, storage_path: storagePath, mime_type: file.type || null, size_bytes: file.size }
  let { data, error } = await supabaseAdmin.from('candidate_files').insert({ ...row, extracted_text: extracted || null }).select('id').single()
  if (error && /extracted_text/i.test(error.message)) {
    // The extra column has not been added yet: keep the file, the writer just cannot read it until the SQL is run.
    ;({ data, error } = await supabaseAdmin.from('candidate_files').insert(row).select('id').single())
  }
  if (error) {
    await supabaseAdmin.storage.from(BUCKET).remove([storagePath])
    const missing = /relation|does not exist|schema cache/i.test(error.message)
    return NextResponse.json({ error: missing ? MISSING_TABLE : error.message }, { status: missing ? 409 : 500 })
  }
  return NextResponse.json({ ok: true, id: data?.id, readable: extracted.length > 0 })
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!verifyAdminToken(req)) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { id } = await params
  const fileId = new URL(req.url).searchParams.get('fileId')
  if (!fileId) return NextResponse.json({ error: 'fileId is required' }, { status: 400 })

  const { data: row } = await supabaseAdmin
    .from('candidate_files').select('storage_path').eq('id', fileId).eq('client_id', id).single()
  if (!row) return NextResponse.json({ error: 'File not found.' }, { status: 404 })

  await supabaseAdmin.storage.from(BUCKET).remove([row.storage_path])
  const { error } = await supabaseAdmin.from('candidate_files').delete().eq('id', fileId).eq('client_id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
