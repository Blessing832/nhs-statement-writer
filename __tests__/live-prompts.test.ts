import { getLivePrompts } from '../lib/live-prompts'
import { getEnglandWalesV3Prompt } from '../lib/prompts/england-wales-v3'
import { getEnglandWalesQuestionsPrompt } from '../lib/prompts/england-wales-questions'
import { PATCH_SYSTEM } from '../lib/nhs-v3-pipeline'
import { EXTRACT_SYSTEM } from '../lib/extract-criteria'

describe('live prompts shown in admin', () => {
  const { sections } = getLivePrompts()
  const byId = (id: string) => sections.find(s => s.id === id)!.text

  it('shows the exact prompts the writer sends', () => {
    expect(byId('writer')).toBe(getEnglandWalesV3Prompt())
    expect(byId('questions')).toBe(getEnglandWalesQuestionsPrompt())
    expect(byId('patch')).toBe(PATCH_SYSTEM)
    expect(byId('extract')).toBe(EXTRACT_SYSTEM)
  })
  it('includes the checker file, the sample request and the automatic checks', () => {
    expect(byId('audit').length).toBeGreaterThan(200)
    expect(byId('request')).toContain('=== CRITERIA ===')
    expect(byId('tells')).toContain('triple-list')
  })
  it('never puts a candidate name in the sample request', () => {
    expect(byId('request')).not.toMatch(/full_name|Name:/i)
  })
})

import { fromMistralResponse, toMistralRequest } from '../lib/llm'
describe('Mistral reasoning replies', () => {
  it('keeps only the written text, never the thinking', () => {
    const msg = fromMistralResponse({ choices: [{ finish_reason: 'stop', message: { content: [
      { type: 'thinking', text: undefined } as never,
      { type: 'text', text: 'I worked on a ward.' },
    ] } }] })
    expect((msg.content[0] as { text: string }).text).toBe('I worked on a ward.')
  })
  it('gives the model room beyond the Claude token limit', () => {
    const body = toMistralRequest({ model: 'claude-sonnet-4-6', max_tokens: 4096, messages: [{ role: 'user', content: 'hi' }] })
    expect(body.max_tokens).toBe(16384)
  })
})

describe('voice rule', () => {
  it('is in the writer prompt and shows in admin', () => {
    const { sections } = getLivePrompts()
    for (const id of ['writer', 'questions']) {
      expect(sections.find(s => s.id === id)!.text).toContain('VOICE: HUMAN AND SLIGHTLY FORMAL')
    }
    expect(sections.find(s => s.id === 'writer')!.text).toContain('EVIDENCE DOCUMENTS')
  })
})

import { cutToWordLimit } from '../lib/claude'
describe('150 word question answers', () => {
  it('tells the writer the limit and shows it in admin', () => {
    expect(getEnglandWalesQuestionsPrompt()).toContain('150 words at most')
    expect(getLivePrompts().sections.some(s => s.id === 'question-shorten')).toBe(true)
  })
  it('cuts an over-long answer back to whole sentences within the limit', () => {
    const body = Array.from({ length: 40 }, (_, i) => `I checked patient number ${i + 1} on the ward today.`).join(' ')
    const out = cutToWordLimit(body, 150)
    expect(out.split(/\s+/).length).toBeLessThanOrEqual(150)
    expect(out.endsWith('.')).toBe(true)
  })
  it('leaves a short answer alone', () => {
    expect(cutToWordLimit('I helped a patient.', 150)).toBe('I helped a patient.')
  })
})

import { targetWordsFor } from '../lib/claude'
import { answerLimitFor } from '../lib/prompt-templates'
describe('longer statements, and no word limit when a question has several requirements', () => {
  it('limits answers by number of requirements', () => {
    expect(answerLimitFor(1)).toBe(150)
    expect(answerLimitFor(2)).toBeNull()
    expect(answerLimitFor(5)).toBeNull()
    expect(getEnglandWalesQuestionsPrompt()).toContain('has NO word limit')
  })
  it('aims for most of the 1,400 word allowance', () => {
    expect(targetWordsFor(null)).toBe(1350)
    expect(targetWordsFor(14)).toBe(1350)
    expect(targetWordsFor(2)).toBe(1350)
    expect(getEnglandWalesV3Prompt()).toContain('SCENARIOS AND LENGTH')
    expect(getLivePrompts().sections.some(s => s.id === 'expand')).toBe(true)
  })
  it('tells the writer the minimum length in the request', () => {
    const { sections } = getLivePrompts()
    expect(sections.find(s => s.id === 'request')!.text).toMatch(/MINIMUM: \d[\d,]* words/)
  })
})

import { splitAnswers } from '../lib/application-questions'
describe('splitting question answers', () => {
  it('accepts a single answer with no heading', () => {
    expect(splitAnswers('I worked in a team on the ward.', 1)).toEqual(['I worked in a team on the ward.'])
  })
  it('splits two answers by heading and ignores a repeated heading', () => {
    const t = 'Question 1: Team\nAnswer one.\n\nQuestion 2: Why\nAnswer two.\n\nQuestion 2: Why again\nMore.'
    const out = splitAnswers(t, 2)!
    expect(out).toHaveLength(2)
    expect(out[0]).toContain('Answer one.')
    expect(out[1]).toContain('More.')
  })
  it('still refuses when a question is missing', () => {
    expect(splitAnswers('Question 1: Team\nOnly one.', 2)).toBeNull()
  })
})

import { findShortParagraphs } from '../lib/sanitize-statement'
describe('no stray short paragraphs', () => {
  it('finds one and two sentence paragraphs but not full ones, headings or Thank you', () => {
    const full = Array.from({ length: 70 }, () => 'word').join(' ') + '.'
    const text = [full, 'I hold a Level 3 Diploma in Health and Social Care and GCSEs in Maths and Chemistry.', 'Respect has guided my practice throughout my career. Recently, I double-checked a blood sample result before processing it.', 'Heading Here', full, 'Thank you.'].join('\n\n')
    expect(findShortParagraphs(text)).toHaveLength(2)
  })
  it('the writer prompt asks for one final paragraph and full paragraphs only', () => {
    const w = getEnglandWalesV3Prompt()
    expect(w).toContain('ONE FINAL PARAGRAPH')
    expect(w).toContain('There is no separate values reflection paragraph')
    expect(w).toContain('every paragraph is 60 to 130 words')
    expect(w).toContain('Copy qualification names, grades and subjects exactly')
  })
})

describe('fewer figures', () => {
  it('limits figures in the writer prompt and the helper steps', () => {
    const w = getEnglandWalesV3Prompt()
    expect(w).toContain('about 10 figures in the whole statement')
    expect(w).toContain('never give two readings side by side')
    const { sections } = getLivePrompts()
    expect(sections.find(s => s.id === 'specifics')!.text).toContain('at most one figure')
    expect(sections.find(s => s.id === 'expand')!.text).toContain('Do not add figures')
  })
})

import { isEducationCriterion, criteriaMissingExactWording } from '../lib/sanitize-statement'
describe('education criteria are worded exactly as listed', () => {
  it('spots education criteria', () => {
    expect(isEducationCriterion('Appropriate Science NVQ level 3 or equivalent.')).toBe(true)
    expect(isEducationCriterion('GCSE in English, Maths and at least one science.')).toBe(true)
    expect(isEducationCriterion('Evidence of training & development within a relevant scientific discipline.')).toBe(true)
    expect(isEducationCriterion('Able to undertake lone working')).toBe(false)
  })
  it('checks the wording word for word, ignoring case and punctuation', () => {
    const st = 'GCSE in English, Maths and at least one science: I hold GCSEs in English, Maths and Biology. I am willing to work towards Appropriate Science NVQ level 3 or equivalent.'
    expect(criteriaMissingExactWording(st, ['GCSE in English, Maths and at least one science.', 'Appropriate Science NVQ level 3 or equivalent.'])).toEqual([])
    // brackets or extra words inside the wording are not word for word
    expect(criteriaMissingExactWording('I hold Appropriate Science NVQ Level 3 (or equivalent): a diploma.', ['Appropriate Science NVQ level 3 or equivalent.'])).toHaveLength(1)
    expect(criteriaMissingExactWording('I hold GCSEs in English and Biology.', ['GCSE in English, Maths and at least one science.'])).toHaveLength(1)
  })
  it('the writer is told to copy them word for word', () => {
    expect(getEnglandWalesV3Prompt()).toContain('EDUCATION WORDING')
    expect(getLivePrompts().sections.some(s => s.id === 'education-wording')).toBe(true)
    expect(getLivePrompts().sections.find(s => s.id === 'request')!.text).toContain('EDUCATION WORDING')
  })
})

import { scanBanned } from '../lib/bannedWords'
describe('claim endings from the sample statement are caught', () => {
  const words = (s: string) => scanBanned(s, { all: true }).map(h => h.word)
  it('flags "This showed my ability" endings, trait claims and value claims', () => {
    expect(words('This scenario shows my ability to prioritise workloads and use initiative.')).toContain('ability-ending')
    expect(words('I cleaned the bench, showing my attention to detail.')).toContain('ability-ending')
    expect(words('My flexibility allowed me to adjust to changing priorities.')).toContain('trait-claim')
    expect(words('Inclusion has been evident in how I adjust my approach.')).toContain('belief-claim')
    expect(words('The laboratory’s reputation and its links show its value.')).toContain('trust-praise')
  })
  it('leaves plain scene sentences alone', () => {
    expect(words('I centrifuged the blood for ten minutes and stored the serum in the fridge.')).toEqual([])
    expect(words('The team processed the samples and I entered the results by 10:00.')).toEqual([])
  })
})

import { countFigures } from '../lib/sanitize-statement'
describe('counting figures', () => {
  it('counts readings and times but not bands, levels or years', () => {
    expect(countFigures('Band 3, Level 3 Diploma, since 2022. I logged 24 samples by 09:15 and spun them at 3000 rpm for 10 minutes.')).toBe(4)
  })
})

import { cleanDuties } from '../lib/claude'
describe('duties list', () => {
  const long = 'Delivered personal care to patients on the ward each shift, escalating changes in condition to the nurse in charge and recording every action in the notes.'
  it('keeps shorter duties on a second attempt', () => {
    const shorter = 'Prepared samples for the analyser and logged each one.'
    expect(cleanDuties([shorter])).toEqual([])
    expect(cleanDuties([shorter], 8)).toEqual([shorter])
    expect(cleanDuties([long])).toEqual([long])
  })
  it('asks for the duties list at the end of every request', () => {
    expect(getLivePrompts().sections.find(s => s.id === 'request')!.text).toContain('PREVIOUS ROLE DUTIES list')
  })
})

describe('sample statement problems are caught', () => {
  const w = (t: string) => scanBanned(t, { all: true }).map(h => h.word)
  it('flags summary endings that repeat the person specification', () => {
    expect(w('This experience provided evidence of training and development within a relevant scientific discipline.')).toContain('ability-ending')
    expect(w('The process highlighted my manual dexterity for procedures requiring precision.')).toContain('ability-ending')
    expect(w('This situation required me to prioritise competing workloads effectively.')).toContain('ability-ending')
    expect(w('I have extensive experience working with laboratory IT systems.')).toContain('summary-claim')
    expect(w('The NHIMS system allowed seamless integration of patient data.')).toContain('ai-word')
  })
  it('does not flag plain scenes', () => {
    expect(w('The team then processed the samples on the analyser.')).toEqual([])
    expect(w('I cleaned the bench with ethanol and logged the run.')).toEqual([])
  })
  it('tells the writer not to name brands, accreditations or techniques it was not given', () => {
    expect(getEnglandWalesV3Prompt()).toContain('Never name an equipment brand or model')
  })
})

describe('mid-sentence "that" is not an ability ending', () => {
  it('leaves ordinary sentences alone', () => {
    expect(scanBanned('I noted that the sample kept its label and went to the bench.', { all: true }).map(h => h.word)).toEqual([])
  })
  it('still catches a sentence that starts with This', () => {
    expect(scanBanned('I logged the run. This ensured the safety of the team.', { all: true }).map(h => h.word)).toContain('ability-ending')
  })
})

describe('system names, years of experience and repeated scenes', () => {
  it('the writer is told to keep a system with its own employer and to state years of experience', () => {
    const w = getEnglandWalesV3Prompt()
    expect(w).toContain('belongs to the employer it is listed under')
    expect(w).toContain("number of years' experience")
    expect(w).toContain('Never repeat a kind of scene')
    expect(w).toContain('Use British spelling')
  })
  it('the extra scenario step sees the existing scenes and the job description', () => {
    const t = getLivePrompts().sections.find(s => s.id === 'scenario')!.text
    expect(t).toContain('SCENES ALREADY IN THE STATEMENT')
    expect(t).toContain('JOB DESCRIPTION EXTRACT')
  })
})

import { uncoveredDuties } from '../lib/sanitize-statement'
describe('job duties the statement does not show', () => {
  const statement = 'I monitored a service user during clozapine titration, recording temperature and blood pressure, and reported to the nurse in charge. I supported a carer and arranged a private meeting about the care plan.'
  it('finds confirmed duties with no matching scene', () => {
    const duties = [
      'Undertake and record physical health checks particularly during clozapine titration',
      'Identify and report concerns about potential abuse or neglect under safeguarding processes',
      'Provide follow up for people who move into long term care placements',
    ]
    const missing = uncoveredDuties(statement, duties)
    expect(missing).toContain(duties[1])
    expect(missing).toContain(duties[2])
    expect(missing).not.toContain(duties[0])
  })
})

import { hasScene, isFactualRequirement } from '../lib/sanitize-statement'
describe('question answers tell scenes', () => {
  const duties = 'I have practical operating theatre experience as a Theatre Scrub Practitioner. My responsibilities included preparing theatre environments, checking specialist equipment and maintaining sterile fields. I understand current acute NHS priorities, including patient safety and infection prevention.'
  const scene = 'During a paediatric orthopaedic list on a night shift, I checked the consent form against the theatre list and found the wrong surgical side written down. I told the surgeon and the circulating nurse, the team paused before the first incision, and the form was corrected and signed again.'
  it('tells a duties list from a scene', () => {
    expect(hasScene(duties)).toBe(false)
    expect(hasScene(scene)).toBe(true)
  })
  it('does not ask for a scene on a plain registration question', () => {
    expect(isFactualRequirement('Registered Nurse with current UK NMC Registration')).toBe(true)
    expect(isFactualRequirement('Operating Theatre experience')).toBe(false)
  })
  it('the question prompt demands a STAR scene and bans commitment endings', () => {
    const q = getEnglandWalesQuestionsPrompt()
    expect(q).toContain('ONE complete STAR scene')
    expect(q).toContain('my responsibilities included')
    expect(q).toContain('I remain committed to continuous professional development')
  })
})

describe('multi-requirement answers are written in full', () => {
  it('the prompt asks for a scene and evidence per requirement with no cap', () => {
    const q = getEnglandWalesQuestionsPrompt()
    expect(q).toContain('has NO word limit')
    expect(q).toContain('add the evidence that backs each requirement')
  })
  it('a thin-answer repair note is available and visible in admin', () => {
    expect(getLivePrompts().sections.find(s => s.id === 'question-scene')!.text).toContain('TOO THIN')
  })
})

describe('cover-letter lines, award claims and cannula', () => {
  const w = (t: string) => scanBanned(t, { all: true }).map(h => h.word)
  it('flags cover-letter and claim lines from the theatre statement', () => {
    expect(w('I am excited to bring my skills and dedication to your team.')).toContain('ai-word')
    expect(w('I role-model the 6Cs in my practice.')).toContain('ai-word')
    expect(w('I am aware of the National 6C campaign and integrate these values.')).toContain('ai-word')
    expect(w('I ensured every patient, regardless of background, received the same care.')).toContain('claim-phrase')
    expect(w('This teamwork was recognised, and I was awarded for my contributions.')).toContain('award-claim')
  })
  it('catches a cannula in a scene when the candidate never listed one', async () => {
    const { findUnbackedCompetencies } = await import('../lib/sanitize-statement')
    const hits = findUnbackedCompetencies(['I retrieved a 16G cannula and inserted it on the first attempt.'], 'Theatre scrub practitioner, ILS, BLS')
    expect(hits[0]?.terms).toContain('cannulation')
    expect(findUnbackedCompetencies(['I retrieved a 16G cannula.'], 'Venepuncture and cannulation training')).toEqual([])
  })
})

import { findRepeatedOpeners } from '../lib/sanitize-statement'
describe('human voice', () => {
  const para = (start: string) => `${start} the ward was busy and I checked each patient in turn, wrote their readings on the chart and told the nurse in charge about the two who looked unwell before I went on my break.`
  it('finds paragraphs that open like an earlier one', () => {
    const text = [para('I work as a healthcare assistant and'), para('During a morning shift'), para('During a night shift'), para('On one afternoon'), para('On one weekend'), 'I am applying because of a placement I did years ago.'].join('\n\n')
    expect(findRepeatedOpeners(text).length).toBe(2)
  })
  it('does not flag varied openings', () => {
    const text = [para('I work as an HCA and'), para('By ten o\'clock'), para('Mr H had been on the ward four days and'), para('During a night shift'), 'Closing paragraph here with some words in it for the test to ignore.'].join('\n\n')
    expect(findRepeatedOpeners(text)).toEqual([])
  })
  it('the writer prompt carries the voice examples and the opener rule', () => {
    const w = getEnglandWalesV3Prompt()
    expect(w).toContain('THE SOUND TO AIM FOR')
    expect(w).toContain('Mr H had been on the ward four days')
    expect(w).toContain('open no more than one paragraph with "During" or "On one"')
  })
})

import { removeSemicolons, expandContractions, aiTellReport, cleanPunctuation } from '../lib/sanitize-statement'
describe('recruiter AI-writing checks', () => {
  it('removes semicolons and capitalises the next sentence', () => {
    expect(removeSemicolons('I checked the chart; the nurse agreed.')).toBe('I checked the chart. The nurse agreed.')
    expect(cleanPunctuation('I called the doctor ; then the family.')).toBe('I called the doctor. Then the family.')
  })
  it('writes out contractions', () => {
    expect(expandContractions("I didn't know and I couldn't ask. It won't wait. I'm sure we've done it and they're ready. I can't go.")).toBe('I did not know and I could not ask. It will not wait. I am sure we have done it and they are ready. I cannot go.')
  })
  it('measures what a recruiter check looks for', () => {
    const long = Array.from({ length: 36 }, () => 'word').join(' ') + '.'
    const r = aiTellReport(`I checked the chart; it was fine. ${long} I'm sure.`)
    expect(r.semicolons).toBe(1)
    expect(r.contractions).toBe(1)
    expect(r.longSentences).toBe(1)
    expect(r.longest).toBe(36)
  })
  it('the writer prompt tells the writer about the check and the examples have no contractions', () => {
    const w = getEnglandWalesV3Prompt()
    expect(w).toContain("A recruiter's check for AI writing")
    expect(w).toContain('Never use a semicolon')
    expect(w).toContain('No contractions anywhere')
    const examples = w.slice(w.indexOf('THE SOUND TO AIM FOR'), w.indexOf('PARAGRAPHS AND SENTENCES'))
    expect(examples).not.toMatch(/n't|'ve|'m\b|'re\b|'ll\b/)
  })
  it('flags unusual AI vocabulary', () => {
    const w = (t: string) => scanBanned(t, { all: true }).map(h => h.word)
    expect(w('I utilised the hoist and facilitated a safe transfer.')).toContain('ai-word')
    expect(w('I used the hoist and helped the patient move to the chair.')).toEqual([])
  })
})

describe('mirror and moment, "or equivalent" and professional development', () => {
  it('the writer prompt carries the lighter mirror and the opening rule', () => {
    const w = getEnglandWalesV3Prompt()
    expect(w).toContain('MIRROR AND MOMENT')
    expect(w).toContain('Never repeat a run of 9 or more words from a criterion')
    expect(w).toContain('Never begin with "I am applying for"')
    expect(w).toContain('Where a criterion allows "or equivalent"')
    expect(w).toContain('recent training or professional development')
  })
  it('the question writer also knows how to treat "or equivalent"', () => {
    expect(getEnglandWalesQuestionsPrompt()).toContain('says "or equivalent", write the exact wording')
  })
})

import { uncoveredCriteria, ensureThankYou } from '../lib/sanitize-statement'
describe('education wording survives clean-up, criteria gaps, Thank you, claim openers, spellings', () => {
  const crit = 'Obtained an educational level of GCSE level A - C English and Maths or equivalent'
  it('keeps a spaced hyphen inside protected education wording but still cleans the rest', () => {
    const t = `${crit}: I hold GCSEs. I worked - at night - on the ward.`
    const out = cleanPunctuation(t, [crit])
    expect(out).toContain(crit)
    expect(out).toContain('I worked, at night, on the ward.')
    expect(cleanPunctuation(t)).not.toContain('A - C')
  })
  it('finds ticked criteria the statement never shows', () => {
    const st = 'I took observations on the ward and sat with a man who was agitated. I wrote his readings in the patient notes accurately and legibly.'
    const missing = uncoveredCriteria(st, ['Understanding of confidentiality and data protection regulations', 'Ability to write accurately and legibly in patient notes', 'Experience of conflict management and resolution in the care environment'])
    expect(missing).toContain('Understanding of confidentiality and data protection regulations')
    expect(missing).not.toContain('Ability to write accurately and legibly in patient notes')
  })
  it('always ends with Thank you. on its own line', () => {
    expect(ensureThankYou('I am applying for the role.')).toBe('I am applying for the role.\n\nThank you.')
    expect(ensureThankYou('Closing sentence. Thank you.')).toBe('Closing sentence.\n\nThank you.')
    expect(ensureThankYou('Closing.\n\nThank you.')).toBe('Closing.\n\nThank you.')
  })
  it('flags a sentence that opens by calling a skill essential', () => {
    const w = (t: string) => scanBanned(t, { all: true }).map(h => h.word)
    expect(w('Communication and teamwork were essential during a night shift when I noticed a patient.')).toContain('claim-opener')
    expect(w('On a night shift I noticed a patient sitting alone and sat beside her.')).toEqual([])
  })
  it('fixes American spellings', async () => {
    const { fixKnownSpellings } = await import('../lib/claude')
    expect(fixKnownSpellings('behavioral challenges and a favorite flower')).toBe('behavioural challenges and a favourite flower')
  })
})

import { findRepeatedISentences, findSubjectlessSentences, countHeadings, findParagraphsLackingSpecifics } from '../lib/sanitize-statement'
describe('problems from the Enhanced Care statement', () => {
  const w = (t: string) => scanBanned(t, { all: true }).map(h => h.word)
  it('catches claim openers with a long lead-in and "were required"', () => {
    expect(w('During a night shift at Victory Specialist Hospital, communication and teamwork were vital when a patient became withdrawn.')).toContain('claim-opener')
    expect(w('I supported a patient admitted after a fall, where safeguarding and accurate record keeping were required.')).toContain('claim-opener')
  })
  it('catches claims about "my ability", ensuring-endings and "has always been trusted"', () => {
    expect(w('My ability to remain approachable and calm in stressful situations has supported patients through challenging moments.')).toContain('trait-claim')
    expect(w('I use the system for records, ensuring all patient interactions are documented promptly.')).toContain('ability-ending')
  })
  it('finds runs of "I" sentences and sentences with no subject', () => {
    expect(findRepeatedISentences('I entered his room. I explained what I was doing. I played the music. The shift went on.').length).toBeGreaterThan(0)
    expect(findRepeatedISentences('I entered his room. The music played. I explained what I was doing.')).toEqual([])
    const para = 'Received three new admissions at once while other staff settled the patients on the ward. Took vital signs for a patient with a recent fall using a monitor. I told the nurse in charge what I had found and wrote it up.'
    expect(findSubjectlessSentences(para).length).toBe(2)
  })
  it('does not add tools to talking scenes', () => {
    const talk = 'I sat beside her and asked open questions about how she was feeling, and she told me the noise on the ward was too much for her at night so I listened and passed it on to the nurse in charge the next morning.'
    expect(findParagraphsLackingSpecifics(['Opening paragraph about my current role and training that is long enough to count here.', talk, 'Closing paragraph with a personal reason.'])).toEqual([])
  })
  it('counts headings', () => {
    expect(countHeadings('Opening sentence here.\n\nQualifications and Requirements\nLine one: I hold it.\n\nSafeguarding and MCA\nA scene happened here.')).toBe(2)
  })
})
