import { buildProfileText, profileFileName } from '../lib/candidate-profile'

const f = {
  full_name: 'Ada Okafor', work_history: 'Current: HCA, Ward 4', qualifications: 'NVQ Level 3', skills: 'Observations', background: '',
  special_instructions: 'Warm tone', opening_style: '', scotland_q2_variation: '', subscription_end: '2027-03-01T00:00:00Z', is_active: true,
  statement_limit: '10', q_difficult_situation: 'A night shift', q_why_trust: '', q_colleagues_say: '', q_proudest_moment: '', q_skills_equipment: '',
}

describe('candidate profile download', () => {
  it('lists the details an admin needs', () => {
    const t = buildProfileText('ABC123', f, 3)
    expect(t).toContain('Name: Ada Okafor')
    expect(t).toContain('Client code: ABC123')
    expect(t).toContain('Statements: 3 used of 10')
    expect(t).toContain('Subscription ends: 2027-03-01')
    expect(t).toContain('Work history\n------------\nCurrent: HCA, Ward 4')
    expect(t).toContain('Difficult situation: A night shift')
  })
  it('marks empty fields and an unlimited allowance', () => {
    const t = buildProfileText('ABC123', { ...f, statement_limit: '', background: '' })
    expect(t).toContain('(no limit)')
    expect(t).toContain('Background and notes\n--------------------\n(not provided)')
  })
  it('makes a safe file name', () => {
    expect(profileFileName('AB/C 12?3')).toBe('ABC123-candidate-profile.txt')
  })
})
