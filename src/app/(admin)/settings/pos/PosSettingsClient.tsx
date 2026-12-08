'use client'

import { useCallback, useEffect, useState } from 'react'
import { POS_GUIDES } from '@/lib/pos/registry'
import type { PosOverview, PosProvider, SandboxCatalogItem, SandboxCatalogPage } from '@/lib/pos/types'
import { POS_SINGLE_ATTEMPT_PROVIDERS } from '@/lib/pos/types'

type Product = { id: string; name: string; price: string | number; variation_id: string | null }
type OAuthLocation = { id: string; name: string; currency: string; merchantId: string }
const button = 'rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40'
const input = 'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900'

async function api<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error ?? 'POS setup is unavailable')
  return data as T
}
export default function PosSettingsClient() {
  const [overview, setOverview] = useState<PosOverview | null>(null)
  const [provider, setProvider] = useState<PosProvider>('square')
  const [token, setToken] = useState(''), [location, setLocation] = useState('')
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const [catalog, setCatalog] = useState<SandboxCatalogItem[]>([]), [nextCursor, setNextCursor] = useState<string | null>(null)
  const [pageCursor, setPageCursor] = useState<string | undefined>(), [products, setProducts] = useState<Product[]>([])
  const [productId, setProductId] = useState(''), [variationId, setVariationId] = useState(''), [orderId, setOrderId] = useState('')
  const [reconciliationIds, setReconciliationIds] = useState<Record<string, string>>({})
  const [oauthAttempt, setOauthAttempt] = useState<string | null>(null), [oauthLocations, setOauthLocations] = useState<OAuthLocation[]>([]), [oauthLocationId, setOauthLocationId] = useState('')
  const load = useCallback(async () => { setOverview(await api<PosOverview>('/api/admin/pos')) }, [])
  useEffect(() => {
    let active = true
    const params = new URLSearchParams(window.location.search)
    api<PosOverview>('/api/admin/pos').then(data => {
      if (!active) return
      setOverview(data)
      if (params.get('pos_provider') === 'clover') {
        setProvider('clover')
        if (params.get('pos_result') === 'access_denied') setMessage({ error: true, text: 'Clover access was declined. You can restart authorization.' })
      }
    }).catch(error => { if (active) setMessage({ error: true, text: error.message }) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    const params = new URLSearchParams(window.location.search), attempt = params.get('pos_setup')
    let active = true
    if (attempt) api<OAuthLocation[]>(`/api/admin/pos?${new URLSearchParams({ view: 'oauth-locations', attempt })}`).then(locations => {
      if (!active) return
      setOauthAttempt(attempt); setOauthLocations(locations); setOauthLocationId(locations.length === 1 ? locations[0].id : '')
      if (!locations.length) setMessage({ error: true, text: 'No active, supported Square Sandbox location was found for this seller.' })
    }).catch(error => { if (active) setMessage({ error: true, text: error.message }) })
    return () => { active = false }
  }, [])
  const guide = POS_GUIDES.find(guide => guide.id === provider)!
  const singleAttempt = POS_SINGLE_ATTEMPT_PROVIDERS.includes(provider)
  const connection = overview?.connections.find(connection => connection.provider === provider)
  const enabled = overview?.allowedProviders.includes(provider) === true
  const canConnect = enabled && overview?.schemaReady && overview.sandboxEnabled && guide.implementation === 'sandbox'

  async function run(operation: () => Promise<void>, success?: string) {
    setBusy(true); setMessage(null)
    try { await operation(); if (success) setMessage({ error: false, text: success }) }
    catch (error) { setMessage({ error: true, text: error instanceof Error ? error.message : 'POS setup is unavailable' }) }
    finally { setBusy(false) }
  }
  async function loadCatalog(cursor?: string) {
    const params = new URLSearchParams({ view: 'catalog', provider })
    if (cursor) params.set('cursor', cursor)
    const page = await api<SandboxCatalogPage>(`/api/admin/pos?${params}`)
    setCatalog(page.items); setNextCursor(page.cursor); setPageCursor(cursor); setVariationId('')
    setProducts(await api<Product[]>(`/api/admin/pos?${new URLSearchParams({ view: 'products', provider })}`))
  }
  return <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
    <header><h1 className="text-2xl font-semibold text-zinc-900">POS integrations</h1><p className="mt-2 text-sm text-zinc-600">Connect your restaurant’s point of sale with guided setup. Your platform administrator chooses which providers are available.</p></header>
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"><strong>Testing stage.</strong> These connections are not approved for live restaurant operations. Each provider must pass its complete acceptance test before production activation.</div>
    {message && <p role={message.error ? 'alert' : 'status'} className={`rounded-lg p-3 text-sm ${message.error ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}>{message.text}</p>}
    {!overview && !message && <p role="status">Loading POS setup…</p>}
    {overview && <>
      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
        <h2 className="text-lg font-semibold">1. Choose your POS</h2>
        <label className="block text-sm font-medium" htmlFor="pos-provider">System</label>
        <select id="pos-provider" className={input} value={provider} disabled={busy} onChange={event => { setProvider(event.target.value as PosProvider); setCatalog([]); setNextCursor(null); setProductId(''); setVariationId(''); setToken(''); setLocation(''); setMessage(null) }}>
          {POS_GUIDES.map(item => <option key={item.id} value={item.id}>{item.name}{overview.allowedProviders.includes(item.id) ? '' : ' — administrator approval required'}</option>)}
        </select>
        <p className="text-sm text-zinc-600">{guide.product}</p>
        <p className="text-sm">{enabled ? 'Enabled for this restaurant.' : 'Ask your platform administrator to enable this provider for your restaurant.'} {connection ? `Sandbox account connected: ${connection.name}.` : 'No account connected.'}</p>
        {!overview.schemaReady && <p className="text-sm text-amber-800">Setup is waiting for the platform’s database update.</p>}
        {!overview.sandboxEnabled && <p className="text-sm text-amber-800">Sandbox testing has not been enabled in this environment.</p>}
      </section>
      <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
        <h2 className="text-lg font-semibold">2. Follow the {guide.name} setup guide</h2>
        <p className="text-sm text-zinc-700"><strong>You will need:</strong> {guide.requirement}</p>
        <ol className="list-decimal space-y-3 pl-5 text-sm text-zinc-700">{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
        <div className="flex flex-wrap gap-3">{guide.documents.map(document => <a className="text-sm font-medium text-blue-700 underline" key={document.url} href={document.url} target="_blank" rel="noopener noreferrer">{document.title} ↗</a>)}</div>
        <details className="rounded-lg bg-zinc-50 p-3 text-sm"><summary className="cursor-pointer font-medium">Current support and requirements</summary><ul className="mt-2 list-disc space-y-2 pl-5">{guide.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul></details>
      </section>
      {guide.implementation === 'sandbox' && <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
        <h2 className="text-lg font-semibold">3. Connect a Sandbox account</h2>
        {provider === 'clover' && <>
          <p className="text-sm text-zinc-600">Open the intended Clover test merchant, then authorize Xprout with the configured application permissions. Your connection stays tied to this restaurant and signed-in session.</p>
          <button className={button} disabled={!canConnect || !overview.cloverOAuthConfigured || busy} onClick={() => void run(async () => { const result = await api<{ url: string }>('/api/admin/pos/clover/authorize', {}); window.location.assign(result.url) })}>Authorize with Clover Sandbox</button>
          {!overview.cloverOAuthConfigured && <p className="text-sm text-amber-800">The platform administrator must configure Clover authorization and its HTTPS development callback first.</p>}
        </>}
        {provider === 'square' && <>
        <p className="text-sm text-zinc-600">Open the intended test seller’s Square Sandbox Dashboard in this browser first, then authorize Xprout. Square Sandbox cannot sign you in from its authorization page.</p>
        <button className={button} disabled={!canConnect || !overview.squareOAuthConfigured || busy} onClick={() => void run(async () => { const result = await api<{ url: string }>('/api/admin/pos/square/authorize', {}); window.location.assign(result.url) })}>Authorize with Square Sandbox</button>
        {!overview.squareOAuthConfigured && <p className="text-sm text-amber-800">The platform administrator must configure the Square Sandbox application before account authorization is available.</p>}
        {oauthAttempt && !!oauthLocations.length && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run(async () => {
          setOverview(await api<PosOverview>('/api/admin/pos', { action: 'oauth-location', attempt: oauthAttempt, locationId: oauthLocationId })); setOauthAttempt(null); setOauthLocations([]); setCatalog([])
          window.history.replaceState(null, '', window.location.pathname)
        }, 'Authorized Square Sandbox account connected to the selected location.') }}>
          <label htmlFor="pos-oauth-location" className="block text-sm font-medium">Choose the authorized restaurant location</label>
          <select id="pos-oauth-location" className={input} value={oauthLocationId} onChange={event => setOauthLocationId(event.target.value)} disabled={busy} required><option value="">Choose a location</option>{oauthLocations.map(item => <option key={item.id} value={item.id}>{item.name} — {item.currency}</option>)}</select>
          <button className={button} disabled={busy || !oauthLocationId}>Connect this location</button>
        </form>}
        </>}
        {provider === 'toast' && <p className="text-sm text-zinc-600">Toast must approve ordering access and issue a test restaurant and application credentials first. Follow the guide above; a standard analytics account cannot submit orders. Developer-assisted credentials are required for this test connector.</p>}
        {provider === 'clover' && <p className="text-sm text-zinc-600">Use the North American Clover Sandbox and a test merchant with Xprout installed. An authorized developer assists with the test credentials. Live restaurant authorization and acceptance are separate steps.</p>}
        {provider === 'simphony' && <p className="text-sm text-zinc-600">Oracle must provision an isolated Cloud Lab first. Follow the guide above with your POS administrator to confirm the training employee, revenue center and pickup order type. Developer-assisted setup and live acceptance are required.</p>}
        {provider === 'par' && <p className="text-sm text-zinc-600">PAR must provision an isolated APIINT test store first. Your platform operator confirms its currency and pickup setup and pins the location token. Developer-assisted credentials and live order acceptance are required.</p>}
        <details className="space-y-3 rounded-lg border border-zinc-200 p-3"><summary className="cursor-pointer text-sm font-medium">Advanced developer setup: Sandbox credentials</summary>
        <form className="space-y-3" autoComplete="off" onSubmit={event => { event.preventDefault(); void run(async () => { try { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'connect', provider, accessToken: token, locationId: location })); setCatalog([]); setNextCursor(null) } finally { setToken('') } }, 'Sandbox account verified and connected. Production readiness is still pending.') }}>
          <label className="block text-sm font-medium" htmlFor="pos-token">{['toast', 'simphony', 'par'].includes(provider) ? `${guide.name} Sandbox credential JSON` : 'Sandbox access token'}</label>
          <input id="pos-token" type="password" className={input} autoComplete="off" value={token} onChange={event => setToken(event.target.value)} disabled={!canConnect || busy} required maxLength={8000} />
          <label className="block text-sm font-medium" htmlFor="pos-location">{provider === 'toast' ? 'Toast test restaurant GUID' : provider === 'clover' ? 'Clover test merchant ID' : provider === 'simphony' ? 'Location reference:revenue center' : provider === 'par' ? 'Approved test location-token fingerprint' : 'Sandbox location ID'}</label>
          <input id="pos-location" className={input} value={location} onChange={event => setLocation(event.target.value)} disabled={!canConnect || busy} required maxLength={192} />
          <button className={button} disabled={!canConnect || busy}>{busy ? 'Working…' : connection ? 'Replace Sandbox connection' : 'Verify and connect Sandbox'}</button>
        </form>
        </details>
        {connection && <button className="text-sm font-medium text-red-700 underline disabled:opacity-40" disabled={busy} onClick={() => void run(async () => { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'disconnect', provider })); setCatalog([]); setProducts([]) }, 'Disconnected. Pending deliveries will not be sent.')}>Disconnect {connection.name}</button>}
      </section>}
      {connection && canConnect && <>
        <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold">4. Match your test products</h2>
          <p className="text-sm text-zinc-600">Create matching products and prices in Xprout’s development menu and {guide.name}’s Sandbox catalog. Only simple, fixed-price products are supported in this test.</p>
          <button className={button} disabled={busy} onClick={() => void run(() => loadCatalog())}>Load Sandbox catalog</button>
          {!!catalog.length && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run(async () => { setProducts(await api<Product[]>('/api/admin/pos', { action: 'map', provider, productId, variationId, cursor: pageCursor })) }, 'Product matched to the current POS catalog.') }}>
            <label htmlFor="xprout-product" className="block text-sm font-medium">Xprout test product</label>
            <select id="xprout-product" className={input} value={productId} onChange={event => setProductId(event.target.value)} disabled={busy} required><option value="">Choose a product</option>{products.map(product => <option key={product.id} value={product.id}>{product.name} — {product.price}{product.variation_id ? ' (matched)' : ''}</option>)}</select>
            <label htmlFor="pos-product" className="block text-sm font-medium">{guide.name} Sandbox product</label>
            <select id="pos-product" className={input} value={variationId} onChange={event => setVariationId(event.target.value)} disabled={busy} required><option value="">Choose its matching variation</option>{catalog.map(item => <option key={item.id} value={item.id}>{item.name} — {item.currency} {(item.priceMinor / 100).toFixed(2)}</option>)}</select>
            <button className={button} disabled={busy || !productId || !variationId}>Save product match</button>
          </form>}
          {!catalog.length && <p className="text-sm text-zinc-500">No eligible products loaded. Check fixed prices, availability and required modifiers in {guide.name}.</p>}
          {nextCursor && <button className="text-sm text-blue-700 underline disabled:opacity-40" disabled={busy} onClick={() => void run(() => loadCatalog(nextCursor))}>Next catalog page</button>}
        </section>
        <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold">5. Send a Xprout test order and read it back</h2>
          <p className="text-sm text-zinc-600">Place an immediate pickup order in the development menu using the matched products. Use no modifiers, notes, taxes, discounts or tips in this first acceptance test. Add its order ID below, then send the delivery. Waiting-for-payment orders are held.</p>
          <form className="flex flex-col gap-3 sm:flex-row" onSubmit={event => { event.preventDefault(); void run(async () => { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'queue', provider, orderId })); setOrderId('') }, 'Order added to the durable POS delivery queue.') }}>
            <label htmlFor="pos-order" className="sr-only">Xprout development order ID</label>
            <input id="pos-order" className={input} placeholder="Xprout development order ID" value={orderId} onChange={event => setOrderId(event.target.value)} required disabled={busy} />
            <button className={`${button} shrink-0`} disabled={busy}>Add test order</button>
          </form>
          <button className="text-sm text-blue-700 underline disabled:opacity-40" disabled={busy} onClick={() => void run(load)}>Reload deliveries</button>
          <ul className="space-y-3">{overview.jobs.filter(job => job.provider === provider).map(job => <li key={job.id} className="space-y-2 rounded-lg border border-zinc-200 p-3 text-sm">
            <p className="break-all font-medium">Xprout order {job.orderId}</p>
            <p>Delivery: {job.state}. Attempts: {job.attempts}/{singleAttempt ? 1 : 5}.{job.externalId && <> {guide.name} order: <span className="break-all">{job.externalId}</span>. Status: {job.externalState}. Pickup: {job.fulfillmentState ?? 'not read back'}.</>}</p>
            {job.paymentId && <p className="break-all">Synthetic Sandbox payment verified: {job.paymentId}. No card was charged.</p>}
            {job.errorCode && <p role="status" className="text-amber-800">Needs attention: {job.errorCode.replaceAll('_', ' ')}.</p>}
            {job.state !== 'submitted' && <button className={button} disabled={busy || job.attempts >= 5 || (singleAttempt && job.attempts > 0)} onClick={() => void run(async () => { try { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'send', jobId: job.id })) } finally { await load() } }, `${guide.name} Sandbox accepted the order. Payment and kitchen acceptance are separate checks.`)}>{singleAttempt ? 'Send test delivery once' : 'Send / retry same delivery'}</button>}
            {singleAttempt && job.state !== 'submitted' && job.attempts > 0 && <form className="space-y-2 rounded-lg bg-amber-50 p-3" onSubmit={event => { event.preventDefault(); void run(async () => { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'reconcile', jobId: job.id, externalId: reconciliationIds[job.id] ?? '' })) }, `Existing ${guide.name} order verified against the original Xprout delivery.`) }}>
              <p>Find the order by its Xprout reference in {guide.name}, then verify its existing order ID here. No new order is sent during verification. A running attempt must finish first.</p>
              <label className="block font-medium" htmlFor={`pos-reconcile-${job.id}`}>Existing {guide.name} order ID</label>
              <input id={`pos-reconcile-${job.id}`} className={input} value={reconciliationIds[job.id] ?? ''} onChange={event => setReconciliationIds(previous => ({ ...previous, [job.id]: event.target.value }))} disabled={busy} required maxLength={192} />
              <button className={button} disabled={busy || !reconciliationIds[job.id]?.trim()}>Verify existing {guide.name} order</button>
            </form>}
            {job.externalId && <button className={`${button} ml-2`} disabled={busy} onClick={() => void run(async () => { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'status', jobId: job.id })) }, `Order status read back from ${guide.name} Sandbox.`)}>Refresh status</button>}
            {provider === 'square' && job.externalId && !job.paymentId && <button className={`${button} ml-2`} disabled={busy} onClick={() => void run(async () => { setOverview(await api<PosOverview>('/api/admin/pos', { action: 'sandbox-payment', jobId: job.id })) }, 'Synthetic payment recorded and verified in Square Sandbox. No card was charged.')}>Record synthetic Sandbox payment</button>}
          </li>)}</ul>
        </section>
      </>}
    </>}
  </div>
}
