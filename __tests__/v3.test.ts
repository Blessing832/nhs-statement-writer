import { parseNotesSection, countWordsV3, stripLeadingCommentary, detectJobContext } from '../lib/claude'
import { scanBanned } from '../lib/bannedWords'
import { verifyCriteriaV3 } from '../lib/verify-criteria'

// ── NOTES parsing ─────────────────────────────────────────────────────────────

describe('parseNotesSection', () => {
  const sampleNotes = `TITLE CHECK: MATCH — statement uses "Staff Nurse" which matches the advertised title

GAPS:
• E3: Manual handling — candidate did not provide a specific scenario
• E7: Driving licence — candidate does not hold one

COVERAGE:
• E1: Communication skills — evidenced in paragraph 2 with SBAR scenario
• E2: Clinical assessment — evidenced in body with NEWS2 example

QUESTIONS:
• Confirm years of experience at Band 5 level before submission`

  it('parses TITLE CHECK', () => {
    const parsed = parseNotesSection(sampleNotes)
    expect(parsed.titleCheck).toContain('MATCH')
  })

  it('parses GAPS as array', () => {
    const parsed = parseNotesSection(sampleNotes)
    expect(parsed.gaps.length).toBe(2)
    expect(parsed.gaps[0]).toContain('Manual handling')
  })

  it('parses COVERAGE as array', () => {
    const parsed = parseNotesSection(sampleNotes)
    expect(parsed.coverage.length).toBe(2)
    expect(parsed.coverage[0]).toContain('Communication')
  })

  it('parses QUESTIONS as array', () => {
    const parsed = parseNotesSection(sampleNotes)
    expect(parsed.questions.length).toBe(1)
    expect(parsed.questions[0]).toContain('years of experience')
  })

  it('detects MISMATCH in titleCheck', () => {
    const mismatch = parseNotesSection('TITLE CHECK: MISMATCH — used "RN" not "Staff Nurse"\nGAPS:\nNone identified.\nCOVERAGE:\nNone\nQUESTIONS:\nNone.')
    expect(mismatch.titleCheck?.toLowerCase()).toContain('mismatch')
  })

  it('returns empty arrays for missing sections', () => {
    const parsed = parseNotesSection('TITLE CHECK: MATCH')
    expect(parsed.gaps).toEqual([])
    expect(parsed.coverage).toEqual([])
    expect(parsed.questions).toEqual([])
  })
})

// ── Word count ────────────────────────────────────────────────────────────────

describe('countWordsV3', () => {
  it('counts words correctly', () => {
    expect(countWordsV3('Hello world')).toBe(2)
    expect(countWordsV3('  multiple   spaces   ')).toBe(2)
  })

  it('returns 0 for empty string', () => {
    expect(countWordsV3('')).toBe(0)
    expect(countWordsV3('   ')).toBe(0)
  })

  it('handles undefined gracefully', () => {
    expect(countWordsV3(undefined as unknown as string)).toBe(0)
  })
})

// ── Flag-mode filter: criterion phrases untouched ─────────────────────────────

describe('scanBanned - criterion phrase protection logic', () => {
  it('detects "robust" in a plain sentence', () => {
    const hits = scanBanned('I have robust clinical skills.')
    expect(hits.some(h => h.word === 'robust')).toBe(true)
  })

  it('detects "passionate" in a sentence', () => {
    const hits = scanBanned('I am passionate about patient care.')
    expect(hits.some(h => h.word === 'passionate')).toBe(true)
  })

  it('does NOT flag opener-exempt sentences', () => {
    const hits = scanBanned('My career has shaped every aspect of my professional development.')
    expect(hits.length).toBe(0)
  })

  it('detects new regex flag: ps-reference', () => {
    const hits = scanBanned('As per my person specification I have the required skills.')
    expect(hits.some(h => h.word === 'ps-reference')).toBe(true)
  })

  it('detects new regex flag: show-on-my', () => {
    const hits = scanBanned('I will show on my application that I meet all criteria.')
    expect(hits.some(h => h.word === 'show-on-my')).toBe(true)
  })

  it('detects new regex flag: make-sure-noun', () => {
    const hits = scanBanned('I always make sure patients receive timely care.')
    expect(hits.some(h => h.word === 'make-sure-noun')).toBe(true)
  })

  it('does NOT flag make-sure when followed by I', () => {
    const hits = scanBanned('I make sure I document everything correctly.')
    expect(hits.some(h => h.word === 'make-sure-noun')).toBe(false)
  })
})

// ── verifyCriteriaV3 ──────────────────────────────────────────────────────────

describe('verifyCriteriaV3', () => {
  const essential = [
    'Ability to communicate effectively with patients and colleagues',
    'Knowledge of clinical risk assessment frameworks',
  ]
  const desirable = [
    'Experience of working in an acute ward setting',
  ]

  const statement = `
    I communicate effectively with patients and colleagues daily.
    I apply clinical risk assessment frameworks to all patient interactions.
    Thank you.
  `

  it('returns correct IDs: E1, E2, D1', () => {
    const results = verifyCriteriaV3(statement, essential, desirable)
    expect(results.map(r => r.id)).toEqual(['E1', 'E2', 'D1'])
  })

  it('finds E1 and E2 as present', () => {
    const results = verifyCriteriaV3(statement, essential, desirable)
    expect(results.find(r => r.id === 'E1')?.found).toBe(true)
    expect(results.find(r => r.id === 'E2')?.found).toBe(true)
  })

  it('marks D1 as not found when absent', () => {
    const results = verifyCriteriaV3(statement, essential, desirable)
    expect(results.find(r => r.id === 'D1')?.found).toBe(false)
  })

  it('returns sentence location for found criteria', () => {
    const results = verifyCriteriaV3(statement, essential, desirable)
    const e1 = results.find(r => r.id === 'E1')
    expect(e1?.sentence).toBeDefined()
    expect(e1?.sentence?.toLowerCase()).toContain('communicate')
  })

  it('returns correct wording for each criterion', () => {
    const results = verifyCriteriaV3(statement, essential, desirable)
    expect(results[0].wording).toBe(essential[0])
    expect(results[2].wording).toBe(desirable[0])
  })
})

// ── Exact wording check ───────────────────────────────────────────────────────

describe('exact wording preservation in verifyCriteriaV3', () => {
  it('finds exact verbatim criterion phrase', () => {
    const essential = ['effective verbal communication skills']
    const statement = 'I demonstrate effective verbal communication skills in all clinical settings.'
    const results = verifyCriteriaV3(statement, essential, [])
    expect(results[0].found).toBe(true)
  })

  it('does not find criterion when completely absent', () => {
    const essential = ['paediatric oncology nursing']
    const statement = 'I have worked in adult medical wards.'
    const results = verifyCriteriaV3(statement, essential, [])
    expect(results[0].found).toBe(false)
  })
})

// ── Story gate logic ──────────────────────────────────────────────────────────

describe('story gate word count threshold', () => {
  it('countWordsV3 correctly identifies <40 word fields', () => {
    const shortText = 'I handled a difficult patient.'
    expect(countWordsV3(shortText)).toBeLessThan(40)
  })

  it('countWordsV3 correctly identifies >=40 word fields', () => {
    const longText = 'During a night shift on the acute medical ward I was responsible for a patient who had deteriorated rapidly. I escalated using SBAR to the registrar and initiated an emergency response. The patient was stabilised within 20 minutes due to early intervention.'
    expect(countWordsV3(longText)).toBeGreaterThanOrEqual(40)
  })
})

describe('machine-writing tell detection', () => {
  const words = (s: string) => scanBanned(s).map(h => h.word)

  it('flags references to the person specification', () => {
    expect(words('This gives me a grounding across the full range of this person specification.')).toContain('spec-meta')
    expect(words('My Level 3 Diploma is meeting the desirable NVQ Level 3 equivalent.')).not.toEqual([])
    expect(words('I use Word and Excel, covering the IT skills this role requires.')).toContain('spec-meta')
  })

  it('flags stock metaphors', () => {
    expect(words('Safeguarding training has been a consistent thread through my development.')).toContain('stock-metaphor')
    expect(words('I know the documentation processes that underpin safe NHS practice.')).toContain('stock-metaphor')
    expect(words('Working with bank staff has become second nature.')).toContain('stock-metaphor')
  })

  it('flags contrast constructions', () => {
    expect(words('Confidentiality is not an abstract principle; it guides what I say every shift.')).toContain('contrast-not')
    expect(words('That reputation comes from the team delivering care every shift, not from a certificate on a wall.')).toContain('contrast-not')
  })

  it('flags generic openers and lesson endings', () => {
    expect(words('Women arrive at one of the most significant moments of their lives, often anxious.')).toContain('stock-opener')
    expect(words('That experience reinforced my understanding of escalation.')).toContain('lesson-ending')
  })

  it('does not flag plain concrete sentences', () => {
    const plain = [
      'I took observations at 06:00 and told the nurse in charge straight away.',
      'On the ward I support six to eight patients each shift.',
      'I record fluid balances and check medication charts.',
      'My Care Certificate was signed off by my line manager.',
    ]
    for (const s of plain) expect(words(s)).toEqual([])
  })
})

describe('stripLeadingCommentary', () => {
  const opening = 'I work as a Healthcare Support Worker on a 24-bed ward. I have worked there for two years and I note changes early.'

  it('removes numbered issue commentary before the statement', () => {
    const text = `Before writing, I need to flag three issues.\n\nFirst issue: the advert asks for theatre experience.\n\nSecond issue: the role match rule asks me to describe the previous role differently.\n\nThird issue: I cannot invent training.\n\n${opening}\n\nQualifications and Requirements\n\nI hold a Level 3 Diploma.`
    const out = stripLeadingCommentary(text)
    expect(out.statement.startsWith('I work as a Healthcare Support Worker')).toBe(true)
    expect(out.removed).toContain('First issue')
    expect(out.statement).not.toContain('Second issue')
  })

  it('leaves a normal statement untouched, including openings that start with I have / I note', () => {
    const text = `I have worked on a ward for four years and I note changes early.\n\nQualifications\n\nI hold a Level 3 Diploma.`
    const out = stripLeadingCommentary(text)
    expect(out.statement).toBe(text)
    expect(out.removed).toBe('')
  })

  it('handles markdown-bold commentary and divider lines', () => {
    const text = `**Note:** one concern about the advert.\n\n---\n\n${opening}`
    const out = stripLeadingCommentary(text)
    expect(out.statement).toBe(opening)
  })
})

describe('stripLeadingCommentary: real failure from production', () => {
  const screenshot = [
    'I need to flag a significant issue before proceeding, then write the best possible statement within those constraints.',
    'Key issue: The JOB section does not name the organisation, department or contain a job description. The advert page was pasted but the fields are blank. I will use "The Christie NHS Foundation Trust" and treat the role as Theatre Senior Healthcare Assistant, Band 3, in an operating theatre setting. No trust values are stated, so I will use NHS Constitution values as instructed.',
    "Second issue: The candidate's current employer is East and West Healthcare Ltd (Healthcare Assistant) and their previous employer is Victory Medical Centre. Neither is an operating theatre. The JOB TITLE RULE requires me to describe the previous role (Victory Medical Centre) using the advertised job title and speciality. I will apply this rule.",
    "Third issue: MOMENTS fields are all empty. I will construct realistic scenarios consistent with the candidate's real training, skills and setting.",
    'I work as a Healthcare Assistant at East and West Healthcare Ltd, supporting patients across a busy community and care setting. Before this I worked as a Theatre Senior Healthcare Assistant at Victory Medical Centre, where I delivered care in an operating theatre environment across a range of surgical lists. I hold a Level 3 Diploma in Health and Social Care.',
    'Qualifications and Requirements\n\nI hold a Level 3 Diploma in Health and Social Care and the Care Certificate.',
  ].join('\n\n')

  it('keeps only the statement', () => {
    const { stripLeadingCommentary: strip } = require('../lib/sanitize-statement')
    const out = strip(screenshot)
    expect(out.statement.startsWith('I work as a Healthcare Assistant')).toBe(true)
    expect(out.statement).not.toMatch(/issue|JOB TITLE RULE|MOMENTS|flag/i)
    expect(out.removed).toContain('Key issue')
    expect(out.removed).toContain('Third issue')
  })

  it('returns an empty statement when the reply is only remarks', () => {
    const { stripLeadingCommentary: strip } = require('../lib/sanitize-statement')
    const out = strip('I cannot write this statement as asked.\n\nKey issue: the advert is blank.')
    expect(out.statement).toBe('')
    expect(out.removed).toContain('Key issue')
  })

  it('does not touch a real statement that starts with a heading-like first line or a common opening', () => {
    const { stripLeadingCommentary: strip } = require('../lib/sanitize-statement')
    const real = 'I currently work as a Healthcare Support Worker within an acute inpatient mental health unit at West London NHS Trust, supporting patients with complex needs across a 24-bed ward and working closely with the nursing team every day.\n\nClinical Experience\n\nIn my current role I take observations and record them.'
    expect(strip(real).statement).toBe(real)
  })
})

describe('application question parsing', () => {
  const { parseApplicationQuestions, splitAnswers } = require('../lib/application-questions')

  const section1 = `Qualifications\n• Vocational healthcare qualification at level 3 or equivalent experience.\n• Completed Fundamental Care Certificate\n• Evidence of competency in band 3 clinical skills.\nHow do you meet these essential criteria?*`
  const section2 = `Experience\n- Experience of working in a healthcare environment, undertaking a range of clinical commitments.\n- Experience of working with a multi-disciplinary team\nHow do you meet these essential criteria?*`

  it('keeps every requirement of a pasted section and drops the form prompt', () => {
    const [q] = parseApplicationQuestions(`1. ${section1}`)
    expect(q.title).toBe('Qualifications')
    expect(q.requirements).toEqual([
      'Vocational healthcare qualification at level 3 or equivalent experience.',
      'Completed Fundamental Care Certificate',
      'Evidence of competency in band 3 clinical skills.',
    ])
  })

  it('splits several sections and works without bullet characters', () => {
    const plain = section2.replace(/- /g, '')
    const qs = parseApplicationQuestions(`1. ${section1}\n\n2. ${plain}`)
    expect(qs).toHaveLength(2)
    expect(qs[1].title).toBe('Experience')
    expect(qs[1].requirements).toHaveLength(2)
  })

  it('treats a single-line question as one requirement', () => {
    const [q] = parseApplicationQuestions('1. Describe a time you supported a distressed patient.')
    expect(q.requirements).toHaveLength(1)
  })

  it('does not split on numbers that are not the next question', () => {
    const qs = parseApplicationQuestions('1. Skills\n\n3. Basic IT skills\n2. Another line')
    expect(qs).toHaveLength(1)
  })

  it('splits answers back by their Question headings', () => {
    const text = 'Question 1: Qualifications\n\nI hold a Level 3 Diploma.\n\nQuestion 2: Experience\n\nI work on a ward.'
    const blocks = splitAnswers(text, 2)
    expect(blocks).toHaveLength(2)
    expect(blocks[1]).toContain('I work on a ward')
    expect(splitAnswers(text, 3)).toBeNull()
  })
})

describe('cleanDuties', () => {
  const { cleanDuties } = require('../lib/claude')
  const duty = 'Delivered direct clinical care and administrative support to children and young people attending designated outpatient clinics, ensuring each appointment ran safely.'

  it('drops a hospital name tag line from the top of the list', () => {
    expect(cleanDuties(['(Victory Medical Centre):', duty])).toEqual([duty])
  })

  it('removes a bracketed employer tag from the front of a duty', () => {
    expect(cleanDuties([`(Victory Medical Centre): ${duty}`])).toEqual([duty])
  })

  it('leaves normal duties unchanged', () => {
    expect(cleanDuties([duty, duty])).toEqual([duty, duty])
  })
})

describe('job context detection', () => {
  it('detects a Welsh health board and a children\'s role', () => {
    const ctx = detectJobContext({
      jobTitle: 'Healthcare Support Worker, Children\'s Outpatients',
      organisation: 'Aneurin Bevan University Health Board',
      rawText: 'Supporting children and young people attending designated clinics across Gwent.',
    })
    expect(ctx.country).toBe('Wales')
    expect(ctx.children).toBe(true)
    expect(ctx.patientGroup).toMatch(/PEWS/)
  })

  it('treats an ordinary English adult ward as England and adults', () => {
    const ctx = detectJobContext({
      jobTitle: 'Healthcare Assistant, Medical Ward',
      organisation: 'Royal Meadow NHS Foundation Trust',
      rawText: 'You will care for adult patients. Safeguarding children training is mandatory.',
    })
    expect(ctx.country).toBe('England')
    expect(ctx.children).toBe(false)
  })

  it('does not call a role Welsh because the advert says England and Wales once', () => {
    const ctx = detectJobContext({ jobTitle: 'Band 3 HCA', organisation: 'Some NHS Trust', rawText: 'We recruit across England and Wales.' })
    expect(ctx.country).toBe('England')
  })
})

describe('writer prompts carry the accuracy rules', () => {
  const { getEnglandWalesV3Prompt } = require('../lib/prompts/england-wales-v3')
  const { getEnglandWalesQuestionsPrompt } = require('../lib/prompts/england-wales-questions')

  it('includes PEWS, Wales and consistency rules in both prompts', () => {
    for (const p of [getEnglandWalesV3Prompt(), getEnglandWalesQuestionsPrompt()]) {
      expect(p).toContain('PEWS')
      expect(p).toContain('All Wales Induction Framework')
      expect(p).not.toContain('${SHARED_ACCURACY_RULES}')
    }
  })

  it('aligns only the previous workplace to the advertised role and keeps the current role', () => {
    for (const p of [getEnglandWalesV3Prompt(), getEnglandWalesQuestionsPrompt()]) {
      expect(p).toMatch(/PREVIOUS workplace/)
      expect(p).toMatch(/CURRENT role/)
      expect(p).not.toContain('Never reword a past job title')
    }
  })

  it('lets scenarios be written to suit the job and does not restrict skills to those listed', () => {
    const v3 = getEnglandWalesV3Prompt()
    expect(v3).toContain('write a realistic scenario')
    expect(v3).not.toContain('Every example is real')
    expect(v3).not.toContain('Never claim a skill or training the candidate has not listed')
  })
})

describe('new phrase detectors', () => {
  const words = (s: string) => scanBanned(s).map(h => h.word)
  it('flags stock phrases, genuine, and echoes of the specification', () => {
    expect(words('Respect ran through every part of my work.')).toContain('banned-phrase')
    expect(words('I take a genuine interest in my patients.')).toContain('genuine')
    expect(words('Welsh is listed as a desirable skill and I am willing to learn.')).toContain('spec-echo')
  })
})

describe('previous job title typed on the form', () => {
  const { getEnglandWalesV3Prompt } = require('../lib/prompts/england-wales-v3')
  const { getEnglandWalesQuestionsPrompt } = require('../lib/prompts/england-wales-questions')
  const { ensurePreviousTitle } = require('../lib/claude')

  it('tells both writers to use the typed title as the previous workplace title everywhere', () => {
    for (const p of [getEnglandWalesV3Prompt(), getEnglandWalesQuestionsPrompt()]) {
      expect(p).toContain('PREVIOUS JOB TITLE')
      expect(p).toMatch(/word for word/)
    }
    expect(getEnglandWalesV3Prompt()).toMatch(/duties list/)
    expect(getEnglandWalesV3Prompt()).toMatch(/never use two different titles/i)
  })

  it('leaves a statement alone when the title is already in it', async () => {
    const text = 'I worked as a Theatre Senior Healthcare Assistant at Victory Medical Centre.\n\nSecond paragraph.'
    expect(await ensurePreviousTitle(text, { work_history: 'Previous: Victory Medical Centre' }, 'theatre senior healthcare assistant', undefined, 'x')).toBe(text)
  })

  it('does nothing when no title was given', async () => {
    const text = 'I worked on a ward.'
    expect(await ensurePreviousTitle(text, { work_history: '' }, undefined, undefined, 'x')).toBe(text)
  })
})

describe('publicAnalysis', () => {
  const { publicAnalysis } = require('../lib/public-analysis')
  const full = {
    jobSummary: 'A ward role',
    essentialCriteria: ['A', 'B'],
    desirableCriteria: ['C'],
    criteriaMethods: { A: 'A' },
    keyDuties: ['d'],
    storyWarning: 'This candidate has a thin profile',
    meetsAllEssential: true,
    notes: 'GAPS: ...',
    potentialGaps: ['E3'],
    hasTitleMismatch: true,
  }

  it('sends an applicant only the criteria list and role overview', () => {
    const out = publicAnalysis(full, false)
    expect(Object.keys(out).sort()).toEqual(['criteriaMethods', 'desirableCriteria', 'essentialCriteria', 'jobSummary', 'keyDuties'])
    expect(JSON.stringify(out)).not.toMatch(/thin profile|GAPS/)
  })

  it('sends admin the same plain list: no notes, gaps, questions or warnings', () => {
    const out = publicAnalysis(full, true)
    expect(Object.keys(out).sort()).toEqual(['criteriaMethods', 'desirableCriteria', 'essentialCriteria', 'jobSummary', 'keyDuties'])
    expect(JSON.stringify(out)).not.toMatch(/thin profile|GAPS|notesParsed|questions/)
  })

  it('handles no analysis', () => {
    expect(publicAnalysis(null, false)).toBeNull()
  })
})

describe('criteria checklist: request validation', () => {
  const { normaliseConfirmed } = require('../lib/extract-criteria')

  it('keeps ticks and examples, drops examples on unticked criteria, and caps lengths', () => {
    const out = normaliseConfirmed({
      essential: [
        { text: 'Basic IT skills', method: 'A', ticked: true, example: '  I use EMIS  daily. ' },
        { text: 'Venepuncture', ticked: false, example: 'should be ignored' },
        { text: 'x'.repeat(900), ticked: true },
      ],
      desirable: [{ text: 'Welsh language', ticked: 'yes' }],
      trustValues: ['Kind', '', 'Respectful'],
    })
    expect(out.essential[0]).toMatchObject({ text: 'Basic IT skills', ticked: true, example: 'I use EMIS daily.' })
    expect(out.essential[1]).toMatchObject({ ticked: false, example: undefined })
    expect(out.essential[2].text.length).toBe(500)
    expect(out.desirable[0].ticked).toBe(false)
    expect(out.trustValues).toEqual(['Kind', 'Respectful'])
  })

  it('rejects empty or malformed input', () => {
    expect(normaliseConfirmed(null)).toBeNull()
    expect(normaliseConfirmed({ essential: [], desirable: [] })).toBeNull()
    expect(normaliseConfirmed('nope')).toBeNull()
  })
})

describe('criteria checklist: what the writer is told', () => {
  const { buildV3UserPrompt } = require('../lib/claude')
  const client = { work_history: 'Current: A\nPrevious: B', qualifications: '', skills: '', background: '' }
  const job = { jobTitle: 'HCA', organisation: 'Trust', rawText: 'Band 3 role', jobDescription: '', personSpec: '', source: 'manual' }
  const essential = ['Basic IT skills', 'Level 3 Diploma in Health and Social Care', 'Honest and trustworthy']

  it('tags ticked and unticked criteria and passes the own example through', () => {
    const text = buildV3UserPrompt(client, job, essential, [], { style: '1' }, undefined, {
      methods: { 'Level 3 Diploma in Health and Social Care': 'C' },
      trustValues: [],
      confirmation: {
        'Basic IT skills': { ticked: true, example: 'I update EMIS notes on every shift' },
        'Level 3 Diploma in Health and Social Care': { ticked: false },
        'Honest and trustworthy': { ticked: true },
      },
    })
    expect(text).toContain('E1. Basic IT skills [METHOD: A] [CONFIRMED]')
    expect(text).toContain('Candidate\'s own example: "I update EMIS notes on every shift"')
    expect(text).toContain('E2. Level 3 Diploma in Health and Social Care [METHOD: C] [NOT CONFIRMED]')
    expect(text).toContain('E3. Honest and trustworthy [METHOD: A] [CONFIRMED]')
  })

  it('does not list an unticked qualification as a line to state, and keeps the full target', () => {
    const text = buildV3UserPrompt(client, job, essential, [], { style: '1' }, undefined, {
      methods: { 'Level 3 Diploma in Health and Social Care': 'C' },
      confirmation: {
        'Basic IT skills': { ticked: true },
        'Level 3 Diploma in Health and Social Care': { ticked: false },
        'Honest and trustworthy': { ticked: true },
      },
    })
    const factual = text.split('=== SHORT FACTUAL CRITERIA ===')[1]?.split('===')[0] ?? ''
    // An unticked qualification is not stated as a held line; it appears only in the "willing to work towards" list.
    expect(factual.split('Not held by the candidate')[0]).not.toContain('Level 3 Diploma')
    expect(factual).toContain('I am willing to work towards')
    expect(text).toContain('TOTAL TARGET: 1,350 words')
    expect(text).toContain('Do not claim anything')
  })

  it('writes as before when nothing has been ticked or untagged', () => {
    const text = buildV3UserPrompt(client, job, essential, [], { style: '1' }, undefined, { methods: {} })
    expect(text).not.toContain('[CONFIRMED]')
    expect(text).toContain('TOTAL TARGET: 1,350 words')
  })
})

describe('writer prompts know about the checklist', () => {
  const { getEnglandWalesV3Prompt } = require('../lib/prompts/england-wales-v3')
  const { getEnglandWalesQuestionsPrompt } = require('../lib/prompts/england-wales-questions')
  it('has a confirmed criteria rule in both', () => {
    expect(getEnglandWalesV3Prompt()).toContain('CONFIRMED CRITERIA RULE')
    expect(getEnglandWalesV3Prompt()).toContain('[NOT CONFIRMED]')
    expect(getEnglandWalesQuestionsPrompt()).toContain('NOT CONFIRMED')
  })
})

describe('evidence, not claims: detectors from the reviewed statement', () => {
  const words = (s: string) => scanBanned(s, { all: true }).map(h => h.word)
  const { cleanPunctuation, findCriterionEchoes } = require('../lib/sanitize-statement')

  it('flags absolutes, habit claims and claim endings', () => {
    expect(words('I acted within my scope and worked within Trust policies at all times.')).toContain('at all times')
    expect(words('Maintaining accurate records has been consistent across my roles.')).toContain('claim-phrase')
    expect(words('This approach to monitoring, recording, and timely escalation ensures observations are acted upon without delay.')).toContain('claim-ending')
    expect(words('I make a point of asking about individual preferences.')).toContain('claim-phrase')
  })

  it('flags the wrong GCSE grade, assumed internal or external status, and DBS claims', () => {
    expect(words('GCSE Mathematics (Equivalent): Credit.')).toContain('gcse-credit')
    expect(words('The Trust Band 2 Competency document does not apply as I am an external candidate.')).toContain('internal-external')
    expect(words('A Disclosure and Barring Service check: I consent to this and have no concerns.')).toContain('dbs-claim')
  })

  it('flags rather than as a contrast', () => {
    expect(words('I compared each set of readings against previous ones rather than recording in isolation.')).toContain('contrast-not')
  })

  it('does not flag plain evidence', () => {
    for (const s of [
      'I repeated the observations and told the nurse in charge.',
      'The chart was corrected and the error logged.',
      'I hold a Level 3 Diploma in Health and Social Care.',
    ]) expect(words(s)).toEqual([])
  })

  it('catches a criterion pasted into a sentence', () => {
    const criteria = ['Contribute to the culture of the team and play a role in making it inclusive, kind and hard working']
    const pasted = 'I contribute to the culture of the team and play a role in making it inclusive, kind and hard working.'
    const own = 'When a new colleague joined the night shift I showed them where the stock was kept.'
    expect(findCriterionEchoes([pasted, own], criteria)).toEqual([pasted])
  })

  it('removes dashes and spaced hyphens left by rewrites', () => {
    expect(cleanPunctuation('Maintaining accurate, records—both written and electronic')).toBe('Maintaining accurate, records, both written and electronic')
    expect(cleanPunctuation('Senior Healthcare Assistant - in Acute Specialty Medicine')).toBe('Senior Healthcare Assistant, in Acute Specialty Medicine')
    expect(cleanPunctuation('Worked 2019–2021 on the ward')).toBe('Worked 2019 to 2021 on the ward')
    expect(cleanPunctuation('A plain sentence stays untouched.')).toBe('A plain sentence stays untouched.')
  })

  it('puts the evidence rules in both writer prompts', () => {
    const { getEnglandWalesV3Prompt } = require('../lib/prompts/england-wales-v3')
    const { getEnglandWalesQuestionsPrompt } = require('../lib/prompts/england-wales-questions')
    for (const p of [getEnglandWalesV3Prompt(), getEnglandWalesQuestionsPrompt()]) {
      expect(p).toContain('EVIDENCE, NOT CLAIMS')
      expect(p).toContain('evidence test')
      expect(p).toMatch(/Never write "Credit" for a GCSE/)
      expect(p).toMatch(/internal or an external applicant/)
    }
  })
})

describe('remaining AI-writing tells', () => {
  const words = (s: string) => scanBanned(s, { all: true }).map(h => h.word)
  const { findTripleLists, isUniformLength } = require('../lib/sanitize-statement')

  it('flags summary claims at the start or end', () => {
    expect(words('I bring direct experience of observations, record keeping and multidisciplinary working.')).toContain('summary-claim')
    expect(words('I work reliably under delegation and communicate clearly.')).toContain('summary-claim')
  })

  it('flags praise of the Trust', () => {
    expect(words("King's College Hospital's reputation for acute medical care is what drew me to apply.")).toContain('trust-praise')
    expect(words('I want to work on a ward with the breadth of specialties it offers.')).toContain('trust-praise')
  })

  it('flags form-style qualification lines but not plain sentences', () => {
    expect(words('National Care Certificate: completed.')).toContain('form-line')
    expect(words('GCSE English Language (Equivalent): B.')).toContain('form-line')
    expect(words('I hold a Level 3 Diploma in Health and Social Care.')).toEqual([])
  })

  it('allows two lists of three and returns the rest', () => {
    const s = [
      'The team is inclusive, kind and hard working.',
      'I am calm, careful and thorough.',
      'She is patient, honest and reliable.',
      'I took bloods and checked the chart.',
    ]
    expect(findTripleLists(s)).toEqual(['She is patient, honest and reliable.'])
  })

  it('detects paragraphs that are all the same length', () => {
    expect(isUniformLength([110, 118, 125, 120, 115])).toBe(true)
    expect(isUniformLength([60, 125, 90, 140, 75])).toBe(false)
    expect(isUniformLength([110, 118])).toBe(false)
  })

  it('puts the snag and plain-qualification rules in both prompts', () => {
    const { getEnglandWalesV3Prompt } = require('../lib/prompts/england-wales-v3')
    const { getEnglandWalesQuestionsPrompt } = require('../lib/prompts/england-wales-questions')
    for (const p of [getEnglandWalesV3Prompt(), getEnglandWalesQuestionsPrompt()]) {
      expect(p).toContain('small snag')
      expect(p).toContain('Never praise the Trust')
      expect(p).toContain('Care Certificate: completed')
    }
  })
})

describe('second review: checks from the King\'s statement', () => {
  const words = (s: string) => scanBanned(s, { all: true }).map(h => h.word)
  const { cleanPunctuation, findUnbackedCompetencies, findRepeatedQualifications } = require('../lib/sanitize-statement')

  it('removes a stray hyphen left before a full stop', () => {
    expect(cleanPunctuation('in my previous role as a Senior Healthcare Assistant -.')).toBe('in my previous role as a Senior Healthcare Assistant.')
    expect(cleanPunctuation('Assistant - in Acute')).toBe('Assistant, in Acute')
    expect(cleanPunctuation('a well-known ward')).toBe('a well-known ward')
  })

  it('flags procedures that are not in the candidate\'s profile', () => {
    const profile = 'Medical Secretary at Faith Foundation Hospital. Training in ECG and phlebotomy. Level 3 Diploma.'
    const s = [
      'I have completed competency training in ECG recording and phlebotomy.',
      'My phlebotomy training covers venepuncture and cannulation.',
      'I have also assisted with specimen collection and catheter care following sign-off.',
      'I took point-of-care tests including blood glucose and urinalysis.',
      'I repeated the observations and told the nurse in charge.',
    ]
    const out = findUnbackedCompetencies(s, profile)
    expect(out.map((o: { sentence: string }) => o.sentence)).toEqual([s[1], s[2], s[3]])
    expect(out[0].terms).toEqual(['venepuncture', 'cannulation'])
    expect(out[2].terms).toEqual(expect.arrayContaining(['point-of-care testing', 'blood glucose testing', 'urinalysis']))
  })

  it('allows a procedure the candidate ticked or listed', () => {
    expect(findUnbackedCompetencies(['I performed venepuncture on the ward.'], 'Venepuncture and ECG training')).toEqual([])
  })

  it('finds a certificate repeated in the opening', () => {
    const paragraphs = [
      'I work as a Medical Secretary. I hold a National Care Certificate and a Level 3 Diploma in Health and Social Care. I worked on the ward.',
      'Qualifications and Requirements',
      'I hold the National Care Certificate and a Level 3 Diploma in Health and Social Care.',
    ]
    const out = findRepeatedQualifications(paragraphs, ['Care Certificate', 'Level 3 Diploma in Health and Social Care', 'BSc Public Health'])
    expect(out).toEqual(['I hold a National Care Certificate and a Level 3 Diploma in Health and Social Care.'])
  })

  it('flags belief claims, "current" training and absolute phrases', () => {
    expect(words('I view collaboration, reliability, and supporting safe care as core to the role.')).toContain('belief-claim')
    expect(words('My phlebotomy, ECG and clinical skills training are current.')).toContain('training-claim')
    expect(words('This kind of support is something I carried into every patient interaction.')).toContain('claim-phrase')
    expect(words('Over several years I built consistent experience in observations and documentation.')).toContain('summary-claim')
  })

  it('does not flag plain evidence sentences', () => {
    for (const s of [
      'I noticed the respiratory rate had risen across two readings.',
      'I stayed with the patient until the nurse in charge arrived.',
      'I used Microsoft Word to write letters to patients.',
    ]) expect(words(s)).toEqual([])
  })
})

describe('specifics and confirmed duties', () => {
  const { findParagraphsLackingSpecifics } = require('../lib/sanitize-statement')
  const { normaliseConfirmed } = require('../lib/extract-criteria')
  const { buildV3UserPrompt } = require('../lib/claude')
  const { getEnglandWalesV3Prompt } = require('../lib/prompts/england-wales-v3')
  const { getEnglandWalesQuestionsPrompt } = require('../lib/prompts/england-wales-questions')

  const filler = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')
  const vague = `I looked after patients on the ward and made sure they were comfortable and safe, talking to them and the team throughout the day and reporting concerns to colleagues when needed. ${filler(25)}.`
  const specific = `I took blood pressure with the sphygmomanometer: 96/58 mmHg, down from 128/76 mmHg an hour earlier, and a respiratory rate of 24 breaths per minute on the NEWS2 chart. ${filler(30)}.`

  it('finds body paragraphs with no measurement and no named tool', () => {
    const paragraphs = [
      `I work as a healthcare assistant. ${filler(60)}.`,
      'Clinical Skills',
      vague,
      specific,
      'Motivation text here. ' + filler(10),
      'Values text here. ' + filler(10),
      'Closing text here. ' + filler(10),
    ]
    expect(findParagraphsLackingSpecifics(paragraphs)).toEqual([2])
  })

  it('does not ask for specifics in the qualifications lines', () => {
    const paragraphs = [
      `Opening paragraph. ${filler(60)}.`,
      'Qualifications and Requirements',
      `${vague}`,
      specific,
      'Motivation. ' + filler(10), 'Values. ' + filler(10), 'Closing. ' + filler(10),
    ]
    expect(findParagraphsLackingSpecifics(paragraphs)).toEqual([])
  })

  it('keeps confirmed duties and drops nothing else', () => {
    const out = normaliseConfirmed({
      essential: [{ text: 'Basic IT skills', ticked: true }],
      desirable: [],
      duties: [{ text: 'Take and record vital signs', done: true }, { text: 'Assist with hoist transfers', done: false }, { text: '', done: true }, 'junk'],
    })
    expect(out.duties).toEqual([
      { text: 'Take and record vital signs', done: true },
      { text: 'Assist with hoist transfers', done: false },
    ])
  })

  it('tells the writer only the duties the candidate confirmed', () => {
    const client = { work_history: 'Current: A\nPrevious: B', qualifications: '', skills: '', background: '' }
    const job = { jobTitle: 'HCA', organisation: 'Trust', rawText: 'Band 3 role', jobDescription: '', personSpec: '', source: 'manual' }
    const text = buildV3UserPrompt(client, job, ['Basic IT skills'], [], { style: '1' }, undefined, {
      methods: {},
      confirmation: { 'Basic IT skills': { ticked: true } },
      duties: [{ text: 'Take and record vital signs', done: true }, { text: 'Assist with hoist transfers', done: false }],
    })
    expect(text).toContain('=== CONFIRMED DUTIES ===')
    expect(text).toContain('- Take and record vital signs')
    expect(text).not.toContain('Assist with hoist transfers')
  })

  it('has the specifics and confirmed duties rules in the prompts', () => {
    for (const p of [getEnglandWalesV3Prompt(), getEnglandWalesQuestionsPrompt()]) {
      expect(p).toContain('SPECIFICS: TOOLS, EQUIPMENT AND PROCEDURES, WITH FEW FIGURES')
      expect(p).toContain('mmHg')
      expect(p).toContain('CONFIRMED DUTIES')
    }
  })
})

describe('AI engine choice: Claude or Mistral', () => {
  const llm = require('../lib/llm')

  afterEach(() => { llm.selectProvider('claude'); delete process.env.MISTRAL_API_KEY; delete process.env.MISTRAL_WRITER_MODEL; delete process.env.MISTRAL_FAST_MODEL })

  it('treats anything but "mistral" as Claude', () => {
    expect(llm.parseProvider('mistral')).toBe('mistral')
    expect(llm.parseProvider('claude')).toBe('claude')
    expect(llm.parseProvider(undefined)).toBe('claude')
    expect(llm.parseProvider('gpt')).toBe('claude')
  })

  it('maps Claude model ids to a fast or a writer model', () => {
    expect(llm.mistralModelFor('claude-haiku-4-5-20251001')).toBe('mistral-small-latest')
    expect(llm.mistralModelFor('claude-haiku-4-5')).toBe('mistral-small-latest')
    expect(llm.mistralModelFor('claude-sonnet-4-6')).toBe('mistral-medium-latest')
    process.env.MISTRAL_WRITER_MODEL = 'my-large'
    process.env.MISTRAL_FAST_MODEL = 'my-small'
    expect(llm.mistralModelFor('claude-sonnet-4-6')).toBe('my-large')
    expect(llm.mistralModelFor('claude-haiku-4-5')).toBe('my-small')
  })

  it('builds the request: system prompt first, text blocks joined, temperature kept in range', () => {
    const body = llm.toMistralRequest({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      temperature: 1.0,
      system: [{ type: 'text', text: 'You write statements.', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'Write one.' }],
    })
    expect(body.model).toBe('mistral-medium-latest')
    expect(body.max_tokens).toBe(16384)
    expect(body.temperature).toBe(1)
    expect(body.messages).toEqual([
      { role: 'system', content: 'You write statements.' },
      { role: 'user', content: 'Write one.' },
    ])
    expect(llm.toMistralRequest({ model: 'claude-haiku-4-5', max_tokens: 10, temperature: 9, messages: [{ role: 'user', content: 'x' }] }).temperature).toBe(1.5)
    expect('temperature' in llm.toMistralRequest({ model: 'claude-haiku-4-5', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] })).toBe(false)
  })

  it('turns a Mistral reply into the shape the pipeline reads', () => {
    const msg = llm.fromMistralResponse({
      id: 'abc', model: 'mistral-large-latest',
      choices: [{ message: { content: 'Hello there' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 30 },
    })
    expect(msg.content[0]).toMatchObject({ type: 'text', text: 'Hello there' })
    expect(msg.usage.input_tokens).toBe(120)
    expect(msg.usage.output_tokens).toBe(30)
    expect(msg.stop_reason).toBe('end_turn')
    expect(llm.fromMistralResponse({ choices: [{ message: { content: 'cut' }, finish_reason: 'length' }] }).stop_reason).toBe('max_tokens')
  })

  it('sends a request to Mistral only when Mistral was chosen', async () => {
    process.env.MISTRAL_API_KEY = 'test-key'
    const calls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = []
    const realFetch = global.fetch
    global.fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) })
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'from mistral' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }) }
    }) as unknown as typeof fetch

    let claudeCalls = 0
    const client = llm.createLLM({ messages: { create: async () => { claudeCalls++; return { content: [{ type: 'text', text: 'from claude' }] } } } })
    const params = { model: 'claude-haiku-4-5', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] }

    llm.selectProvider('claude')
    expect((await client.messages.create(params)).content[0].text).toBe('from claude')
    expect(claudeCalls).toBe(1)
    expect(calls).toHaveLength(0)

    llm.selectProvider('mistral')
    expect((await client.messages.create(params)).content[0].text).toBe('from mistral')
    expect(claudeCalls).toBe(1)
    expect(calls[0].url).toBe('https://api.mistral.ai/v1/chat/completions')
    expect(calls[0].auth).toBe('Bearer test-key')
    expect(calls[0].body.model).toBe('mistral-small-latest')
    global.fetch = realFetch
  })

  it('reports Mistral errors the way the route already handles API errors', async () => {
    process.env.MISTRAL_API_KEY = 'test-key'
    const realFetch = global.fetch
    global.fetch = (async () => ({ ok: false, status: 429, headers: { get: () => '0.01' }, text: async () => 'rate limited' })) as unknown as typeof fetch
    llm.selectProvider('mistral')
    const client = llm.createLLM({ messages: { create: async () => ({}) } })
    await expect(client.messages.create({ model: 'claude-sonnet-4-6', max_tokens: 5, messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ status: 429 })
    global.fetch = realFetch
  })

  it('refuses to call Mistral without a key', async () => {
    llm.selectProvider('mistral')
    const client = llm.createLLM({ messages: { create: async () => ({}) } })
    await expect(client.messages.create({ model: 'claude-sonnet-4-6', max_tokens: 5, messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ status: 401 })
  })

  it('reports whether a Mistral key exists, never the key', () => {
    expect(llm.mistralConfigured()).toBe(false)
    process.env.MISTRAL_API_KEY = 'abc'
    expect(llm.mistralConfigured()).toBe(true)
  })
})
