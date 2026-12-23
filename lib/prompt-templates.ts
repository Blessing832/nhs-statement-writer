// Every helper prompt the writer sends besides the main statement prompt lives here.
// lib/claude.ts builds its requests from these functions and the admin "Live prompts"
// page prints them, so the text you read in admin is always the text that is sent.

// The most words allowed in the answer to each specific application question.
export const ANSWER_WORD_LIMIT = 150
// A question with one requirement is held to 150 words. A question with two or more requirements has no word limit:
// it is answered broadly and in full, with a scenario and the evidence for each main requirement.
export const MANY_POINTS_FROM = 2
export const WORDS_PER_REQUIREMENT = 140
// null means no limit.
export const answerLimitFor = (requirementCount: number): number | null => (requirementCount >= MANY_POINTS_FROM ? null : ANSWER_WORD_LIMIT)
// How many words to plan for when sizing the reply (guidance, not a cap).
export const answerBudgetFor = (requirementCount: number): number => (requirementCount >= MANY_POINTS_FROM ? requirementCount * WORDS_PER_REQUIREMENT : ANSWER_WORD_LIMIT)

export const WORD_FILTER_SYSTEM =
  'You are a precise text editor. You make a statement read like a real healthcare worker wrote it.'

export function wordFilterUser(items: Array<[string, string[]]>): string {
  return `Rewrite each numbered sentence so it no longer contains the problem listed beside it. Keep the facts, tense and first-person voice, in plain British English. If a sentence only states a lesson or summary, shorten it to its factual part. Keep any exact person specification wording unchanged. Return the sentences in the same order, one per line, numbered, with no extra lines.\n\n${items.map(([sent, what], i) => `${i + 1}. [avoid: ${what.join('; ')}] ${sent}`).join('\n')}`
}

export const TRIM_SYSTEM =
  'You are a precise text editor. Return only the rewritten paragraph, nothing else before or after it.'

export function trimUser(wordLimit: number, keepLine: string, para: string): string {
  return `Rewrite this paragraph in at most ${wordLimit} words.${keepLine} Keep the facts. Cut adjectives and repetition. Return only the rewritten paragraph.\n\n${para}`
}

export const QUESTION_SHORTEN_SYSTEM = 'You are a precise text editor. Return only the shortened answer, starting with its "Question N:" heading line, and nothing else.'

export function questionShortenUser(limit: number, requirements: string[], answer: string): string {
  return `Shorten this answer to at most ${limit} words, not counting the heading line. Keep the facts, the first person voice and plain British English. Keep a plain mention, using its own key words, of every requirement below. Cut adjectives, repetition and any reflection that is not needed. Keep the two short paragraphs if there are two.\n\nREQUIREMENTS\n${requirements.map((r, k) => `R${k + 1}. ${r}`).join('\n')}\n\nANSWER\n${answer}`
}

export const QUESTION_REPAIR_SUFFIX = `\n\nYou are now repairing ONE answer that left out some requirements. Return the complete corrected answer, starting with its "Question N:" heading line, and nothing else. Keep what already works. For each missing requirement add one plain sentence, using its own key words: a real example from CANDIDATE if there is one, otherwise the closest real duty, or a short willingness-to-learn sentence for a skill or qualification the candidate has not listed. Invent nothing. The whole answer must stay within its limit, not counting the heading line: 150 words when the question has one requirement, and no limit when it has two or more.`

export const DUTIES_SYSTEM =
  'You write the "previous role duties" list for an NHS job application. Reply with JSON only.'

export function dutiesUser(p: {
  jobTitle: string
  organisation: string
  previousTitle: string
  speciality?: string
  candidateBlock: string
}): string {
  return `JOB: ${p.jobTitle} at ${p.organisation}

ROLE MATCH: the candidate's PREVIOUS workplace (the "Previous" entry in Work history) is described with the job title "${p.previousTitle}"${p.speciality ? ` in the speciality "${p.speciality}"` : ' in the speciality of the advertised role'}. Keep the real employer name.

CANDIDATE:
${p.candidateBlock}

Write exactly 7 key duties from that previous role, as a JSON object: {"duties":["...", ...]}
Rules: every duty in past tense; begin each with a strong past-tense action verb (Delivered, Led, Coordinated, Managed, Monitored, Escalated, Improved, Developed, Supported); each over 25 words, specific and outcome-focused, with the situation, the action taken, any collaboration or governance angle, and a measurable impact on patient care or the service; retain real employer or NHS Trust names from the candidate profile; do not name UK software by brand (write "electronic patient record system"); no pay bands; no dashes; no comments.`
}

export const SPECIFICS_SYSTEM = 'You are a precise text editor. Reply with JSON only.'

export function specificsUser(p: {
  jobTitle: string
  organisation: string
  patientGroup: string
  allowedText: string
  paragraphs: string
}): string {
  return `JOB: ${p.jobTitle} at ${p.organisation}. Patient group: ${p.patientGroup}.

Each numbered paragraph below lacks concrete specifics. Rewrite each so the practical task is clearer: the tool or equipment that task really needs, and the steps in order. Use a tool only when it fits what is happening in the scene (a pulse oximeter for oxygen saturation, a hoist for a transfer). Never add a tool to a moment of talking, listening, feelings or safeguarding, and never add a call bell, handover sheet or monitor just to have a tool. If nothing fits, change nothing. Add at most one figure, with its unit, and only where it fits naturally. Do not put figures in brackets. Use only everyday equipment, measurements and tasks of this job at this band. Do not add venepuncture, cannulation, catheter care, point-of-care testing, ECG or any other procedure that needs training or sign-off unless it appears under ALLOWED. Measurements must make clinical sense for the story and the patient group. Keep the same facts, people, order and outcome. Keep each paragraph within 20% of its current length. Change nothing else.

ALLOWED (the candidate's profile and confirmed duties):
${p.allowedText}

Return {"edits":[{"paragraph":<number>,"text":"<full paragraph>"}]}

${p.paragraphs}`
}

export const PREVIOUS_TITLE_SYSTEM = 'You are a precise text editor. Reply with JSON only.'

export function previousTitleUser(p: {
  employer?: string
  title: string
  speciality?: string
  paragraphs: string
}): string {
  const { employer, title, speciality } = p
  return `The candidate's PREVIOUS workplace${employer ? ` (${employer})` : ''} must be described with the job title "${title}"${speciality ? ` in the speciality "${speciality}"` : ''}.\n\nIn each numbered paragraph below, wherever the previous workplace's job title or role is mentioned, make it read exactly "${title}". If a paragraph describes the previous role without stating a title, add it once, naturally (for example "I worked as a ${title}${employer ? ` at ${employer}` : ''}"). Do not touch the current role. Change nothing else.\n\nReturn {"edits":[{"paragraph":<number>,"text":"<full corrected paragraph>"}]}\n\n${p.paragraphs}`
}

export const OUTPUT_REMINDER = `\n\n=== OUTPUT REMINDER ===\nReply with the finished statement only. The first word of your reply is the first word of the statement, followed by ===NOTES===. Write no comments, issues or explanations. Work with the information given, and use the NHS Constitution values if no trust values are stated.`

export const EXPAND_SYSTEM = 'You are a precise text editor. Return only the full statement, nothing before or after it.'

export function expandUser(p: { words: number; target: number; allowedText: string; statement: string }): string {
  return `This NHS supporting statement is ${p.words} words. It is too short and its examples are thin. Lengthen it to about ${p.target} words, and never more than 1,400.

How to lengthen it:
- Deepen the examples that are already there. For each one add what the candidate saw, the tool or equipment used, the steps in the order they happened, who they told or worked with, and what happened afterwards.
- Where a criterion has only one short sentence, give it a short example from the details under ALLOWED.
- Every example is a complete STAR scenario with context: the setting (ward, unit or service, the shift or time of day), who was involved, the situation, what was needed, the actions in order, and the result. Add the context where it is missing.
- Use only facts, workplaces, duties and qualifications found under ALLOWED. Do not add any qualification, registration, course, procedure that needs sign-off, or employer that is not there. Do not invent names.
- Keep every heading, every exact person specification phrase, the job titles as written, the previous workplace title, and the closing line "Thank you."
- Do not add figures: keep the statement to about 10 figures in total, and add none to teamwork, communication or values examples.
- Keep the same first person, plain British English, slightly formal voice. No dashes, no bold, no lists of three qualities, no lessons-learned summary lines.
- Join any paragraph of one or two sentences (under about 45 words) to the paragraph it belongs with, so every paragraph is 60 to 130 words. The final paragraph ends with "Thank you." on its own line. Say each qualification only once, and remove a repeated one.
- Do not repeat an example. Do not add a section.

ALLOWED (the candidate's details and confirmed duties):
${p.allowedText}

STATEMENT
${p.statement}`
}

export const EDUCATION_WORDING_SYSTEM = 'You are a precise text editor. Reply with JSON only.'

export function educationWordingUser(p: { criteria: Array<{ wording: string; held: boolean }>; qualifications: string; paragraphs: string }): string {
  return `The person specification lists education criteria. Each must appear in the statement word for word, exactly as written below (same words, same order), because the shortlisting panel looks for that wording.

${p.criteria.map(c => `- "${c.wording}" (${c.held ? 'the candidate holds this: give the exact wording, then say what they hold from the candidate details' : 'the candidate does not hold this: write "I am willing to work towards" followed by the exact wording'})`).join('\n')}

Edit the numbered paragraph that already states the candidate's qualifications (or the first paragraph if none does) so that each criterion above appears once, word for word. Example: GCSE in English, Maths and at least one science: I hold GCSEs in English, Maths and Biology. Use only qualifications found under CANDIDATE QUALIFICATIONS. Never claim one that is not there. Never state a qualification twice. Keep all other facts and the paragraph's length within 20%. Do not add dashes or brackets.

CANDIDATE QUALIFICATIONS:
${p.qualifications}

Return {"edits":[{"paragraph":<number>,"text":"<full corrected paragraph>"}]}

${p.paragraphs}`
}

export const FIGURES_SYSTEM = 'You are a precise text editor. Reply with JSON only.'

export function figuresUser(p: { paragraphs: string }): string {
  return `Each numbered paragraph below has too many figures. Rewrite each so it keeps at most ONE figure, the most natural one (a time, a count or a reading, with its unit), and removes the rest. Say "a few", "several", "the urgent samples", "a short time" or simply leave the detail out. Keep the same people, place, tools, steps in order, outcome and first person voice. Do not add anything new. Do not use brackets. Keep each paragraph within 20% of its current length, but never shorter than 60 words.

Return {"edits":[{"paragraph":<number>,"text":"<full paragraph>"}]}

${p.paragraphs}`
}

export const SCENARIO_SYSTEM = 'You write one paragraph for an NHS supporting statement. Reply with JSON only.'

export function scenarioUser(p: { words: number; target: number; criteria: string[]; allowedText: string; statement: string; settingNote: string; existing?: string[]; jobText?: string; duties?: string[]; missingCriteria?: string[]; room?: number }): string {
  return `The statement below is ${p.words} words and the target is about ${p.target}. Write ONE new scenario paragraph of ${p.room !== undefined && p.room < 125 ? `${Math.max(50, Math.min(p.room, 100) - 20)} to ${Math.max(60, Math.min(p.room, 100))}` : '100 to 125'} words, in the first person, to go before the final paragraph.

- Choose the one criterion below that the statement evidences least, and show it as a complete STAR scene: where and when (setting and shift), who was involved, the situation, what the candidate did in order with the tool or equipment used, and what happened.
- Use only facts, workplaces, duties and qualifications under ALLOWED. ${p.settingNote} Do not invent a system, equipment brand, accreditation or technique. At most one figure.
- The scene must be a different kind of situation from every scene already in the statement (the openings of those scenes are listed below). If one scene is about meals, observations or a handover, choose something else.\n- Prefer a duty from the job description that the statement does not yet show, as long as ALLOWED supports it. Do not name or summarise the criterion. Do not end on a sentence about what the scene shows. Plain British English, slightly formal.

SCENES ALREADY IN THE STATEMENT (do not repeat their kind of situation):
${(p.existing ?? ['(none listed)']).map(c => `- ${c}...`).join('\n')}

JOB DESCRIPTION EXTRACT:
${p.jobText || '(not given)'}

${p.missingCriteria && p.missingCriteria.length ? `CRITERIA THE STATEMENT DOES NOT SHOW YET (build the scene so it shows as many of these as fit naturally, through what the candidate did, and put their key words in the first sentence):\n${p.missingCriteria.map(c => `- ${c}`).join('\n')}\n\n` : ''}${p.duties && p.duties.length ? `DUTIES THE CANDIDATE CONFIRMED THAT THE STATEMENT DOES NOT SHOW YET (build the scene around ONE of these, in your own words):\n${p.duties.map(c => `- ${c}`).join('\n')}\n\n` : ''}CRITERIA:
${p.criteria.map(c => `- ${c}`).join('\n')}

ALLOWED:
${p.allowedText}

STATEMENT:
${p.statement}

Return {"paragraph":"<the new paragraph>"}`
}

export const QUESTION_SCENE_NOTE = `\n\nTHIS ANSWER HAS NO SCENE. It lists duties or makes claims. Rewrite it so that each main requirement is answered by one complete STAR scene told in the first person: the situation (where, when, who), the task, the actions in order with the tool or equipment and who was told, and the result. Use only real details from CANDIDATE, or the closest realistic scene from the candidate's real role, workplace and duties. Remove "my responsibilities included" lists and any closing sentence about commitment or about meeting the requirements. Keep every requirement named in plain words.`

export const QUESTION_CLAIMS_NOTE = `\n\nREMOVE OR REPLACE THESE SENTENCES (they state a claim or sum up what the example shows; end on what happened instead):`

export const QUESTION_LONGER_NOTE = (words: number, aim: number) => `\n\nTHIS ANSWER IS TOO THIN (${words} words). This question has several requirements and no word limit. Rewrite it broadly and in full, about ${aim} words: one complete STAR scene for each main requirement (situation with where, when and who; task; actions in order with the tools used and who was told; result), plus the evidence behind each requirement (the qualification or registration held, dates, the setting, training). Keep everything that is already correct. Use only real details from CANDIDATE, or the closest realistic scene from the candidate's real role and workplace.`

export const HEADINGS_SYSTEM = 'You are a precise text editor. Reply with JSON only.'

export function headingsUser(p: { criteria: string[]; paragraphs: string }): string {
  return `The statement below is in Style 1, so its body is grouped under headings built from the person specification's own wording. It has too few headings. Choose 4 to 6 places to put a heading, each directly before a numbered paragraph, so that each heading covers the scenes under it until the next heading. Each heading is 3 to 9 words, taken from the wording of the criteria below (for example "Safeguarding and MCA / DoLS" or "Working under pressure with competing priorities"), has no full stop, and is not a sentence. Do not put a heading before the opening paragraph, and do not change any paragraph.

CRITERIA:
${p.criteria.map(c => `- ${c}`).join('\n')}

Return {"headings":[{"before_paragraph":<number>,"text":"<heading>"}]}

${p.paragraphs}`
}
