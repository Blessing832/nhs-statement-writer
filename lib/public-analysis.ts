// What a browser may receive about the analysis. The writer's own remarks (gaps, notes, questions,
// warnings, suitability flags, verdicts) are never sent to any screen, applicant or admin.
// Only the person specification and a short role overview go out.
export function publicAnalysis(analysis: Record<string, unknown> | null | undefined, _isAdmin?: boolean) {
  void _isAdmin
  if (!analysis) return null
  const { jobSummary, essentialCriteria, desirableCriteria, criteriaMethods, keyDuties } = analysis
  return { jobSummary, essentialCriteria, desirableCriteria, criteriaMethods, keyDuties }
}
