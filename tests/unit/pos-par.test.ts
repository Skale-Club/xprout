import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ParSandboxAdapter } from '@/lib/pos/par'
import type { PosFetch, SandboxOrderInput } from '@/lib/pos/types'

const origin = 'https://apiint.api.parpos.com'
const locationToken = 'issued-test-location-token'
const accessToken = 'issued-test-access-token'
const locationId = createHash('sha256').update(locationToken, 'utf8').digest('hex')
const locationName = 'Provisioned Test Location'
const menuId = 7
const destinationId = 8
const menuItemId = 12
const itemId = 13
const reference = '1a636df4-9314-41ff-8c9e-4d1a53a853f1'
const externalId = '43343233234'
const createId = 'db0d4ad3-6fa1-4c99-bea1-d3480c7e72a6'
const grant = { accessToken, locationToken, menuId, destinationId }
const orderName = `Xprout ${reference}`
const createPath = '/order/v1/orders'
const quotePath = '/order/v1/orders/calculate'
const readPath = `${createPath}/${externalId}`

// Official APIINT examples use PascalCase envelopes/fields, except the type
// discriminator. The OpenAPI properties use camelCase.
// developers.partech.com/docs/parpos-cloud-apis/rest/orderservice/openapi.json
const menuEntry = {
  Id: menuItemId, ItemId: itemId, Name: 'Coffee', Price: 4.25, PriceMethod: 0, ModifierMethod: 0,
  ItemOptions: [], ModifierGroups: [],
}
const item = {
  Id: itemId, Name: 'Coffee', Price: 8.50, Type: 0, IsActive: true,
  NonRevenueItem: false, AskName: false, AskPrice: false,
}
const lines = [
  { type: 'OrderItem', Id: 1, ItemId: itemId, DestinationId: destinationId, Price: '4.2500', Denominator: 0 },
  { type: 'OrderItem', Id: 2, ItemId: itemId, DestinationId: destinationId, Price: 4.25, Denominator: 1 },
]
const quote = {
  Id: 0, Name: orderName, DestinationId: destinationId, IsClosed: false, IsSent: false, IsTaxExempt: false,
  Balance: '8.500', Subtotal: 8.50, Tax: 0, Total: 8.50, Rounding: 0, Entries: lines,
  Discounts: [], Surcharges: [], Taxes: [], Payments: [], Promotions: [],
}
const order = { ...quote, Id: Number(externalId) }

type Settings = {
  location?: unknown
  destinations?: unknown
  menuOptions?: unknown
  menu?: unknown
  inventory?: unknown
  unavailable?: unknown
  quote?: unknown
  created?: unknown
  readback?: unknown
  createResponse?: () => Response
  camelCase?: boolean
}

function camelCase(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelCase)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [
    key.slice(0, 1).toLowerCase() + key.slice(1), camelCase(field),
  ]))
}

function fixture(options: Settings = {}) {
  const settings = { ...options }
  const envelope = (data: unknown, status = 200) => {
    const body = { Data: data }
    return Response.json(settings.camelCase ? camelCase(body) : body, { status })
  }
  const fetcher = vi.fn<PosFetch>(async (resource, init) => {
    const url = new URL(String(resource))
    expect(url.origin).toBe(origin)
    expect(init?.redirect).toBe('error')
    const headers = new Headers(init?.headers)
    expect(headers.get('parpos-access-token')).toBe(accessToken)
    expect(headers.get('parpos-location-token')).toBe(locationToken)
    expect(headers.get('authorization')).toBeNull()
    switch (url.pathname) {
      case '/settings/v1/options': return envelope(settings.location ?? { Location: { Name: locationName, Country: 'USA' } })
      case '/settings/v1/destinations': return envelope(settings.destinations ?? [{ Id: destinationId, IsActive: true, IsDelivery: false }])
      case '/settings/v1/online-ordering-menu-options': return envelope(settings.menuOptions ?? { OnlineOrderingMenuId: menuId, AlternateMenus: [] })
      case `/settings/v1/menus/${menuId}`: return envelope(settings.menu ?? { Id: menuId, Categories: [{ Items: [menuEntry] }] })
      case '/settings/v1/items': {
        const ids = new Set(url.searchParams.getAll('itemIds').map(Number))
        expect(ids.size).toBeGreaterThan(0)
        expect(ids.size).toBeLessThanOrEqual(100)
        return envelope(settings.inventory ?? [item])
      }
      case '/order/v1/items-unavailability': {
        expect(url.searchParams.get('destinationId')).toBe(String(destinationId))
        return envelope(settings.unavailable ?? [])
      }
      case quotePath: return envelope(settings.quote ?? quote)
      case createPath: return settings.createResponse?.() ?? envelope(settings.created ?? { Id: createId, LegacyId: externalId }, 201)
      case readPath: return envelope(settings.readback ?? order)
      default: throw new Error('Unexpected request')
    }
  })
  const adapter = new ParSandboxAdapter(JSON.stringify(grant), locationId, fetcher)
  const requests = () => fetcher.mock.calls.map(([resource, init]) => ({
    path: new URL(String(resource)).pathname, method: init?.method, body: init?.body,
  }))
  const writes = () => requests().filter(r => r.path === createPath && r.method === 'POST')
  return { adapter, fetcher, settings, requests, writes }
}

async function frozen(adapter: ParSandboxAdapter): Promise<SandboxOrderInput> {
  const [selected] = (await adapter.listCatalog()).items
  return {
    idempotencyKey: 'native-attempt', reference, currency: selected.currency, totalMinor: selected.priceMinor * 2,
    items: [{ variationId: selected.id, version: selected.version, quantity: 2 }],
  }
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('PAR_SANDBOX_CONFIRMED', 'true')
  vi.stubEnv('PAR_SANDBOX_LOCATION_NAME', locationName)
  vi.stubEnv('PAR_SANDBOX_LOCATION_TOKEN_SHA256', locationId)
  vi.stubEnv('PAR_SANDBOX_CURRENCY', 'USD')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('PAR Cloud REST APIINT', () => {
  it.each([false, true])('reads provisioned location, menu and destination with schema aliases (%s)', async useCamelCase => {
    const { adapter } = fixture({ camelCase: useCamelCase })
    await expect(adapter.verifyConnection()).resolves.toEqual({ merchantId: locationId, locationId, name: locationName, currency: 'USD' })
    await expect(adapter.listCatalog()).resolves.toEqual({
      items: [{ id: '12:13', name: 'Coffee', priceMinor: 425, currency: 'USD', version: expect.any(Number) }],
      cursor: null,
    })
  })

  it('uses the separately provisioned currency, even when the response has no currency field', async () => {
    vi.stubEnv('PAR_SANDBOX_CURRENCY', 'CAD')
    const { adapter } = fixture({ location: { Location: { Name: locationName } } })
    await expect(adapter.verifyConnection()).resolves.toMatchObject({ currency: 'CAD' })
    await expect(adapter.listCatalog()).resolves.toMatchObject({ items: [{ currency: 'CAD' }] })
  })

  it.each([
    [{ location: { Location: { Name: 'Foreign test store' } } }, 'location_mismatch'],
    [{ menu: { Id: 9, Categories: [] } }, 'menu_mismatch'],
    [{ menuOptions: { OnlineOrderingMenuId: 9 } }, 'menu_mismatch'],
    [{ destinations: [{ Id: destinationId, IsActive: true, IsDelivery: true }] }, 'pickup_unavailable'],
    [{ location: { Location: { Name: locationName, name: locationName } } }, 'invalid_response'],
  ] as const)('rejects invalid remote settings and ambiguous casing', async (options, code) => {
    await expect(fixture(options).adapter.verifyConnection()).rejects.toMatchObject({ code: `par_${code}` })
  })

  it('uses the underlying item price only when the menu pricing method says so', async () => {
    const { adapter } = fixture({ menu: { Id: menuId, Categories: [{ Items: [{ ...menuEntry, PriceMethod: 1 }] }] } })
    await expect(adapter.listCatalog()).resolves.toMatchObject({ items: [{ priceMinor: 850 }] })
  })

  it.each([
    { inventory: [{ ...item, IsActive: false }] },
    { inventory: [{ ...item, AskPrice: true }] },
    { inventory: [{ ...item, TareId: 1 }] },
    { inventory: [{ ...item, NonRevenueItem: true }] },
    { unavailable: [itemId] },
    { menu: { Id: menuId, Categories: [{ Items: [{ ...menuEntry, ModifierGroups: [{ Id: 1 }] }] }] } },
  ])('excludes inventory outside the supported simple pickup catalog', async settings => {
    await expect(fixture(settings).adapter.listCatalog()).resolves.toEqual({ items: [], cursor: null })
  })

  it('maps the frozen catalog content and rejects an outdated mapping without a provider write', async () => {
    const { adapter, settings, requests } = fixture()
    const input = await frozen(adapter)
    settings.menu = { Id: menuId, Categories: [{ Items: [{ ...menuEntry, Price: 4.50 }] }] }
    await expect(adapter.createOrder(input)).rejects.toMatchObject({ code: 'par_catalog_changed' })
    expect(requests().some(r => r.method !== 'GET')).toBe(false)
  })

  it.each([false, true])('quotes and creates once, then reads back by legacy ID using exact line identities (%s)', async useCamelCase => {
    const { adapter, requests, writes } = fixture({ camelCase: useCamelCase })
    await expect(adapter.createOrder(await frozen(adapter))).resolves.toEqual({
      externalId, state: 'OPEN', fulfillmentState: 'NOT_VERIFIED', totalMinor: 850, currency: 'USD',
    })
    expect(requests().filter(r => r.method === 'POST').map(r => r.path)).toEqual([quotePath, createPath])
    expect(writes()).toHaveLength(1)
    const expected = {
      Options: { CalculateItemPrice: true },
      Order: {
        DestinationId: destinationId, IsTaxExempt: false, Name: orderName,
        Items: [1, 2].map(Id => ({ Id, ItemId: itemId, MenuItemId: menuItemId, DestinationId: destinationId, Quantity: 1 })),
      },
    }
    expect(JSON.parse(String(requests().find(r => r.path === quotePath)?.body))).toEqual(expected)
    expect(JSON.parse(String(writes()[0].body))).toEqual({ ...expected, SuppressConfirmationEmail: true })
    expect(requests().at(-1)).toMatchObject({ path: readPath, method: 'GET' })
  })

  it.each([
    { ...quote, Name: 'Foreign reference' },
    { ...quote, DestinationId: 99 },
    { ...quote, Entries: [{ ...lines[0], Id: 1, Price: 8.50 }] },
    { ...quote, Entries: [{ ...lines[0], Id: 2 }, lines[1]] },
    { ...quote, Entries: [lines[0], { ...lines[1], ItemId: 99 }] },
    { ...quote, Entries: [lines[0], { ...lines[1], Price: '4.251' }] },
    { ...quote, Tax: 1 },
    { ...quote, Taxes: [{ Amount: 1 }] },
    { ...quote, Subtotal: 9, Total: 9, Balance: 9 },
    { ...quote, IsSent: true },
    { ...quote, Id: Number(externalId) },
    { ...quote, Payments: [{ Amount: 0 }] },
  ])('rejects unsafe quote evidence before sending a create request', async alteredQuote => {
    const { adapter, writes } = fixture({ quote: alteredQuote })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({
      code: expect.stringMatching(/^par_(order_mismatch|invalid_response)$/),
    })
    expect(writes()).toHaveLength(0)
  })

  it('does not repeat create on an ambiguous failure and hides provider error strings', async () => {
    const { adapter, writes } = fixture({ createResponse: () => {
      throw new Error(`Disconnected after write with ${accessToken}`)
    } })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({
      code: 'par_unavailable', message: 'PAR Sandbox is unavailable.',
    })
    expect(writes()).toHaveLength(1)
  })

  it('rejects an unsafe int64 in the creation response before attempting readback', async () => {
    const { adapter, writes, requests } = fixture({ created: { Id: createId, LegacyId: '9007199254740993' } })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({ code: 'par_invalid_response' })
    expect(writes()).toHaveLength(1)
    expect(requests().some(r => r.path.startsWith(`${createPath}/900`))).toBe(false)
  })

  it('reconciles with GET only and reports the documented send-to-kitchen flag', async () => {
    const { adapter, fetcher, requests } = fixture({ readback: { ...order, IsSent: true } })
    const input = await frozen(adapter)
    fetcher.mockClear()
    await expect(adapter.reconcileOrder(externalId, input)).resolves.toMatchObject({
      externalId, state: 'OPEN', fulfillmentState: 'SENT_TO_KITCHEN', totalMinor: 850,
    })
    expect(requests().map(r => [r.method, r.path])).toEqual([['GET', '/settings/v1/options'], ['GET', readPath]])
  })

  it.each([
    { ...order, Id: Number(externalId) + 1 },
    { ...order, Name: orderName.slice(0, 20) },
    { ...order, DestinationId: 99 },
    { ...order, Entries: [{ ...lines[0], Price: 8.50 }] },
    { ...order, Total: 10 },
    { ...order, IsClosed: true },
  ])('rejects a foreign, closed or changed check during reconciliation', async readback => {
    const { adapter, requests } = fixture({ readback })
    await expect(adapter.reconcileOrder(externalId, await frozen(adapter))).rejects.toMatchObject({
      code: expect.stringMatching(/^par_(order_mismatch|invalid_response)$/),
    })
    expect(requests().every(r => r.method === 'GET')).toBe(true)
  })

  it('blocks invalid external IDs and currency before reading a remote order', async () => {
    const { adapter, fetcher } = fixture()
    const input = await frozen(adapter)
    fetcher.mockClear()
    await expect(adapter.reconcileOrder(externalId, { ...input, currency: 'CAD' })).rejects.toMatchObject({ code: 'par_order_mismatch' })
    await expect(adapter.getOrder(createId, reference)).rejects.toMatchObject({ code: 'par_invalid_order' })
    await expect(adapter.getOrder('9007199254740993', reference)).rejects.toMatchObject({ code: 'par_invalid_order' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('requires an exact stored location-token fingerprint and rejects arbitrary origins or header injection', () => {
    const fetcher = vi.fn<PosFetch>()
    for (const invalid of [
      { ...grant, origin: 'https://evil.example' },
      { ...grant, accessToken: `${accessToken}\r\nX-Injected: value` },
      { ...grant, locationToken: 'another-issued-location-token' },
    ]) expect(() => new ParSandboxAdapter(JSON.stringify(invalid), locationId, fetcher)).toThrow()
    expect(() => new ParSandboxAdapter(JSON.stringify(grant), 'foreign', fetcher)).toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('fails closed on production, missing attestation or a changed pin', async () => {
    const { adapter, fetcher } = fixture()
    vi.stubEnv('NODE_ENV', 'production')
    await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'par_sandbox_disabled' })
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('PAR_SANDBOX_CONFIRMED', 'false')
    expect(() => new ParSandboxAdapter(JSON.stringify(grant), locationId, fetcher)).toThrow()
    vi.stubEnv('PAR_SANDBOX_CONFIRMED', 'true')
    vi.stubEnv('PAR_SANDBOX_LOCATION_TOKEN_SHA256', 'f'.repeat(64))
    await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'par_configuration_changed' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects redirects, casing collisions and oversized streamed responses', async () => {
    const redirect = Object.defineProperty(Response.json({}), 'redirected', { value: true })
    const oversized = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); controller.close() },
    }), { headers: { 'content-type': 'application/json' } })
    const collision = Response.json({ Data: {}, data: {} })
    for (const response of [redirect, oversized, collision]) {
      const fetcher = vi.fn<PosFetch>().mockResolvedValue(response)
      const adapter = new ParSandboxAdapter(JSON.stringify(grant), locationId, fetcher)
      await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'par_invalid_response' })
    }
  })

  it('bounds a stalled transport and aborts it', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<PosFetch>().mockImplementation(() => new Promise(() => {}))
    const adapter = new ParSandboxAdapter(JSON.stringify(grant), locationId, fetcher)
    const pending = expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'par_timeout' })
    await vi.advanceTimersByTimeAsync(12_000)
    await pending
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })
})
