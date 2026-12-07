export interface Client {
  id: string
  client_code: string
  full_name: string
  work_history: string
  qualifications: string
  skills: string
  background: string
  special_instructions: string
  opening_style: string
  scotland_q2_variation: string
  subscription_start: string
  subscription_end: string
  is_active: boolean
  statement_limit?: number | null
  show_balance?: boolean
  created_at: string
  q_difficult_situation: string
  q_why_trust: string
  q_colleagues_say: string
  q_proudest_moment: string
  q_skills_equipment: string
  evidence_text?: string
}

export interface Statement {
  id: string
  client_id: string
  vacancy_url: string
  job_title: string
  organisation: string
  generated_statement: string
  key_duties: string[]
  is_rewrite: boolean
  rewrite_instruction?: string
  created_at: string
}

export interface GenerateRequest {
  client_code: string
  vacancy_url: string
  instructions?: string
  style?: '1' | '2'
  specificQuestions?: string
  rewriteInstruction?: string
  previousStatement?: string
}

export interface CriterionScore {
  criterion: string
  type: 'essential' | 'desirable'
  easeme: number  // 0–4: 0=absent 1=mentioned 2=evidenced 3=evidenced+outcome 4=exceptional
  pct: number     // 0, 25, 60, 100, or 115+
  note: string
}

export interface StatementAnalysis {
  jobSummary: string
  enhancedPreviousTitle?: string
  trustOrOrganisation?: string
  advertKeyPhrases?: string[]
  jdKeywords?: string[]
  essentialCriteria: string[]
  desirableCriteria: string[]
  // criterion text → assessment method (A, I, T, C or a combination)
  criteriaMethods?: Record<string, string>
  keyDuties: string[]
  subheadingPlan?: string[]
  candidateStrengths: string[]
  potentialGaps: string[]
  meetsAllEssential?: boolean
  criteriaScores?: CriterionScore[]
  overallPct?: number
  // V3 fields
  notes?: string
  promptVersion?: string
  hasTitleMismatch?: boolean
  storyWarning?: string
  notesParsed?: {
    titleCheck?: string
    gaps: string[]
    coverage: string[]
    questions: string[]
  }
}

export interface CriterionCheck {
  id: string
  wording: string
  found: boolean
  sentence?: string
}

export interface CriterionCoverage {
  criterion: string
  type: 'essential' | 'desirable'
  score: number        // 0–5 from Haiku audit
  pass: boolean        // score >= 5
  location: string | null
  reason: string
  deterministicPresent: boolean
}

export interface CoverageReport {
  allPass: boolean
  criteria: CriterionCoverage[]
  patched: boolean
  patchedStatement?: string   // set when a patch was applied — route uses this as the final statement
  warningBanner: string[] | null
  banned_words_found: string[]
  missing_sections: string[]
  verdict: string
  tokenUsage: {
    auditInputTokens: number
    auditOutputTokens: number
    patchInputTokens: number
    patchOutputTokens: number
  }
}

export interface GenerateResult {
  statement: string
  previousRoleDuties: string[]
  currentRoleDuties: string[]
  analysis: StatementAnalysis | null
  jobTitle: string
  organisation: string
  source?: string
  promptRegion: 'england-wales' | 'scotland' | 'civil-service' | 'generic'
}

export interface ScrapeResult {
  jobTitle: string
  organisation: string
  jobDescription: string
  personSpec: string
  rawText: string
  source?: string
  error?: string
}

// ── Criteria checklist (step 2 of writing a statement) ────────────────────────
export interface ChecklistCriterion {
  text: string
  method: string
  // true when the candidate's profile already mentions the criterion's key terms
  suggested: boolean
}

export interface CriteriaChecklistData {
  essential: ChecklistCriterion[]
  desirable: ChecklistCriterion[]
  trustValues: string[]
  jobSummary: string
  jobTitle: string
  organisation: string
  // The duties listed in the advert, for the candidate to confirm they have done
  duties: string[]
}

export interface ConfirmedDuty {
  text: string
  done: boolean
}

export interface ConfirmedCriterion {
  text: string
  method?: string
  ticked: boolean
  example?: string
}

export interface ConfirmedCriteria {
  essential: ConfirmedCriterion[]
  desirable: ConfirmedCriterion[]
  duties?: ConfirmedDuty[]
  trustValues?: string[]
  jobSummary?: string
  jobTitle?: string
  organisation?: string
}
