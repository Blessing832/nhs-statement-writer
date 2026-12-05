// Shared, dependency-free cleaner so the writer's own remarks never reach an applicant,
// on the server, in the cache, after a refresh, or in the browser.

const COMMENTARY_START = /^(?:(?:first|second|third|fourth|fifth|key|main|critical|significant|major|another|final|one more)\s+(?:issue|concern|problem|point|note)s?\b|issues?\b|concerns?\b|before (?:i|writing|we|proceeding)\b|i (?:need|want) to (?:flag|note|point out|raise|clarify|mention)\b|i must (?:flag|note|point out)\b|i (?:cannot|can't|am unable to|am not able to|won't|will not)\b|notes?\s*[:\-]|important\s*[:\-]|warning\s*[:\-]|a (?:few|couple of) (?:issues|concerns|points|things)\b|heads[- ]up|here(?:'s| is| are) (?:the|your|a)\b|below is\b|statement\s*:)/i

// References to the writer's own instructions. These never appear in a real statement.
const META_TERMS = /\b(?:JOB TITLE RULE|ROLE MATCH|CREDENTIAL RULE|SCENARIO RULE|GROUNDING RULE|MOMENTS fields?|MOMENTS section|JOB section|CANDIDATE section|TRUST section|BUDGET block)\b|\b(?:my instructions|the prompt|these constraints|as instructed)\b|\bI will (?:use|apply|construct|treat|follow|read)\b/

const STATEMENT_OPENING = /^(?:I|My|As|Having|With|Since|Currently|After|Over|In)\b/

const probe = (p: string) => p.trim().replace(/^[#>*_\s-]+/, '')
const wordsIn = (p: string) => p.trim().split(/\s+/).filter(Boolean).length
const isCommentary = (p: string) =>
  COMMENTARY_START.test(probe(p)) || META_TERMS.test(p) || /^[-_=*]{3,}$/.test(p.trim())
const isOpening = (p: string) => !isCommentary(p) && STATEMENT_OPENING.test(probe(p)) && wordsIn(p) >= 20

export function stripLeadingCommentary(text: string): { statement: string; removed: string } {
  const paras = text.split(/\n\s*\n/)
  let k = paras.findIndex(isOpening)

  if (k === -1) {
    // No clear opening paragraph: remove only the leading paragraphs that are clearly remarks.
    k = 0
    while (k < paras.length && isCommentary(paras[k])) k++
    if (k >= paras.length) return { statement: '', removed: text.trim() }
  }

  if (k === 0) return { statement: text, removed: '' }
  const head = paras.slice(0, k)
  // A leading title or label that is not a remark is left alone.
  if (!head.some(isCommentary)) return { statement: text, removed: '' }
  return { statement: paras.slice(k).join('\n\n').trim(), removed: head.join('\n\n').trim() }
}

// Dashes and spaced hyphens never belong in a statement. Run this after every step that can rewrite text,
// because a model rewrite can bring them back ("records—both", "Assistant - in Acute").
export function cleanPunctuation(text: string): string {
  return text
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[–—]\s*/g, ', ')
    .replace(/[ \t]+-[ \t]+/g, ', ')
    .replace(/,\s*,/g, ',')
    .replace(/[ \t]+,/g, ',')
    .replace(/[ \t]{2,}/g, ' ')
}

// Sentences that repeat a long run (9+ words) of a criterion word for word. Such a sentence claims
// the criterion instead of showing evidence for it.
export function findCriterionEchoes(sentences: string[], criteria: string[]): string[] {
  const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
  const runs = new Set<string>()
  for (const c of criteria) {
    const w = words(c)
    for (let i = 0; i + 9 <= w.length; i++) runs.add(w.slice(i, i + 9).join(' '))
  }
  if (runs.size === 0) return []
  return sentences.filter(sentence => {
    const w = words(sentence)
    for (let i = 0; i + 9 <= w.length; i++) if (runs.has(w.slice(i, i + 9).join(' '))) return true
    return false
  })
}

// A list of three single words ("inclusive, kind and hard working" style). The writer may use two in a
// statement; every one after that is returned so it can be rewritten.
export function findTripleLists(sentences: string[], allowed = 2): string[] {
  const triple = /\b[a-z]{3,}, [a-z]{3,},? and [a-z]{3,}\b/i
  const found = sentences.filter(s => triple.test(s))
  return found.slice(allowed)
}

// True when the body paragraphs are all roughly the same length, which reads as machine-made.
export function isUniformLength(lengths: number[]): boolean {
  if (lengths.length < 4) return false
  const max = Math.max(...lengths)
  const min = Math.min(...lengths)
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length
  return max - min <= 30 && mean >= 70
}
