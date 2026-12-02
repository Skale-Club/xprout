'use client'

import { useEffect, useState } from 'react'

const endpoint = '/api/superadmin/content-reports'
type Report = {
  id: string
  tenant_id: string
  tenant_slug: string
  tenant_name: string
  kind: 'merchant' | 'menu' | 'assistant'
  reason: 'harmful' | 'misleading' | 'other'
  created_at: string
  menu_name: string | null
  menu_slug: string | null
  assistant_excerpt: string | null
}
const labels = { merchant: 'Restaurant', menu: 'Menu', assistant: 'Assistant answer' }
const reasons = { harmful: 'Harmful content', misleading: 'Misleading content', other: 'Other concern' }

export default function ContentReportsClient() {
  const [reports, setReports] = useState<Report[] | null>(null)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState('')

  useEffect(() => {
    const request = new AbortController()
    void fetch(endpoint, { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error('Queue unavailable')
      setReports(await response.json())
    }).catch(() => { if (!request.signal.aborted) setFeedback('The moderation queue is unavailable.') })
    return () => request.abort()
  }, [])

  async function resolve(report: Report, decision: 'action-taken' | 'dismissed') {
    setPending(true)
    setFeedback('')
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: report.id, decision }),
      })
      if (!response.ok) throw new Error('Decision unavailable')
      setReports(previous => previous?.filter(item => item.id !== report.id) ?? [])
      setFeedback('Moderation decision recorded.')
    } catch { setFeedback('The decision could not be recorded. Refresh the queue and try again.') }
    finally { setPending(false) }
  }

  return <section className="mx-auto max-w-4xl space-y-5 px-4 py-6">
    <h1 className="text-2xl font-semibold">Content reports</h1>
    <p className="text-sm text-zinc-700">Use the restaurant controls to change availability. Record action taken after making the change.</p>
    {feedback && <p role="status" className="rounded-md border p-3">{feedback}</p>}
    {reports?.length === 0 && <p>No open reports.</p>}
    <ul className="space-y-3">
      {reports?.map(report => <li key={report.id} className="space-y-3 rounded-lg border bg-white p-4">
        <div>
          <h2 className="font-semibold">{report.tenant_name}</h2>
          <p className="text-sm text-zinc-700">{labels[report.kind]} · {reasons[report.reason]} · {new Date(report.created_at).toLocaleDateString()}</p>
          {report.menu_name && <p className="text-sm">{report.menu_name}</p>}
        </div>
        {report.assistant_excerpt && <blockquote className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-sm">{report.assistant_excerpt}</blockquote>}
        <div className="flex flex-wrap gap-2">
          <a className="rounded-md border px-3 py-2" href={`/tenants/${report.tenant_id}`}>Manage restaurant</a>
          <button type="button" className="rounded-md border px-3 py-2" disabled={pending} onClick={() => void resolve(report, 'action-taken')}>Record action taken</button>
          <button type="button" className="rounded-md border px-3 py-2" disabled={pending} onClick={() => void resolve(report, 'dismissed')}>Dismiss report</button>
        </div>
      </li>)}
    </ul>
  </section>
}
