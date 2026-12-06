import { supabaseAdmin } from './supabase'
import { MAX_EVIDENCE_CHARS } from './file-text'

const TOTAL_CAP = 10000

// Removes personal identifiers before any document text goes to an AI provider.
export function redactEvidence(text: string, fullName?: string): string {
  // Contact details first, so a name inside an email address is removed whole.
  let out = text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '')
    .replace(/(?:\+?44\s?|\b0)\d[\d\s]{8,12}\d/g, '')
  for (const part of (fullName || '').split(/\s+/).filter(p => p.length > 1)) {
    out = out.replace(new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), 'the candidate')
  }
  return out
    .replace(/\b[A-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/gi, '')
    .replace(/\bPIN\s*(?:number|no\.?)?\s*:?\s*[A-Z0-9]{6,10}\b/gi, '')
    .replace(/\b\d{2}[A-Z]{1,2}\d{3,4}[A-Z]\b/g, '')
    .replace(/(?:date of birth|DOB)\s*:?\s*[\d/.\- A-Za-z]{6,20}/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// The text of the documents on the candidate's profile (band evidence, certificates...), ready to add to
// the writer's request. File names are never included, and the candidate's name is replaced.
export async function loadEvidenceText(clientId: string, fullName?: string): Promise<string> {
  try {
    const { data, error } = await supabaseAdmin
      .from('candidate_files')
      .select('category, extracted_text')
      .eq('client_id', clientId)
      .order('created_at', { ascending: true })
    if (error || !data) return ''
    const parts: string[] = []
    let total = 0
    for (const f of data as Array<{ category: string; extracted_text: string | null }>) {
      const body = redactEvidence((f.extracted_text || '').slice(0, MAX_EVIDENCE_CHARS), fullName)
      if (!body) continue
      const piece = `[${f.category}]\n${body}`
      if (total + piece.length > TOTAL_CAP) break
      parts.push(piece)
      total += piece.length
    }
    return parts.join('\n\n')
  } catch {
    return ''
  }
}
