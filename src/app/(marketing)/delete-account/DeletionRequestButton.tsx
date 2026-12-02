'use client'

import { useState } from 'react'

export default function DeletionRequestButton({ action, sent, unavailable }: {
  action: string
  sent: string
  unavailable: string
}) {
  const [result, setResult] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit() {
    setPending(true)
    setResult(null)
    try {
      const response = await fetch('/api/account-deletion', { method: 'POST' })
      const data = await response.json()
      if (!response.ok || typeof data.id !== 'string') throw new Error('Request unavailable')
      setResult(`${sent} ${data.id}.`)
    } catch {
      setResult(unavailable)
    } finally {
      setPending(false)
    }
  }

  return <>
    <button type="button" className="mk-btn mk-btn-solid mt-4" onClick={submit} disabled={pending} aria-busy={pending}>
      {action}
    </button>
    {result && <p role="status" className="mt-4 break-words">{result}</p>}
  </>
}
