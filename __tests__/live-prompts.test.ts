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
