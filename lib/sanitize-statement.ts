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
// Recruiters are told that over-used semicolons are a sign of AI writing, so a statement has none: each one becomes
// a full stop and the next word is capitalised.
export function removeSemicolons(text: string): string {
  return text.replace(/\s*;\s*([a-z])/g, (_m, c: string) => `. ${c.toUpperCase()}`).replace(/\s*;\s*/g, '. ')
}

// Contractions mix a casual voice into a formal statement, which reads as inconsistent. Common ones are written out.
export function expandContractions(text: string): string {
  return text
    .replace(/\b([Cc])an[’']t\b/g, '$1annot')
    .replace(/\b([Ww])on[’']t\b/g, '$1ill not')
    .replace(/\b([Ss])han[’']t\b/g, '$1hall not')
    .replace(/\b(\w+)n[’']t\b/g, '$1 not')
    .replace(/\b(I)[’']m\b/g, '$1 am')
    .replace(/\b(I|we|you|they|[Ww]e|[Tt]hey|[Yy]ou)[’']ve\b/g, '$1 have')
    .replace(/\b(we|you|they|[Ww]e|[Tt]hey|[Yy]ou)[’']re\b/g, '$1 are')
    .replace(/\b(I|we|you|they|it|[Ww]e|[Tt]hey|[Yy]ou)[’']ll\b/g, '$1 will')
}

// Phrases that must survive clean-up exactly as written (education criteria copied from the person specification,
// which can hold a spaced hyphen such as "GCSE level A - C").
export function cleanPunctuation(text: string, protect: string[] = []): string {
  const keep = protect.filter(p => p.trim().length > 3).sort((a, b) => b.length - a.length)
  let work = text
  const slots: string[] = []
  keep.forEach(p => {
    let at = work.indexOf(p)
    while (at !== -1) {
      const token = `\uE000${slots.length}\uE001`
      slots.push(p)
      work = work.slice(0, at) + token + work.slice(at + p.length)
      at = work.indexOf(p, at + token.length)
    }
  })
  const cleaned = cleanPunctuationPlain(work)
  return cleaned.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => slots[Number(i)] ?? '')
}

function cleanPunctuationPlain(text: string): string {
  return expandContractions(removeSemicolons(text))
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[–—]\s*/g, ', ')
    .replace(/[ \t]+-[ \t]+/g, ', ')
    .replace(/[ \t]+-(?=[.,;:!?)]|[ \t]*$)/gm, '')
    .replace(/,\s*,/g, ',')
    .replace(/[ \t]+,/g, ',')
    .replace(/[ \t]{2,}/g, ' ')
}

// What a recruiter's AI-writing check looks for, measured on a finished statement.
export function aiTellReport(text: string): { semicolons: number; contractions: number; longSentences: number; longest: number; avgWords: number } {
  const sentences = (text.match(/[^.!?]+[.!?]+/g) ?? []).map(x => x.trim()).filter(Boolean)
  const lens = sentences.map(x => x.split(/\s+/).length)
  return {
    semicolons: (text.match(/;/g) ?? []).length,
    contractions: (text.match(/\b\w+(?:n[’']t|[’'](?:m|ve|re|ll))\b/g) ?? []).length,
    longSentences: lens.filter(n => n > 32).length,
    longest: Math.max(0, ...lens),
    avgWords: lens.length ? Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) : 0,
  }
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

// Procedures and competencies that need training or sign-off. They may only appear when the candidate's
// own profile (or something they ticked) mentions them.
const COMPETENCY_TERMS: Array<[string, RegExp]> = [
  ['venepuncture', /venepunct/i],
  ['cannulation', /cannul|iv access|intravenous access/i],
  ['catheter care', /cathet/i],
  ['urinalysis', /urinalys|urine test/i],
  ['point-of-care testing', /point[- ]of[- ]care/i],
  ['blood glucose testing', /blood glucose|glucometer/i],
  ['ECG', /\becg\b|electrocardio/i],
  ['phlebotomy', /phlebotom/i],
  ['tracheostomy care', /tracheost/i],
  ['NG tube care', /\bng tube|nasogastric/i],
  ['syringe driver', /syringe driver/i],
  ['intravenous therapy', /\bintravenous\b|\biv (?:fluids|drugs?|medication|therapy)/i],
  ['medicines administration', /medic(?:ine|ation)s? (?:administration|round)|administer(?:ed|ing)? (?:medic|drug)/i],
]

export function findUnbackedCompetencies(sentences: string[], allowedText: string): Array<{ sentence: string; terms: string[] }> {
  const out: Array<{ sentence: string; terms: string[] }> = []
  for (const sentence of sentences) {
    const terms = COMPETENCY_TERMS.filter(([, re]) => re.test(sentence) && !re.test(allowedText)).map(([label]) => label)
    if (terms.length) out.push({ sentence, terms })
  }
  return out
}

// A certificate or diploma named in the opening and again later. It belongs only under Qualifications and Requirements.
export function findRepeatedQualifications(paragraphs: string[], qualifications: string[]): string[] {
  const kinds = /\b(certificate|diploma|nvq|gcse|degree|bsc|msc|ba)\b/i
  const quals = qualifications.map(q => q.trim()).filter(q => q.length >= 8 && q.length <= 80 && kinds.test(q))
  const found = new Set<string>()
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const q of quals) {
    const re = new RegExp(escape(q), 'i')
    const where = paragraphs.map((p, i) => (re.test(p) ? i : -1)).filter(i => i >= 0)
    if (where.length >= 2 && where[0] === 0) {
      for (const sentence of paragraphs[0].match(/[^.!?]+[.!?]*/g) ?? []) if (re.test(sentence)) found.add(sentence.trim())
    }
  }
  return [...found]
}

const MEASURE = /\b\d+(?:\.\d+)?\s?(?:mmhg|mmol(?:\/l)?|mls?|litres?|kg|degrees|bpm|breaths|beats|minutes?|mins?|hours?|beds?|patients?|times|per minute)\b|\b\d{2,3}\/\d{2,3}\b|\d\s?(?:°c|%)|\b\d+[- ]bed\b/i
const TOOL = /\b(chart|oximeter|thermometer|sphygmomanometer|blood pressure (?:machine|cuff|monitor)|hoist|sling|monitor|scales|glucometer|commode|bed ?rail|call bell|handover sheet|hand gel|ppe|gloves|apron|trolley|news2|pews|sbar|waterlow|must tool|emis|systmone|nhims|microsoft word|excel|telephone|bleep|stethoscope|wheelchair|walking frame|pressure[- ]relieving|fluid balance|electronic record|record system)\b/i

// Body paragraphs with no measurement and no named tool or equipment. Returns indexes into `paragraphs`.
export function findParagraphsLackingSpecifics(paragraphs: string[]): number[] {
  const isHeading = (p: string) => p.trim().split(/\s+/).length < 10 && !/[.!?]$/.test(p.trim())
  const content = paragraphs.map((p, i) => ({ p, i })).filter(x => x.p.trim() && !isHeading(x.p))
  const body = content.slice(1, -1)
  const out: number[] = []
  for (const { p, i } of body) {
    // the plain qualification lines are not scenes
    let h = i - 1
    while (h >= 0 && !paragraphs[h].trim()) h--
    if (h >= 0 && isHeading(paragraphs[h]) && /qualif|requirement/i.test(paragraphs[h])) continue
    if (p.trim().split(/\s+/).length < 55) continue
    // A talking, listening or safeguarding scene is not given a tool just to have one.
    const practical = /\b(observations?|vital signs?|hoist|transfer(?:red)?|dress(?:ing|ed)|wound|medicat\w+|equipment|catheter|swab|samples?|specimens?|theatre|instruments?|moving and handling|manual handling|washed?|feeding|pressure)\b/i.test(p)
    const conversational = /\b(sat (?:beside|with)|listened|open questions|safeguarding|distress(?:ed)?|anxious|feelings|upset|reassur\w+|best-interests|conversation|told me)\b/i.test(p)
    if (conversational && !practical) continue
    if (!MEASURE.test(p) && !TOOL.test(p)) out.push(i)
  }
  return out
}

// Paragraphs that are only a line or two (not a heading, a list line or the closing "Thank you."). A statement
// built from these reads like a form; they belong inside a full paragraph.
export function findShortParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(p => {
      const words = p.split(/\s+/).filter(Boolean).length
      if (words < 8 || words >= 45) return false
      if (/^thank you\.?$/i.test(p)) return false
      if (!/[.!?]$/.test(p)) return false
      if (p.includes('\n')) return false
      return true
    })
}

// Education and qualification criteria (GCSEs, NVQs, diplomas, degrees, "training and development"). These must be
// worded exactly as the person specification words them.
export function isEducationCriterion(text: string): boolean {
  const t = text.trim()
  if (t.split(/\s+/).length > 25) return false
  return /\b(GCSEs?|NVQs?|diplomas?|degrees?|certificates?|qualifications?|A[- ]levels?|BTEC|apprenticeships?|education|level\s*\d|training\s*(?:&|and)\s*development)\b/i.test(t)
}

// Word for word: only capitals, spacing, curly quotes and a final full stop are ignored. Brackets, commas and "&" must match.
const normWording = (t: string) => t.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.:;]+$/, '').trim()

// The criteria whose exact wording is not in the statement word for word.
export function criteriaMissingExactWording(statement: string, criteria: string[]): string[] {
  const body = normWording(statement)
  return criteria.filter(c => !body.includes(normWording(c)))
}

// Counts the figures in a text (times, readings, counts, quantities). Years, bands and levels do not count.
export function countFigures(text: string): number {
  const cleaned = text
    .replace(/\b(?:band|level|year|nvq|gcse|news|pews|stage)\s*\d+[a-c]?\b/gi, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
  return (cleaned.match(/\d+(?:[.,:]\d+)*/g) ?? []).length
}

// Confirmed role duties that the statement never touches. A duty counts as shown when enough of its key words
// (matched on their first five letters, so "escalated" matches "escalating") appear in the statement.
const DUTY_STOP = new Set(['about','being','their','there','which','where','while','under','other','those','these','within','between','through','people','person','services','service','support','ensure','ensuring','working','provide','delivering','including','carried','across','using','these','should'])
export function uncoveredDuties(statement: string, duties: string[]): string[] {
  const stems = (t: string) => Array.from(new Set((t.toLowerCase().match(/[a-z]{5,}/g) ?? []).filter(w => !DUTY_STOP.has(w)).map(w => w.slice(0, 5))))
  const have = new Set(stems(statement))
  return duties.filter(d => {
    const k = stems(d)
    if (k.length < 2) return false
    const hit = k.filter(x => have.has(x)).length
    return hit < Math.max(2, Math.ceil(k.length * 0.4))
  })
}

// Does an answer tell a moment (a time or occasion plus a patient, shift, procedure or place), or only list duties?
export function hasScene(answer: string): boolean {
  const sentences = answer.match(/[^.!?]+[.!?]+/g) ?? []
  return sentences.some(sn =>
    /\b(during|on (?:a|one|the)|one (?:morning|afternoon|evening|night|day|shift)|when|while|after|last (?:week|month|year)|once|early one|that (?:morning|day|night|shift))\b/i.test(sn) &&
    /\b(shift|morning|afternoon|evening|night|day|patient|child|children|service user|resident|procedure|theatre|ward|unit|case|handover|surgeon|doctor|nurse|consent|alarm|family|relative)\b/i.test(sn) &&
    /\b(I (?:\w+ed|noticed|saw|found|took|made|told|asked|wrote|ran|checked|held|led|put|set|got|spoke|called|read|kept|stopped|paused|reported|escalated))\b/.test(sn)
  )
}

// A plain fact requirement (registration, degree, diploma, licence) does not need a scene.
export function isFactualRequirement(text: string): boolean {
  return /\b(registered|registration|NMC|HCPC|GMC|licen[cs]e|DBS|degree|diploma|certificate|qualification|GCSE|NVQ|apprenticeship)\b/i.test(text)
}

// Paragraphs that start the same way as an earlier paragraph ("During a...", "On one..."). Returns the first sentence
// of each later repeat, so it can be reworded. The opening paragraph and the closing are left alone.
export function findRepeatedOpeners(text: string): string[] {
  const paras = text.split(/\n\s*\n/).map(p => p.trim()).filter(p => p && !/^thank you\.?$/i.test(p))
  const out: string[] = []
  const seen = new Map<string, number>()
  const key = (p: string) => p.split(/\s+/).slice(0, 2).join(' ').toLowerCase().replace(/[^a-z ]/g, '')
  paras.slice(1, -1).forEach(p => {
    if (p.split(/\s+/).length < 30) return
    const k = key(p)
    const first = k.split(' ')[0]
    const generic = ['during', 'on one', 'on a', 'one morning', 'one day', 'when i'].includes(first) || ['on one', 'on a'].includes(k)
    const id = generic ? first : k
    seen.set(id, (seen.get(id) ?? 0) + 1)
    if ((seen.get(id) ?? 0) >= 2) {
      const sentence = (p.match(/[^.!?]+[.!?]+/) ?? [p])[0].trim()
      out.push(sentence)
    }
  })
  return out
}

// Ticked criteria that the statement never touches. A criterion counts as shown when at least half of its key words
// (matched on their first four letters) appear. Used to write one more scene that covers what is missing.
const CRIT_STOP = new Set(['able','with','from','that','this','have','able','work','working','experience','knowledge','skills','ability','good','also','level'])
export function uncoveredCriteria(statement: string, criteria: string[]): string[] {
  const stems = (t: string) => Array.from(new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter(w => !CRIT_STOP.has(w)).map(w => w.slice(0, 4))))
  const have = new Set(stems(statement))
  return criteria.filter(c => {
    const k = stems(c)
    if (k.length === 0) return false
    const hit = k.filter(x => have.has(x)).length
    return hit < Math.max(1, Math.ceil(k.length * 0.5))
  })
}

// A statement always ends with "Thank you." on its own line.
export function ensureThankYou(text: string): string {
  const t = text.trimEnd()
  if (/thank you\.?\s*$/i.test(t)) return t.replace(/\s*thank you\.?\s*$/i, '\n\nThank you.')
  return `${t}\n\nThank you.`
}

// Three or more sentences in a row that all start with "I" read as a list. Returns the second and later sentences of each run.
export function findRepeatedISentences(text: string): string[] {
  const out: string[] = []
  for (const para of text.split(/\n\s*\n/)) {
    const sentences = (para.match(/[^.!?]+[.!?]+/g) ?? []).map(x => x.trim())
    let run = 0
    sentences.forEach((sn, i) => {
      if (/^I\s/.test(sn)) { run++; if (run >= 3) out.push(sn, sentences[i - 1]) } else run = 0
    })
  }
  return Array.from(new Set(out))
}

// A sentence with no subject ("Took vital signs for a patient."), which reads as notes and not as a person writing.
export function findSubjectlessSentences(text: string): string[] {
  const out: string[] = []
  for (const para of text.split(/\n\s*\n/)) {
    if (para.split(/\s+/).length < 40) continue
    for (const sn of (para.match(/[^.!?]+[.!?]+/g) ?? []).map(x => x.trim())) {
      const verbStart = /^[A-Z][a-z]{2,}ed\s/.test(sn) || /^(Took|Made|Gave|Wrote|Ran|Held|Led|Kept|Went|Got|Put|Set|Told|Saw|Found|Began|Brought|Sat|Spoke|Felt|Dealt|Built)\s/.test(sn)
      if (verbStart && !/^(Opened|Concerned|Disclosed|Retired|Experienced|Qualified|Obtained|Completed)\s/.test(sn)) out.push(sn)
    }
  }
  return out
}

// Style 1 statements group their scenes under headings built from the person specification. Counts the headings.
export function countHeadings(text: string): number {
  return text.split(/\n\s*\n|\n/).map(l => l.trim()).filter(l => l && l.split(/\s+/).length <= 12 && !/[.!?:]$/.test(l) && !/^thank you/i.test(l)).length
}
