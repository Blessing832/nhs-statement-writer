'use client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AiProvider } from '@/lib/llm'

const KEY = 'easeme_ai_provider'
const listeners = new Set<() => void>()

function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) cb() }
  window.addEventListener('storage', onStorage)
  return () => { listeners.delete(cb); window.removeEventListener('storage', onStorage) }
}

function stored(): AiProvider {
  try { return localStorage.getItem(KEY) === 'mistral' ? 'mistral' : 'claude' } catch { return 'claude' }
}

export interface AiChoice {
  // The engine that will actually be used: Mistral only when it is chosen and set up on the server
  provider: AiProvider
  chosen: AiProvider
  mistralAvailable: boolean
  setChosen: (p: AiProvider) => void
}

// Remembers the choice in this browser. The server and the first render always show Claude, so
// there is no mismatch while the page loads.
export function useAiChoice(): AiChoice {
  const chosen = useSyncExternalStore(subscribe, stored, () => 'claude' as AiProvider)
  const [mistralAvailable, setMistralAvailable] = useState(false)

  useEffect(() => {
    let live = true
    fetch('/api/ai-providers')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (live) setMistralAvailable(d?.mistral === true) })
      .catch(() => {})
    return () => { live = false }
  }, [])

  const setChosen = (p: AiProvider) => {
    try { localStorage.setItem(KEY, p) } catch { /* storage unavailable */ }
    listeners.forEach(l => l())
  }

  return { provider: chosen === 'mistral' && mistralAvailable ? 'mistral' : 'claude', chosen, mistralAvailable, setChosen }
}

// A small collapsed section at the bottom of the writing form.
export function AiEngineChoice({ ai, disabled = false }: { ai: AiChoice; disabled?: boolean }) {
  const label = ai.provider === 'mistral' ? 'Mistral' : 'Claude'
  return (
    <details className="rounded-md border border-gray-200 bg-white text-sm">
      <summary className="cursor-pointer select-none px-3 py-2.5 text-gray-600 min-h-[44px] flex items-center">
        AI engine: <span className="ml-1 font-semibold text-gray-800">{label}</span>
      </summary>
      <fieldset className="px-3 pb-3 pt-1 space-y-2" disabled={disabled}>
        <legend className="sr-only">Choose the AI engine that writes the statement</legend>
        <label className="flex items-start gap-3 cursor-pointer min-h-[44px] py-1">
          <input
            type="radio"
            name="ai-engine"
            checked={ai.provider === 'claude'}
            onChange={() => ai.setChosen('claude')}
            className="mt-1 h-4 w-4 accent-[#0B4F6C]"
          />
          <span>
            <span className="font-medium text-gray-800">Claude</span>
            <span className="block text-xs text-gray-500">The current writer (Anthropic).</span>
          </span>
        </label>
        <label className={`flex items-start gap-3 min-h-[44px] py-1 ${ai.mistralAvailable ? 'cursor-pointer' : 'opacity-60'}`}>
          <input
            type="radio"
            name="ai-engine"
            checked={ai.provider === 'mistral'}
            disabled={!ai.mistralAvailable}
            onChange={() => ai.setChosen('mistral')}
            className="mt-1 h-4 w-4 accent-[#0B4F6C]"
          />
          <span>
            <span className="font-medium text-gray-800">Mistral</span>
            <span className="block text-xs text-gray-500">
              {ai.mistralAvailable
                ? 'Cheaper and faster. The candidate’s details are sent to Mistral instead of Anthropic.'
                : 'Not set up yet. It needs a Mistral key on the server.'}
            </span>
          </span>
        </label>
      </fieldset>
    </details>
  )
}
