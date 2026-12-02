'use client'

import { useEffect, useState, type FormEvent } from 'react'

const endpoint = '/api/superadmin/account-deletions'

type QueueItem = {
  id: string
  subject_id: string
  role: string
  tenant_id: string | null
  source: 'session' | 'support'
  requested_at: string
}

type Plan = {
  id: string
  planId: string | null
  expiresAt: string | null
  blockers: string[]
  affected: Record<string, number>
}

const blockerLabels: Record<string, string> = {
  'restaurant-handoff': 'An active restaurant needs another verified administrator.',
  'restaurant-subscription': 'The inactive restaurant still has a subscription to resolve.',
  'active-orders': 'Some affected orders are still open.',
  'ambiguous-phone': 'Another account is associated with this phone. Verify the data ownership.',
  'pending-provider-work': 'Related provider work needs to be resolved.',
  'privileged-operation-records': 'Privileged records require a separate retention review.',
  'large-case': 'The request exceeds the single-case processing limit.',
}

async function request<T>(options?: object): Promise<T> {
  const response = await fetch(endpoint, options ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
  } : undefined)
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'The service is unavailable.')
  return data
}

export default function AccountDeletionsClient() {
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [subjectId, setSubjectId] = useState('')
  const [ownershipVerified, setOwnershipVerified] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void request<QueueItem[]>().then(value => { if (active) setQueue(value) })
      .catch(error => { if (active) setFeedback(error.message) })
    return () => { active = false }
  }, [])

  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setFeedback('')
    try { await action() }
    catch (error) { setFeedback(error instanceof Error ? error.message : 'The service is unavailable.') }
    finally { setBusy(false) }
  }

  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ownershipVerified) return
    void perform(async () => {
      const result = await request<{ id: string }>({ action: 'record', subjectId: subjectId.trim(), ownershipVerified })
      setFeedback(`Request recorded. Reference ${result.id}.`)
      setSubjectId('')
      setOwnershipVerified(false)
      setQueue(await request<QueueItem[]>())
    })
  }

  function review(id: string) {
    setPlan(null)
    setConfirmation('')
    void perform(async () => {
      const result = await request<Plan & { status: string }>({ action: 'plan', id })
      if (result.status === 'fulfilled') {
        setQueue(await request<QueueItem[]>())
        setFeedback('Account already deleted.')
      } else setPlan(result)
    })
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!plan?.planId || confirmation.trim() !== plan.id) return
    void perform(async () => {
      const result = await request<{ id: string; status: string }>({ action: 'apply', id: plan.id, planId: plan.planId })
      if (result.status !== 'fulfilled') throw new Error('Account deletion was not confirmed.')
      setPlan(null)
      setConfirmation('')
      setFeedback(`Account deleted. Reference ${result.id}.`)
      setQueue(await request<QueueItem[]>())
    })
  }

  return <div className="mx-auto max-w-4xl space-y-8 px-4 py-6">
    <h1 className="text-2xl font-semibold">Account deletion requests</h1>
    {feedback && <p role="status" className="break-words rounded-lg border p-3">{feedback}</p>}
    <form onSubmit={record} className="space-y-3 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">Record a verified support request</h2>
      <label className="block">Account ID
        <input className="mt-1 block w-full rounded-md border p-2" value={subjectId} onChange={event => setSubjectId(event.target.value)} required maxLength={36} />
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={ownershipVerified} onChange={event => setOwnershipVerified(event.target.checked)} />
        I verified the account holder through their existing sign-in contact and confirmed their request.
      </label>
      <button type="submit" className="rounded-md bg-zinc-900 px-4 py-2 text-white disabled:opacity-50" disabled={busy || !ownershipVerified}>Record request</button>
    </form>
    <section className="space-y-3">
      <h2 className="font-semibold">Open requests</h2>
      {queue.length === 0 && <p>No requests in the queue.</p>}
      <ul className="space-y-2">
        {queue.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-white p-3">
          <div className="break-all text-sm">
            <p>{item.id}</p>
            <p>{item.role} · {item.source} · {new Date(item.requested_at).toLocaleDateString()}</p>
            <p>Account {item.subject_id}{item.tenant_id ? ` · Restaurant ${item.tenant_id}` : ''}</p>
          </div>
          <button type="button" className="rounded-md border px-3 py-2 disabled:opacity-50" disabled={busy} onClick={() => review(item.id)}>Review</button>
        </li>)}
      </ul>
    </section>
    {plan && <form onSubmit={apply} className="space-y-3 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">Review deletion</h2>
      <p className="break-all">Request {plan.id}</p>
      <p>{plan.affected.orders} orders, {plan.affected.conversations} conversations, {plan.affected.contactForms} contact submissions.</p>
      {plan.blockers.length > 0 && <ul className="list-disc space-y-1 pl-5">
        {[...new Set(plan.blockers)].map(code => <li key={code}>{blockerLabels[code] ?? code}</li>)}
      </ul>}
      {plan.planId && <>
        <p>This permanently removes account data. Use this plan in the current session before your recent sign-in expires.</p>
        <label className="block">Enter the request reference to confirm
          <input className="mt-1 block w-full rounded-md border p-2" value={confirmation} onChange={event => setConfirmation(event.target.value)} required maxLength={36} />
        </label>
        <button type="submit" className="rounded-md bg-red-700 px-4 py-2 text-white disabled:opacity-50" disabled={busy || confirmation.trim() !== plan.id}>Delete account</button>
      </>}
    </form>}
  </div>
}
