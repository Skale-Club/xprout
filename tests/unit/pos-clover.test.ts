import { afterEach, describe, expect, it, vi } from 'vitest'
import { CloverSandboxAdapter } from '@/lib/pos/clover'
import type { PosFetch, SandboxOrderInput } from '@/lib/pos/types'

const token = 'fixture-token'
const merchantId = 'MERCHANT00001'
const otherMerchant = 'MERCHANT00002'
const pickupId = 'PICKUP0000001'
const itemId = 'ITEM000000001'
const orderId = 'ORDER00000001'
const reference = '1a636df4-9314-41ff-8c9e-4d1a53a853f1'
const title = `Xprout ${reference}`
const origin = 'https://apisandbox.dev.clover.com'
const input: SandboxOrderInput = {
  idempotencyKey: 'local-test-only',
  reference,
  totalMinor: 1000,
  currency: 'USD',
  items: [{ variationId: itemId, version: 1700000000000, quantity: 2 }],
}
const lineItems = [{ item: { id: itemId } }, { item: { id: itemId } }]
const item = {
  id: itemId,
  name: 'Coffee',
  price: 500,
  priceType: 'FIXED',
  available: true,
  isRevenue: true,
  modifiedTime: 1700000000000,
}
const remoteOrder = {
  id: orderId,
  title,
  currency: 'USD',
  state: 'open',
  total: 1000,
  merchant: { id: merchantId },
  orderType: { id: pickupId },
  lineItems: { elements: lineItems },
}

function fixture(options: {
  merchantId?: string
  inventory?: unknown[]
  checkout?: unknown
  order?: unknown
  orderTypes?: unknown[]
  create?: () => Response
} = {}) {
  const fetcher = vi.fn<PosFetch>(async (resource, init) => {
    const url = new URL(String(resource))
    expect(url.origin).toBe(origin)
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`)
    expect(init?.redirect).toBe('error')
    const root = `/v3/merchants/${merchantId}`
    switch (url.pathname) {
      case root: return Response.json({ id: options.merchantId ?? merchantId, name: 'Coffee shop' })
      case `${root}/properties`: return Response.json({ defaultCurrency: 'USD', merchantRef: { id: merchantId } })
      case `${root}/order_types`: return Response.json({ elements: options.orderTypes ?? [{ id: pickupId, systemOrderTypeId: 'TAKE-OUT-TYPE' }] })
      case `${root}/items`: return Response.json({ elements: options.inventory ?? [item] })
      case `${root}/atomic_order/checkouts`: return Response.json(options.checkout ?? { total: 1000, orderCart: { currency: 'USD', lineItems } })
      case `${root}/atomic_order/orders`: return options.create ? options.create() : Response.json({ id: orderId }, { status: 201 })
      case `${root}/orders/${orderId}`: return Response.json(options.order ?? remoteOrder)
      default: throw new Error('Unexpected route')
    }
  })
  const adapter = new CloverSandboxAdapter(token, merchantId, fetcher)
  const createCalls = () => fetcher.mock.calls.filter(([resource]) => String(resource).endsWith('/atomic_order/orders'))
  return { adapter, fetcher, createCalls }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Clover Sandbox', () => {
  it('verifies the merchant, currency and linked take-out type', async () => {
    await expect(fixture().adapter.verifyConnection()).resolves.toEqual({
      merchantId, locationId: merchantId, name: 'Coffee shop', currency: 'USD',
    })
    await expect(fixture({ merchantId: otherMerchant }).adapter.verifyConnection()).rejects.toMatchObject({ code: 'clover_invalid_response' })
    await expect(fixture({ orderTypes: [{ id: pickupId, label: 'Take out' }] }).adapter.verifyConnection()).rejects.toMatchObject({ code: 'clover_pickup_unavailable' })
  })

  it('maps only available fixed-price revenue items without modifiers or age restrictions', async () => {
    const { adapter } = fixture({ inventory: [
      item,
      { ...item, available: false },
      { ...item, hidden: true },
      { ...item, priceType: 'VARIABLE' },
      { ...item, modifierGroups: { elements: [{ id: 'MODGRP0000001' }] } },
      { ...item, isAgeRestricted: true },
      { ...item, isRevenue: false },
    ] })
    await expect(adapter.listCatalog()).resolves.toEqual({
      items: [{ id: itemId, name: 'Coffee', priceMinor: 500, currency: 'USD', version: item.modifiedTime }],
      cursor: null,
    })
  })

  it('quotes the frozen cart, creates once, and confirms only API acceptance', async () => {
    const { adapter, fetcher, createCalls } = fixture()
    await expect(adapter.createOrder(input)).resolves.toEqual({
      externalId: orderId, state: 'OPEN', fulfillmentState: 'NOT_VERIFIED', totalMinor: 1000, currency: 'USD',
    })
    const requests = fetcher.mock.calls.map(([resource, request]) => [String(resource), request] as const)
    expect(requests.find(([url]) => url.includes('/items?'))?.[0]).toContain(`filter=id%3D${itemId}`)
    const checkout = requests.filter(([url]) => url.endsWith('/atomic_order/checkouts'))
    expect(checkout).toHaveLength(1)
    expect(createCalls()).toHaveLength(1)
    const created = createCalls()[0][1]
    expect(created?.method).toBe('POST')
    expect(created?.body).toBe(checkout[0][1]?.body)
    expect(JSON.parse(String(created?.body))).toEqual({
      orderCart: { currency: 'USD', title, note: title, orderType: { id: pickupId }, groupLineItems: false, lineItems },
    })
  })

  it('rejects a stale item or a changed checkout amount before the create request', async () => {
    const stale = fixture({ inventory: [{ ...item, modifiedTime: item.modifiedTime + 1 }] })
    await expect(stale.adapter.createOrder(input)).rejects.toMatchObject({ code: 'clover_catalog_changed' })
    expect(stale.createCalls()).toHaveLength(0)
    const changed = fixture({ checkout: { total: 1090, orderCart: { lineItems } } })
    await expect(changed.adapter.createOrder(input)).rejects.toMatchObject({ code: 'clover_order_mismatch' })
    expect(changed.createCalls()).toHaveLength(0)
  })

  it('makes one create request on ambiguous failure and strips provider messages', async () => {
    const { adapter, createCalls } = fixture({ create: () => {
      throw new Error(`network cut after dispatch with ${token}`)
    } })
    await expect(adapter.createOrder(input)).rejects.toMatchObject({
      code: 'clover_unavailable', message: 'Clover Sandbox is unavailable.',
    })
    expect(createCalls()).toHaveLength(1)
  })

  it('reads the explicit remote ID without sending or modifying an order', async () => {
    const { adapter, fetcher } = fixture()
    await expect(adapter.reconcileOrder(orderId, input)).resolves.toMatchObject({ externalId: orderId, totalMinor: 1000 })
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
  })

  it.each([
    { merchant: { id: otherMerchant } },
    { title: 'other-order', note: 'other-order' },
    { total: 1010 },
    { currency: 'CAD' },
    { lineItems: [lineItems[0]] },
    { lineItems: [{ item: { id: 'ITEM000000002' } }, lineItems[1]] },
    { state: 'voided' },
    { deletedTimestamp: 1700000000001 },
  ])('rejects a mismatched or voided provider order (%o)', async change => {
    const { adapter, fetcher } = fixture({ order: { ...remoteOrder, ...change } })
    await expect(adapter.reconcileOrder(orderId, input)).rejects.toMatchObject({ name: 'Error' })
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
  })

  it('disables network access in production', async () => {
    const { adapter, fetcher } = fixture()
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => new CloverSandboxAdapter(token, merchantId, fetcher)).toThrow('disabled in production')
    await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'clover_sandbox_disabled' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects redirected and oversized responses', async () => {
    const redirected = Object.defineProperty(Response.json({}), 'redirected', { value: true })
    const fetcher = vi.fn<PosFetch>().mockResolvedValueOnce(redirected).mockResolvedValueOnce(
      new Response('{}', { headers: { 'content-length': '2097153' } }),
    )
    const adapter = new CloverSandboxAdapter(token, merchantId, fetcher)
    await expect(adapter.listCatalog()).rejects.toMatchObject({ code: 'clover_invalid_response' })
  })

  it('times out even when the transport does not respond to abort', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<PosFetch>().mockImplementation(() => new Promise(() => {}))
    const adapter = new CloverSandboxAdapter(token, merchantId, fetcher)
    const pending = expect(adapter.listCatalog()).rejects.toMatchObject({ code: 'clover_timeout' })
    await vi.advanceTimersByTimeAsync(12_000)
    await pending
    expect(fetcher.mock.calls.every(([, request]) => request?.signal?.aborted)).toBe(true)
  })
})
