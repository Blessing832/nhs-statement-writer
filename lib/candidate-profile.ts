// Builds the plain-text file an admin downloads from a candidate's details page.
export interface ProfileFields {
  full_name: string
  work_history: string
  qualifications: string
  skills: string
  background: string
  special_instructions: string
  opening_style: string
  scotland_q2_variation: string
  subscription_end: string
  is_active: boolean
  statement_limit: string
  q_difficult_situation: string
  q_why_trust: string
  q_colleagues_say: string
  q_proudest_moment: string
  q_skills_equipment: string
}

const block = (title: string, text: string) => `${title}\n${'-'.repeat(title.length)}\n${text.trim() || '(not provided)'}\n`

export function buildProfileText(clientCode: string, f: ProfileFields, statementsUsed?: number): string {
  const limit = f.statement_limit.trim()
  const lines = [
    'CANDIDATE PROFILE',
    '=================',
    `Name: ${f.full_name.trim() || '(not provided)'}`,
    `Client code: ${clientCode}`,
    `Status: ${f.is_active ? 'Active' : 'Inactive'}`,
    `Subscription ends: ${f.subscription_end ? f.subscription_end.slice(0, 10) : '(not set)'}`,
    `Statements: ${statementsUsed ?? 0} used${limit ? ` of ${limit}` : ' (no limit)'}`,
    `Downloaded: ${new Date().toISOString().slice(0, 10)}`,
    '',
    block('Work history', f.work_history),
    block('Qualifications', f.qualifications),
    block('Skills and training', f.skills),
    block('Background and notes', f.background),
    block('Personalisation instructions', f.special_instructions),
    'Their own stories',
    '-----------------',
    `Difficult situation: ${f.q_difficult_situation.trim() || '(not provided)'}`,
    `Proudest moment: ${f.q_proudest_moment.trim() || '(not provided)'}`,
    `What colleagues say: ${f.q_colleagues_say.trim() || '(not provided)'}`,
    `Skills and equipment: ${f.q_skills_equipment.trim() || '(not provided)'}`,
    `Why this Trust: ${f.q_why_trust.trim() || '(not provided)'}`,
    '',
    block('Opening style', f.opening_style),
  ]
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

export function profileFileName(clientCode: string): string {
  return `${clientCode.replace(/[^A-Za-z0-9_-]/g, '')}-candidate-profile.txt`
}
