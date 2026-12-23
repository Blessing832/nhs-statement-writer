import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { getEnglandWalesV3Prompt } from './prompts/england-wales-v3'
import { getEnglandWalesQuestionsPrompt } from './prompts/england-wales-questions'
import { buildV3UserPrompt, V3_TELL_DESCRIPTIONS } from './claude'
import { PATCH_SYSTEM } from './nhs-v3-pipeline'
import { EXTRACT_SYSTEM } from './extract-criteria'
import {
  WORD_FILTER_SYSTEM, wordFilterUser, TRIM_SYSTEM, trimUser, QUESTION_REPAIR_SUFFIX,
  DUTIES_SYSTEM, dutiesUser, SPECIFICS_SYSTEM, specificsUser,
  PREVIOUS_TITLE_SYSTEM, previousTitleUser, OUTPUT_REMINDER, QUESTION_SHORTEN_SYSTEM, questionShortenUser, ANSWER_WORD_LIMIT, EXPAND_SYSTEM, expandUser, EDUCATION_WORDING_SYSTEM, educationWordingUser, FIGURES_SYSTEM, figuresUser, QUESTION_SCENE_NOTE, QUESTION_CLAIMS_NOTE, QUESTION_LONGER_NOTE, SCENARIO_SYSTEM, scenarioUser, HEADINGS_SYSTEM, headingsUser,
} from './prompt-templates'
import type { Client, ScrapeResult } from './types'

export interface LivePromptSection {
  id: string
  group: 'Main prompts' | 'Checking and fixing' | 'Helper steps' | 'Automatic checks'
  title: string
  usedFor: string
  model: string
  text: string
  words: number
  fingerprint: string
}

function section(
  id: string,
  group: LivePromptSection['group'],
  title: string,
  usedFor: string,
  model: string,
  text: string
): LivePromptSection {
  return {
    id, group, title, usedFor, model, text,
    words: text.trim().split(/\s+/).filter(Boolean).length,
    fingerprint: crypto.createHash('sha1').update(text).digest('hex').slice(0, 8),
  }
}

function readFile(name: string): string {
  try {
    return fs.readFileSync(path.join(process.cwd(), name), 'utf-8')
  } catch {
    return `(file ${name} was not found on the server)`
  }
}

export function getLivePrompts(): { version: { commit: string; message: string }; sections: LivePromptSection[] } {
  const writer = process.env.GENERATION_MODEL || 'claude-sonnet-4-6'
  const fast = 'claude-haiku-4-5'
  const mistral = `Mistral: ${process.env.MISTRAL_WRITER_MODEL || 'mistral-medium-latest'} (writing), ${process.env.MISTRAL_FAST_MODEL || 'mistral-small-latest'} (quick steps)`
  const writerLine = `Claude: ${writer}. ${mistral}`

  const sampleClient = {
    work_history: '(the candidate\'s work history appears here)',
    qualifications: '(the candidate\'s qualifications appear here)',
    skills: '(the candidate\'s skills and training appear here)',
    background: '(the candidate\'s background notes appear here)',
    special_instructions: '',
    q_difficult_situation: '(answer to the difficult situation question)',
    q_proudest_moment: '(answer to the proudest moment question)',
    q_colleagues_say: '(answer to what colleagues say)',
    q_skills_equipment: '(answer to skills and equipment)',
    q_why_trust: '(answer to why this Trust)',
  } as unknown as Client
  const sampleJob = {
    jobTitle: '(job title from the advert)',
    organisation: '(employer from the advert)',
    jobDescription: '',
    personSpec: '',
    rawText: '(the full text of the job advert appears here)',
  } as ScrapeResult
  let sampleRequest: string
  try {
    sampleRequest = buildV3UserPrompt(
      sampleClient, sampleJob,
      ['(essential criterion 1 from the person specification)', 'GCSE in English, Maths and at least one science (an education criterion is copied word for word)'],
      ['(desirable criterion 1)'],
      { previousJobTitle: '(previous job title the user typed)', previousSpeciality: '(speciality the user typed, if any)', style: '1' },
      '(recent news about the Trust, if found)',
      { confirmation: { '(essential criterion 1 from the person specification)': { ticked: true, example: '(the candidate\'s own example, if given)' } } }
    )
  } catch (e) {
    sampleRequest = `(could not build the sample: ${e instanceof Error ? e.message : 'unknown error'})`
  }

  const sections: LivePromptSection[] = [
    section('writer', 'Main prompts', 'Statement writer (system prompt)',
      'The rules the AI follows to write every supporting statement. Sent first, with every statement.',
      writerLine, getEnglandWalesV3Prompt()),
    section('request', 'Main prompts', 'What is sent with each statement (sample)',
      'The details sent under the rules for each statement: criteria, role match, candidate facts, advert. The text in brackets is replaced with real details. The candidate\'s name is never sent.',
      writerLine, sampleRequest),
    section('reminder', 'Main prompts', 'Output reminder (added on a retry)',
      'Added to the end of the request if the first reply came back with comments instead of a statement.',
      writerLine, OUTPUT_REMINDER.trim()),
    section('questions', 'Main prompts', 'Application question answers (system prompt)',
      'Used when the application has its own questions to answer.',
      writerLine, getEnglandWalesQuestionsPrompt()),
    section('questions-repair', 'Main prompts', 'Question answer repair (added to the question prompt)',
      'Added to the question prompt when one answer left out a requirement.',
      writerLine, QUESTION_REPAIR_SUFFIX.trim()),

    section('extract', 'Checking and fixing', 'Reading the advert (criteria extraction)',
      'Reads the job advert and lists the essential and desirable criteria, the Trust values and the role duties, before the tick list.',
      `Claude: ${fast}. Mistral quick model.`, EXTRACT_SYSTEM),
    section('audit', 'Checking and fixing', 'Checker (auditor prompt)',
      'After writing, this checks each criterion is evidenced in the statement. Read from the file nhs_v3_auditor_prompt.md.',
      `Claude: ${fast}. Mistral quick model.`, readFile('nhs_v3_auditor_prompt.md')),
    section('patch', 'Checking and fixing', 'Fix step (patch prompt)',
      'If the checker finds a criterion missing or weak, this rewrites only the affected paragraphs.',
      writerLine, PATCH_SYSTEM),

    section('wordfilter', 'Helper steps', 'Word filter rewrite',
      'Rewrites sentences that still contain a banned or AI-sounding phrase.',
      'Claude: claude-sonnet-4-6', `${WORD_FILTER_SYSTEM}\n\n---\n\n${wordFilterUser([['(a sentence with a problem)', ['(what is wrong with it)']]])}`),
    section('specifics', 'Helper steps', 'Add tools and procedures (few figures)',
      'Rewrites paragraphs that lack concrete detail such as measurements, equipment and steps.',
      writerLine, `${SPECIFICS_SYSTEM}\n\n---\n\n${specificsUser({ jobTitle: '(job title)', organisation: '(employer)', patientGroup: '(patient group)', allowedText: '(candidate profile and confirmed duties)', paragraphs: '[1] (paragraph)' })}`),
    section('scenario', 'Helper steps', 'Add one more scenario',
      'Runs when the statement is still well under its target length after lengthening. Writes one new full scenario paragraph for the least-evidenced criterion, up to twice.',
      writerLine, `${SCENARIO_SYSTEM}\n\n---\n\n${scenarioUser({ words: 1050, target: 1350, criteria: ['(criterion)'], allowedText: '(candidate details and confirmed duties)', statement: '(the statement)', settingNote: '(setting note)', existing: ['(opening of an existing scene)'], jobText: '(the job advert)', duties: ['(a confirmed duty not yet shown)'] })}`),
    section('headings', 'Helper steps', 'Add headings (Style 1)',
      'Runs for a Style 1 statement that has fewer than 3 headings. Adds 4 to 6 headings built from the person specification wording above the scenes.',
      'Claude: claude-sonnet-4-6. Mistral quick model.', `${HEADINGS_SYSTEM}\n\n---\n\n${headingsUser({ criteria: ['(criterion)'], paragraphs: '[1] (paragraph)' })}`),
    section('figures', 'Helper steps', 'Reduce figures',
      'Runs when a statement has more than 14 figures. Rewrites the most figure-heavy paragraphs to keep at most one figure each.',
      'Claude: claude-sonnet-4-6. Mistral quick model.', `${FIGURES_SYSTEM}\n\n---\n\n${figuresUser({ paragraphs: '[1] (paragraph)' })}`),
    section('education-wording', 'Helper steps', 'Education criteria wording check',
      'Makes sure each education criterion (GCSEs, NVQ, diploma, training and development) appears word for word as the person specification words it.',
      'Claude: claude-sonnet-4-6. Mistral quick model.', `${EDUCATION_WORDING_SYSTEM}\n\n---\n\n${educationWordingUser({ criteria: [{ wording: '(education criterion, exactly as listed)', held: true }, { wording: '(another one the candidate does not hold)', held: false }], qualifications: '(candidate qualifications)', paragraphs: '[1] (paragraph)' })}`),
    section('previous-title', 'Helper steps', 'Previous job title check',
      'Makes sure the previous workplace carries the job title typed in the form.',
      writerLine, `${PREVIOUS_TITLE_SYSTEM}\n\n---\n\n${previousTitleUser({ employer: '(previous employer)', title: '(previous job title)', speciality: '(speciality)', paragraphs: '[1] (paragraph)' })}`),
    section('duties', 'Helper steps', 'Previous role duties (fallback)',
      'Writes the list of previous role duties when the statement did not produce one.',
      writerLine, `${DUTIES_SYSTEM}\n\n---\n\n${dutiesUser({ jobTitle: '(job title)', organisation: '(employer)', previousTitle: '(previous job title)', speciality: '(speciality)', candidateBlock: '(candidate profile)' })}`),
    section('expand', 'Helper steps', 'Lengthen a short statement',
      'Runs once when the statement comes back well under its target length (the form allows 1,400 words). It deepens the examples from the candidate\'s own details.',
      writerLine, `${EXPAND_SYSTEM}\n\n---\n\n${expandUser({ words: 900, target: 1350, allowedText: '(candidate profile and confirmed duties)', statement: '(the short statement)' })}`),
    section('question-scene', 'Helper steps', 'Question answer scene repair (added to the repair step)',
      'Added to the repair step when an answer lists duties or makes claims instead of telling a STAR scene, or ends on a claim.',
      writerLine, `${QUESTION_SCENE_NOTE.trim()}\n\n${QUESTION_CLAIMS_NOTE.trim()}\n- (the sentences found)\n\n${QUESTION_LONGER_NOTE(190, 700).trim()}`),
    section('question-shorten', 'Helper steps', `Question answer shortener (${ANSWER_WORD_LIMIT} words, only for questions with one requirement)`,
      `Shortens an answer to a question with one requirement if it goes over ${ANSWER_WORD_LIMIT} words. Anything still over is cut back to whole sentences. Questions with two or more requirements have no word limit and are never shortened.`,
      'Claude: claude-haiku-4-5-20251001. Mistral quick model.', `${QUESTION_SHORTEN_SYSTEM}\n\n---\n\n${questionShortenUser(ANSWER_WORD_LIMIT, ['(requirement 1)', '(requirement 2)'], 'Question 1: (heading)\n(answer)')}`),
    section('trim', 'Helper steps', 'Paragraph trim',
      'Shortens a paragraph that is over its word limit.',
      `Claude: claude-haiku-4-5-20251001`, `${TRIM_SYSTEM}\n\n---\n\n${trimUser(90, '', '(paragraph)')}`),

    section('tells', 'Automatic checks', 'Automatic checks on every statement',
      'Code (not AI) that scans every finished statement. When it finds one of these, the sentence goes to the word filter rewrite above, with this description beside it.',
      'No AI used', Object.entries(V3_TELL_DESCRIPTIONS).map(([k, v]) => `${k}: ${v}`).join('\n')),
  ]

  return {
    version: {
      commit: (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT || '').slice(0, 7) || 'local',
      message: (process.env.RAILWAY_GIT_COMMIT_MESSAGE || '').split('\n')[0],
    },
    sections,
  }
}
