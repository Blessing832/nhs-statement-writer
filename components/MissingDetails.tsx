'use client'
import { useState } from 'react'
import { StatementAnalysis } from '@/lib/types'

// Admin only: a plain list of the details the writer could not find in the candidate's profile,
// so they can be asked for. It makes no judgement about the candidate.
export function MissingDetails({ analysis }: { analysis: StatementAnalysis | null | undefined }) {
  const [copied, setCopied] = useState(false)
  const items = (analysis?.notesParsed?.questions ?? [])
    .map(q => q.trim())
    .filter(q => q && !/^none\.?$/i.test(q))
    .slice(0, 12)

  if (items.length === 0) return null

  return (
    <div className="mt-6 pt-4 border-t border-gray-100">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Details to ask the candidate for</p>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(items.map((q, i) => `${i + 1}. ${q}`).join('\n'))
            setCopied(true)
            setTimeout(() => setCopied(false), 2500)
          }}
          className="text-xs px-2 py-1 border border-gray-300 rounded text-gray-600 hover:bg-gray-50 cursor-pointer"
        >
          {copied ? 'Copied' : 'Copy list'}
        </button>
      </div>
      <ol className="space-y-1.5 list-none text-xs text-gray-700">
        {items.map((q, i) => (
          <li key={i} className="flex gap-1.5">
            <span className="flex-shrink-0 font-bold text-gray-400 min-w-[1.2rem]">{i + 1}.</span>
            <span>{q}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
