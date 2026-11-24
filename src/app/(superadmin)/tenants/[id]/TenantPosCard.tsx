'use client'

import { useEffect, useState } from 'react'
import { POS_GUIDES } from '@/lib/pos/registry'
import type { PosOverview, PosProvider } from '@/lib/pos/types'

export default function TenantPosCard({ tenantId }: { tenantId: string }) {
  const url = `/api/superadmin/tenants/${tenantId}/pos`
  const [data, setData] = useState<PosOverview | null>(null), [selected, setSelected] = useState<PosProvider[]>([])
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'POS settings are unavailable')
      setData(body); setSelected(body.allowedProviders)
    }).catch(error => { if (!controller.signal.aborted) setMessage(error.message) })
    return () => controller.abort()
  }, [url])
  async function save() {
    setBusy(true); setMessage(null)
    try {
      const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providers: selected }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'POS settings could not be saved')
      setData(body); setSelected(body.allowedProviders); setMessage('POS permissions saved. The client connects their own account in Settings → POS integrations.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'POS settings could not be saved') }
    finally { setBusy(false) }
  }
  return <section className="space-y-4 rounded-xl border border-zinc-700 bg-zinc-900 p-5 text-zinc-100">
    <div><h2 className="text-lg font-semibold">POS integrations</h2><p className="mt-1 text-sm text-zinc-400">Choose the providers this client can set up. All start disabled. Disabling a connected provider disconnects it and stops pending deliveries.</p></div>
    <p className="rounded-lg bg-amber-950/50 p-3 text-sm text-amber-200">Development stage. Enabling a provider grants setup access; it does not certify compatibility or enable production ordering. Square and Toast have Sandbox connectors; each requires its own acceptance checks.</p>
    <fieldset disabled={busy || !data?.schemaReady || !data.sandboxEnabled} className="grid gap-3 sm:grid-cols-2">
      <legend className="sr-only">Allowed POS providers</legend>
      {POS_GUIDES.map(guide => <label key={guide.id} className="flex items-start gap-3 rounded-lg border border-zinc-700 p-3">
        <input type="checkbox" className="mt-1" checked={selected.includes(guide.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, guide.id] : previous.filter(provider => provider !== guide.id))} />
        <span><span className="block text-sm font-medium">{guide.name}</span><span className="text-xs text-zinc-400">{guide.implementation === 'sandbox' ? 'Sandbox connector; live acceptance pending' : 'Connector and provider access pending'}</span></span>
      </label>)}
    </fieldset>
    {data && !data.schemaReady && <p className="text-sm text-amber-200">Apply the POS database migration before editing permissions.</p>}
    {data && !data.sandboxEnabled && <p className="text-sm text-amber-200">POS setup is available only in an explicitly enabled development environment.</p>}
    <button className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-40" disabled={busy || !data?.schemaReady || !data.sandboxEnabled} onClick={() => void save()}>{busy ? 'Saving…' : 'Save POS permissions'}</button>
    {message && <p role="status" className="text-sm text-zinc-300">{message}</p>}
  </section>
}
