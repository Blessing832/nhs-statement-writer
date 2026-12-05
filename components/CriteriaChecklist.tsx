'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ConfirmedCriteria, CriteriaChecklistData } from '@/lib/types'

type Group = 'essential' | 'desirable'

export interface ChecklistDraft {
  ticked: Record<string, boolean>
  examples: Record<string, string>
}
const keyOf = (g: Group, i: number) => `${g}:${i}`

// Step 2 of writing a statement: the person specification as a checklist. The writer only
// claims the criteria that are ticked here.
export function CriteriaChecklist({
  data,
  admin = false,
  name,
  disabled = false,
  draft,
  onBack,
  onSubmit,
}: {
  data: CriteriaChecklistData
  admin?: boolean
  // Candidate's full name, used only for the words on this screen. It is never sent anywhere.
  name?: string | null
  disabled?: boolean
  draft?: ChecklistDraft | null
  onBack: (draft: ChecklistDraft) => void
  onSubmit: (confirmed: ConfirmedCriteria) => void
}) {
  const allKeys = useMemo(
    () => [
      ...data.essential.map((_, i) => keyOf('essential', i)),
      ...data.desirable.map((_, i) => keyOf('desirable', i)),
    ],
    [data]
  )

  const [ticked, setTicked] = useState<Record<string, boolean>>(() => {
    if (draft) return draft.ticked
    const initial: Record<string, boolean> = {}
    data.essential.forEach((c, i) => { initial[keyOf('essential', i)] = c.suggested })
    data.desirable.forEach((c, i) => { initial[keyOf('desirable', i)] = c.suggested })
    return initial
  })
  const [examples, setExamples] = useState<Record<string, string>>(draft?.examples ?? {})
  const [openExample, setOpenExample] = useState<Record<string, boolean>>({})

  const tickedCount = allKeys.filter(k => ticked[k]).length
  const allTicked = tickedCount === allKeys.length && allKeys.length > 0
  const someTicked = tickedCount > 0 && !allTicked

  const selectAllRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someTicked
  }, [someTicked])

  const setAll = (value: boolean) => {
    const next: Record<string, boolean> = {}
    allKeys.forEach(k => { next[k] = value })
    setTicked(next)
  }

  const submit = () => {
    const build = (group: Group, items: CriteriaChecklistData['essential']) =>
      items.map((c, i) => {
        const k = keyOf(group, i)
        const isTicked = ticked[k] === true
        const example = (examples[k] ?? '').trim()
        return { text: c.text, method: c.method, ticked: isTicked, example: isTicked && example ? example : undefined }
      })
    onSubmit({
      essential: build('essential', data.essential),
      desirable: build('desirable', data.desirable),
      trustValues: data.trustValues,
      jobSummary: data.jobSummary,
      jobTitle: data.jobTitle,
      organisation: data.organisation,
    })
  }

  const first = (name ?? '').trim().split(/\s+/)[0] || ''
  const subject = first || 'the candidate'
  const possessive = first ? `${first}'s` : 'their'
  const renderGroup = (title: string, group: Group, items: CriteriaChecklistData['essential']) => {
    if (items.length === 0) return null
    return (
      <section aria-label={title}>
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">{title}</h3>
        <ul className="space-y-2">
          {items.map((c, i) => {
            const k = keyOf(group, i)
            const isTicked = ticked[k] === true
            const hasExample = (examples[k] ?? '').length > 0
            return (
              <li key={k} className={`rounded-lg border px-3 py-2 ${isTicked ? 'border-blue-200 bg-blue-50/50' : 'border-gray-200 bg-white'}`}>
                <label className="flex items-start gap-3 cursor-pointer min-h-[44px] py-1">
                  <input
                    type="checkbox"
                    checked={isTicked}
                    disabled={disabled}
                    onChange={(e) => setTicked(prev => ({ ...prev, [k]: e.target.checked }))}
                    className="mt-1 h-5 w-5 flex-shrink-0 accent-[#0B4F6C]"
                  />
                  <span className="text-sm text-gray-800 leading-snug">{c.text}</span>
                </label>
                {isTicked && (
                  <div className="pl-8 pb-1">
                    {openExample[k] || hasExample ? (
                      <textarea
                        value={examples[k] ?? ''}
                        onChange={(e) => setExamples(prev => ({ ...prev, [k]: e.target.value }))}
                        disabled={disabled}
                        rows={2}
                        maxLength={900}
                        placeholder={admin ? `One real example, in ${possessive} own words (optional)` : 'One real example, in your own words (optional)'}
                        aria-label={`Example for: ${c.text}`}
                        className="w-full mt-1 px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-200 resize-y"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setOpenExample(prev => ({ ...prev, [k]: true }))}
                        className="text-xs font-medium cursor-pointer underline underline-offset-2"
                        style={{ color: '#0B4F6C' }}
                      >
                        Add an example (optional)
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    )
  }

  return (
    <div className="max-w-2xl mx-auto w-full px-4 sm:px-6 py-6 pb-28">
      <div className="bg-white rounded-xl border border-gray-200 p-5 sm:p-6">
        <h2 className="text-lg font-bold text-gray-900">
          {admin ? `Tick what ${subject} meets` : first ? `Tick what applies to you, ${first}` : 'Tick what applies to you'}
        </h2>
        {admin ? (
          <p className="text-sm text-gray-600 mt-1 leading-relaxed">
            Tick every requirement {subject} meets. The statement will only say {subject} meets the ones ticked.
            For any ticked requirement you can add one real example in {possessive} own words. Requirements already found in {possessive} profile are ticked for you: check them and change any that are wrong.
          </p>
        ) : (
          <p className="text-sm text-gray-600 mt-1 leading-relaxed">
            Tick every requirement you meet. The statement will only say you meet the ones ticked.
            For any ticked requirement you can add one real example in your own words. Requirements already found in your profile are ticked for you: check them and change any that are wrong.
          </p>
        )}

        <div className="flex items-center justify-between gap-3 mt-4 mb-4 pb-3 border-b border-gray-100">
          <label className="flex items-center gap-3 cursor-pointer min-h-[44px]">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allTicked}
              disabled={disabled}
              onChange={(e) => setAll(e.target.checked)}
              className="h-5 w-5 accent-[#0B4F6C]"
            />
            <span className="text-sm font-semibold text-gray-800">Select all</span>
          </label>
          <p className="text-xs text-gray-500" aria-live="polite">{tickedCount} of {allKeys.length} ticked</p>
        </div>

        <div className="space-y-6">
          {renderGroup('Essential', 'essential', data.essential)}
          {renderGroup('Desirable', 'desirable', data.desirable)}
        </div>
      </div>

      <div className="fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-gray-200 px-4 py-3">
        <div className="max-w-2xl mx-auto flex items-center gap-3">
          <button
            type="button"
            onClick={() => onBack({ ticked, examples })}
            disabled={disabled}
            className="px-4 py-3 text-sm font-medium text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50 cursor-pointer min-h-[44px]"
          >
            Back
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={disabled || tickedCount === 0}
            className="flex-1 py-3 text-sm font-semibold text-white rounded-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]"
            style={{ backgroundColor: '#0B4F6C' }}
          >
            {tickedCount === 0 ? 'Tick at least one requirement' : `Write the statement (${tickedCount} ticked)`}
          </button>
        </div>
      </div>
    </div>
  )
}
