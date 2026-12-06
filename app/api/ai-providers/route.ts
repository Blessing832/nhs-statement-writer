import { NextResponse } from 'next/server'
import { mistralConfigured } from '@/lib/llm'

// Which AI engines can be chosen on the writing page. Only reports whether a key exists, never the key.
export async function GET() {
  return NextResponse.json({ claude: true, mistral: mistralConfigured() })
}
