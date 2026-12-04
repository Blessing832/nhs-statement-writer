// What a browser may receive about the analysis. The writer's own remarks (gaps, notes, warnings,
// suitability flags, verdicts) are never sent to an applicant. Admin requests keep the data for
// diagnosis, minus the profile warning and suitability flag, which no screen shows.
export function publicAnalysis(analysis: Record<string, unknown> | null | undefined, isAdmin: boolean) {
  if (!analysis) return null
  if (isAdmin) {
    const rest = { ...analysis }
    delete rest.storyWarning
    delete rest.meetsAllEssential
    return rest
  }
  const { jobSummary, essentialCriteria, desirableCriteria, criteriaMethods, keyDuties } = analysis
  return { jobSummary, essentialCriteria, desirableCriteria, criteriaMethods, keyDuties }
}
