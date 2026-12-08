import { describe, expect, it, vi } from 'vitest'
import { SquareSandboxAdapter } from '@/lib/pos/square'
import { PosError, type PosFetch } from '@/lib/pos/types'

const token = 'sandbox-test-token'
const locationId = 'S8GWD5R9QB376'
const merchantId = '3MYCJG5GVYQ8Q'
const providerOrderId = 'CAISENgvlJ6jLWAzERDzjyHVybY'
const reference = '12345678-1234-1234-1234-123456789012'
const idempotencyKey = '7f60fcdf-2649-4303-a5d4-2ead0a910d78'
const version = 1_709_032_492_337
const parentId = 'CATALOG-COFFEE'
const variationId = 'COFFEE-REGULAR'
const origin = 'https://connect.squareupsandbox.com'

const merchant = { id: merchantId, status: 'ACTIVE', currency: 'USD' }
const location = { id: locationId, merchant_id: merchantId, status: 'ACTIVE', name: 'Test Cafe', currency: 'USD' }
const providerOrder = {
  id: providerOrderId,
  location_id: locationId,
  reference_id: reference,
  state: 'OPEN',
  fulfillments: [{ type: 'PICKUP', state: 'PROPOSED' }],
}
const testOrder = {
  idempotencyKey,
  reference,
  items: [{ variationId, version, quantity: 2 }, { variationId: 'CROISSANT', version, quantity: 1 }],
}
const providerPaymentId = 'dews2DlY3p3KHG6tCv922C9KTHPZY'
const paymentKey = '24844987-7e65-42a2-94f4-d65e0257608a'
const totalMinor = 1200
const totalMoney = { amount: totalMinor, currency: 'USD' }
const payableOrder = {
  ...providerOrder,
  source: { name: 'Xprout Sandbox' },
  total_money: totalMoney,
  net_amount_due_money: totalMoney,
  fulfillments: [{
    ...providerOrder.fulfillments[0],
    uid: 'sandbox-pickup',
    pickup_details: { recipient: { display_name: 'Xprout Sandbox Pickup' } },
  }],
}
const paidOrder = {
  ...payableOrder,
  net_amount_due_money: { ...totalMoney, amount: 0 },
  tenders: [{ payment_id: providerPaymentId }],
}
const approvedPayment = {
  id: providerPaymentId,
  location_id: locationId,
  order_id: providerOrderId,
  reference_id: reference,
  amount_money: totalMoney,
  source_type: 'EXTERNAL',
  external_details: { type: 'OTHER', source: 'Xprout Sandbox', source_id: paymentKey },
  status: 'APPROVED',
}
const completedPayment = { ...approvedPayment, status: 'COMPLETED' }

function parentItem(id = parentId, objectFields = {}, itemFields = {}) {
  return { type: 'ITEM', id, ...objectFields, item_data: { name: 'Coffee', product_type: 'FOOD_AND_BEV', ...itemFields } }
}

function variation(id = variationId, objectFields = {}, variationFields = {}) {
  return {
    type: 'ITEM_VARIATION', id, version, ...objectFields,
    item_variation_data: {
      item_id: parentId,
      name: 'Regular',
      pricing_type: 'FIXED_PRICING',
      price_money: { amount: 450, currency: 'USD' },
      ...variationFields,
    },
  }
}

describe('Square Sandbox adapter', () => {
  it('checks the token merchant and exact active location against the Sandbox host', async () => {
    const fetcher = vi.fn<PosFetch>(async input => new URL(String(input)).pathname === '/v2/merchants'
      ? Response.json({ merchant: [merchant] })
      : Response.json({ location }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.verifyConnection()).resolves.toEqual({ merchantId, locationId, name: 'Test Cafe', currency: 'USD' })
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/v2/merchants', `/v2/locations/${locationId}`])
    for (const [url, init] of fetcher.mock.calls) {
      expect(new URL(String(url)).origin).toBe(origin)
      expect(init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error' })
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`)
    }
    expect(JSON.stringify(adapter)).not.toContain(token)
  })

  it.each([
    { merchant_id: 'OTHER-MERCHANT' },
    { id: 'OTHER-LOCATION' },
    { currency: 'CAD' },
    { status: 'INACTIVE' },
  ])('refuses to verify a location with %j', async locationChanges => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ merchant: [merchant] }))
      .mockResolvedValueOnce(Response.json({ location: { ...location, ...locationChanges } }))

    await expect(new SquareSandboxAdapter(token, locationId, fetcher).verifyConnection()).rejects.toBeInstanceOf(PosError)
  })

  it('blocks invalid credentials and resource IDs before network access', async () => {
    const fetcher = vi.fn<PosFetch>()
    expect(() => new SquareSandboxAdapter(`${token}\r\nInjected: header`, locationId, fetcher)).toThrow(PosError)
    expect(() => new SquareSandboxAdapter(token, '../merchants', fetcher)).toThrow(PosError)
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    await expect(adapter.getOrder('//elsewhere.invalid/path')).rejects.toBeInstanceOf(PosError)
    await expect(adapter.listCatalog('x'.repeat(2049))).rejects.toBeInstanceOf(PosError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects redirects and avoids exposing details from network and provider errors', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.redirect('https://other-host.invalid', 302))
      .mockResolvedValueOnce(Response.json({ errors: [{ detail: `The token ${token} was rejected` }] }, { status: 403 }))
      .mockRejectedValueOnce(new Error(`Failed request with ${token}`))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.listCatalog()).rejects.toMatchObject({ status: 502, code: 'square_unavailable' })
    for (const status of [422, 502]) {
      const error = await adapter.listCatalog().catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(PosError)
      expect(error).toMatchObject({ status })
      expect(String(error)).not.toContain(token)
      expect(error).not.toHaveProperty('cause')
    }
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([origin, origin, origin])
  })

  it('rejects malformed or provider-error JSON without using provider text', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(new Response(`{bad JSON ${token}`))
      .mockResolvedValueOnce(Response.json({ errors: [{ detail: token }] }))
      .mockResolvedValueOnce(Response.json({ objects: 'not an array' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([0xc3, 0x28])))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const error = await adapter.listCatalog().catch((failure: unknown) => failure)
      expect(error).toMatchObject({ status: 502, code: 'square_invalid_response' })
      expect(String(error)).not.toContain(token)
    }
  })

  it('cancels responses above the byte limit even when length is undeclared', async () => {
    const cancel = vi.fn()
    const contents = new Uint8Array(256 * 1024)
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => controller.enqueue(contents))
    const body = new ReadableStream({ pull, cancel })
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(new Response('{}', { headers: { 'content-length': '1048577' } }))
      .mockResolvedValueOnce(new Response(body))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.listCatalog()).rejects.toMatchObject({ code: 'square_invalid_response' })
    await expect(adapter.listCatalog()).rejects.toMatchObject({ code: 'square_invalid_response' })
    expect(pull.mock.calls.length).toBeLessThanOrEqual(6)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([false, true])('times out and aborts the fetch when headers have arrived: %s', async responseStarted => {
    vi.useFakeTimers()
    try {
      const cancel = vi.fn()
      const fetcher = vi.fn<PosFetch>(() => responseStarted
        ? Promise.resolve(new Response(new ReadableStream({ cancel })))
        : new Promise<Response>(() => {}))
      const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
      const result = expect(adapter.listCatalog()).rejects.toMatchObject({ status: 504, code: 'square_timeout' })

      await vi.advanceTimersByTimeAsync(10_000)
      await result
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
      if (responseStarted) expect(cancel).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('paginates variations and filters unorderable items at the active location', async () => {
    const cursor = 'next/page+=opaque'
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({
        cursor,
        objects: [
          variation(variationId, { present_at_all_locations: false, present_at_location_ids: [locationId] }),
          variation('LARGE', {}, {
            name: 'Large',
            location_overrides: [
              { location_id: 'ELSEWHERE', pricing_type: 'VARIABLE_PRICING' },
              { location_id: locationId, price_money: { amount: 600, currency: 'USD' } },
            ],
          }),
          variation('DUPLICATE', { is_deleted: true }),
          variation('UNAVAILABLE', { absent_at_location_ids: [locationId] }),
          variation('ELSEWHERE', { present_at_all_locations: false, present_at_location_ids: ['ELSEWHERE'] }),
          variation('UNSELLABLE', {}, { sellable: false }),
          variation('UNSUPPORTED-UNIT', {}, { measurement_unit_id: 'GRAM' }),
          variation('VARIABLE', {}, { pricing_type: 'VARIABLE_PRICING' }),
          variation('VARIABLE-OVERRIDE', {}, { location_overrides: [{ location_id: locationId, pricing_type: 'VARIABLE_PRICING' }] }),
          variation('BAD-CURRENCY', {}, { price_money: { amount: 950, currency: 'ZZZ' } }),
          variation('UNSAFE-PRICE', {}, { price_money: { amount: Number.MAX_SAFE_INTEGER + 1, currency: 'USD' } }),
          variation('FRACTIONAL-PRICE', {}, { price_money: { amount: 10.5, currency: 'USD' } }),
          variation('UNSAFE-VERSION', { version: Number.MAX_SAFE_INTEGER + 1 }),
          variation('ARCHIVED-ITEM', {}, { item_id: 'ARCHIVED' }),
          variation('UNAVAILABLE-PARENT', {}, { item_id: 'ABSENT' }),
          variation('ORPHANED', {}, { item_id: 'MISSING' }),
          variation('GIFT-CARD', {}, { item_id: 'GIFT' }),
          variation('MODIFIERS-REQUIRED', {}, { item_id: 'MODIFIED' }),
        ],
        related_objects: [
          parentItem(),
          parentItem('ARCHIVED', {}, { is_archived: true }),
          parentItem('ABSENT', { present_at_all_locations: false, present_at_location_ids: ['ELSEWHERE'] }),
          parentItem('GIFT', {}, { product_type: 'GIFT_CARD' }),
          parentItem('MODIFIED', {}, { modifier_list_info: [{ min_selected_modifiers: 1 }] }),
        ],
      }))
      .mockResolvedValueOnce(Response.json({}))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.listCatalog()).resolves.toEqual({
      cursor,
      items: [
        { id: variationId, name: 'Coffee', priceMinor: 450, currency: 'USD', version },
        { id: 'LARGE', name: 'Coffee · Large', priceMinor: 600, currency: 'USD', version },
      ],
    })
    await expect(adapter.listCatalog(cursor)).resolves.toEqual({ cursor: null, items: [] })
    const [url, init] = fetcher.mock.calls[1]
    expect(String(url)).toBe(`${origin}/v2/catalog/search`)
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toMatchObject({ cursor, object_types: ['ITEM_VARIATION'], include_related_objects: true, limit: 20 })
  })

  it('fails closed when Square sends an oversized page or a repeating cursor', async () => {
    const cursor = 'repeated-cursor'
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ objects: Array.from({ length: 1000 }, () => variation()) }))
      .mockResolvedValueOnce(Response.json({ cursor }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    await expect(adapter.listCatalog()).rejects.toMatchObject({ code: 'square_invalid_response' })
    await expect(adapter.listCatalog(cursor)).rejects.toMatchObject({ code: 'square_invalid_response' })
  })

  it('submits a stable unpaid pickup order with catalog references and synthetic pickup details', async () => {
    const fetcher = vi.fn<PosFetch>(async () => Response.json({ order: providerOrder }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.createOrder(testOrder)).resolves.toEqual({ externalId: providerOrderId, state: 'OPEN', fulfillmentState: 'PROPOSED' })
    await expect(adapter.createOrder(testOrder)).resolves.toMatchObject({ externalId: providerOrderId })
    const [url, init] = fetcher.mock.calls[0]
    expect(String(url)).toBe(`${origin}/v2/orders`)
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(fetcher.mock.calls[1][1]?.body)
    const payload = JSON.parse(String(init?.body))
    expect(payload.idempotency_key).toBe(idempotencyKey)
    expect(payload.order).toMatchObject({ location_id: locationId, reference_id: reference, source: { name: 'Xprout Sandbox' }, state: 'OPEN' })
    expect(payload.order.line_items).toEqual([
      { uid: expect.any(String), quantity: '2', catalog_object_id: variationId, catalog_version: version },
      { uid: expect.any(String), quantity: '1', catalog_object_id: 'CROISSANT', catalog_version: version },
    ])
    expect(new Set(payload.order.line_items.map((line: { uid: string }) => line.uid)).size).toBe(2)
    expect(payload.order.fulfillments).toMatchObject([{
      type: 'PICKUP', state: 'PROPOSED',
      pickup_details: { recipient: { display_name: 'Xprout Sandbox Pickup' }, schedule_type: 'ASAP', prep_time_duration: expect.any(String) },
    }])
    expect(payload.order.fulfillments[0].pickup_details.recipient).toEqual({ display_name: 'Xprout Sandbox Pickup' })
    expect(payload.order).not.toHaveProperty('customer_id')
    expect(payload.order).not.toHaveProperty('tenders')
  })

  it('rejects invalid arrays, references and numbers before creating an order', async () => {
    const fetcher = vi.fn<PosFetch>()
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    for (const input of [
      { ...testOrder, reference: 'a'.repeat(41) },
      { ...testOrder, idempotencyKey: '' },
      { ...testOrder, items: [] },
      { ...testOrder, items: Array.from({ length: 21 }, () => testOrder.items[0]) },
      { ...testOrder, items: [{ variationId, version, quantity: 1.5 }] },
      { ...testOrder, items: [{ variationId, version, quantity: 100 }] },
      { ...testOrder, items: [{ variationId, version: Number.MAX_SAFE_INTEGER + 1, quantity: 1 }] },
    ]) {
      await expect(adapter.createOrder(input)).rejects.toMatchObject({ status: 400 })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('confirms the pickup on polling and rejects orders with a mismatched ID, location or reference', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: { ...providerOrder, reference_id: 'other-reference' } }))
      .mockResolvedValueOnce(Response.json({ order: { ...providerOrder, location_id: 'other-location' } }))
      .mockResolvedValueOnce(Response.json({ order: { ...providerOrder, id: 'other-id' } }))
      .mockResolvedValueOnce(Response.json({ order: { ...providerOrder, reference_id: 'other-reference' } }))
      .mockResolvedValueOnce(Response.json({ order: { ...providerOrder, fulfillments: [{ type: 'PICKUP', state: 'PREPARED' }] } }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.createOrder(testOrder)).rejects.toMatchObject({ code: 'square_invalid_response' })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(adapter.getOrder(providerOrderId, reference)).rejects.toMatchObject({ code: 'square_invalid_response' })
    }
    await expect(adapter.getOrder(providerOrderId, reference)).resolves.toEqual({ externalId: providerOrderId, state: 'OPEN', fulfillmentState: 'PREPARED' })
    const [url, init] = fetcher.mock.calls[4]
    expect(String(url)).toBe(`${origin}/v2/orders/${providerOrderId}`)
    expect(init?.method).toBe('GET')
  })

  it('records a synthetic external payment, settles it through PayOrder and confirms payment completion', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockResolvedValueOnce(Response.json({ order: paidOrder }))
      .mockResolvedValueOnce(Response.json({ payment: completedPayment }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')).resolves.toEqual({
      externalId: providerPaymentId, state: 'COMPLETED',
    })
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${origin}/v2/orders/${providerOrderId}`, 'GET'],
      [`${origin}/v2/payments`, 'POST'],
      [`${origin}/v2/orders/${providerOrderId}/pay`, 'POST'],
      [`${origin}/v2/payments/${providerPaymentId}`, 'GET'],
    ])
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
      source_id: 'EXTERNAL',
      autocomplete: false,
      idempotency_key: paymentKey,
      reference_id: reference,
      order_id: providerOrderId,
      location_id: locationId,
      amount_money: totalMoney,
      external_details: { type: 'OTHER', source: 'Xprout Sandbox', source_id: paymentKey },
    })
    const settlement = JSON.parse(String(fetcher.mock.calls[2][1]?.body))
    expect(settlement.payment_ids).toEqual([providerPaymentId])
    expect(settlement.idempotency_key).toBeTruthy()
    expect(settlement.idempotency_key).not.toBe(paymentKey)
  })

  it('waits for a delayed payment readback without creating another tender or settlement', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockResolvedValueOnce(Response.json({ order: paidOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockResolvedValueOnce(Response.json({ payment: completedPayment }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    await expect(adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')).resolves.toMatchObject({ state: 'COMPLETED' })
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2)
    expect(fetcher.mock.calls.slice(-2).every(([url, init]) => String(url) === `${origin}/v2/payments/${providerPaymentId}` && init?.method === 'GET')).toBe(true)
  })

  it.each([
    { total_money: { amount: totalMinor + 1, currency: 'USD' } },
    { total_money: { amount: totalMinor, currency: 'CAD' } },
    { total_money: undefined },
    { location_id: 'OTHER-LOCATION' },
    { reference_id: 'other-reference' },
    { source: undefined },
    { fulfillments: providerOrder.fulfillments },
    { net_amount_due_money: { ...totalMoney, amount: 0 } },
    { tenders: [{}] },
    { state: 'CANCELED' },
  ])('blocks payment when the retrieved order has %j', async orderChanges => {
    const fetcher = vi.fn<PosFetch>().mockResolvedValueOnce(Response.json({ order: { ...payableOrder, ...orderChanges } }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')).rejects.toBeInstanceOf(PosError)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][1]?.method).toBe('GET')
  })

  it('rejects invalid or unsafe payment input before sending a request', async () => {
    const fetcher = vi.fn<PosFetch>()
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    for (const [key, amount, currency] of [
      ['a'.repeat(46), totalMinor, 'USD'],
      [paymentKey, 0, 'USD'],
      [paymentKey, 2.5, 'USD'],
      [paymentKey, Number.MAX_SAFE_INTEGER + 1, 'USD'],
      [paymentKey, totalMinor, 'ZZZ'],
    ] as const) {
      await expect(adapter.recordSandboxPayment(providerOrderId, reference, key, amount, currency)).rejects.toMatchObject({ status: 400 })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    { order_id: 'OTHER-ORDER' },
    { location_id: 'OTHER-LOCATION' },
    { reference_id: 'other-reference' },
    { amount_money: { ...totalMoney, amount: totalMinor - 5 } },
    { source_type: 'CARD' },
    { external_details: { ...approvedPayment.external_details, source_id: 'unrelated-transaction' } },
  ])('refuses to settle a payment whose response has %j', async paymentChanges => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: { ...approvedPayment, ...paymentChanges } }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')).rejects.toMatchObject({ code: 'square_invalid_response' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('uses stable payment and settlement requests across ambiguous failures and recovers the existing tender', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockRejectedValueOnce(new Error('connection lost after CreatePayment'))
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockRejectedValueOnce(new Error('connection lost after PayOrder'))
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockResolvedValueOnce(Response.json({ order: paidOrder }))
      .mockResolvedValueOnce(Response.json({ payment: completedPayment }))
      .mockResolvedValueOnce(Response.json({ order: { ...paidOrder, state: 'COMPLETED', source: { name: 'REGISTER' }, creation_source: paidOrder.source } }))
      .mockResolvedValueOnce(Response.json({ payment: completedPayment }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    const record = () => adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')

    await expect(record()).rejects.toMatchObject({ status: 502 })
    await expect(record()).rejects.toMatchObject({ status: 502 })
    await expect(record()).resolves.toMatchObject({ externalId: providerPaymentId, state: 'COMPLETED' })
    await expect(record()).resolves.toMatchObject({ externalId: providerPaymentId, state: 'COMPLETED' })
    const paymentRequests = fetcher.mock.calls.filter(([url]) => String(url) === `${origin}/v2/payments`)
    const settlements = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/pay'))
    expect(paymentRequests).toHaveLength(3)
    expect(settlements).toHaveLength(2)
    expect(new Set(paymentRequests.map(([, init]) => init?.body)).size).toBe(1)
    expect(new Set(settlements.map(([, init]) => init?.body)).size).toBe(1)
    expect(fetcher.mock.calls.slice(-2).map(([, init]) => init?.method)).toEqual(['GET', 'GET'])
  })

  it('rejects an unrelated existing tender without creating or settling a payment', async () => {
    const otherPayment = { ...completedPayment, external_details: { ...completedPayment.external_details, source_id: 'different-payment' } }
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: paidOrder }))
      .mockResolvedValueOnce(Response.json({ payment: otherPayment }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)

    await expect(adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')).rejects.toMatchObject({ code: 'square_invalid_response' })
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET'])
  })

  it('returns verified total and currency when reading an order back', async () => {
    const fetcher = vi.fn<PosFetch>().mockResolvedValueOnce(Response.json({ order: paidOrder }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    await expect(adapter.getOrder(providerOrderId, reference)).resolves.toMatchObject({ totalMinor, currency: 'USD' })
  })

  it('does not treat an unconfirmed or cross-location settlement as a completed payment', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockResolvedValueOnce(Response.json({ order: { ...paidOrder, location_id: 'OTHER-LOCATION' } }))
      .mockResolvedValueOnce(Response.json({ order: payableOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockResolvedValueOnce(Response.json({ order: paidOrder }))
      .mockResolvedValueOnce(Response.json({ payment: approvedPayment }))
      .mockImplementation(async () => Response.json({ payment: approvedPayment }))
    const adapter = new SquareSandboxAdapter(token, locationId, fetcher)
    const record = () => adapter.recordSandboxPayment(providerOrderId, reference, paymentKey, totalMinor, 'USD')

    await expect(record()).rejects.toMatchObject({ code: 'square_invalid_response' })
    await expect(record()).rejects.toMatchObject({ code: 'square_payment_incomplete' })
  })
})
