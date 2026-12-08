import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimphonySandboxAdapter } from '@/lib/pos/simphony'
import type { PosFetch, SandboxOrderInput } from '@/lib/pos/types'

const origin = 'https://stsgen2-lab.example.oraclecloud.com'
const context = { orgShortName: 'xproutlab', locRef: 'store66', rvcRef: 2 }
const locationId = 'store66:2'
const menuId = 'pickup-lab'
const checkRef = 'check-28548'
const reference = '1a636df4-9314-41ff-8c9e-4d1a53a853f1'
const idempotencyId = reference.replaceAll('-', '')
const token = 'issued-fixture-id-token'
const checkEmployeeRef = 61
const orderTypeRef = 8
const credential = {
  idToken: token, ...context, menuId, checkEmployeeRef, takeoutOrderTypeRef: orderTypeRef,
  pickupConfigurationVerified: true,
}
const storePath = '/api/v1/organizations/xproutlab/locations/store66'
const venue = { orgShortName: context.orgShortName, locRef: context.locRef, name: 'Test property', currency: 'USD' }
const center = { ...context, name: 'Main kitchen', orderTypes: [{ orderTypeRef, name: { 'en-US': 'Takeout' }, serviceLevelTime: 5 }] }

// Oracle's v2 menu example uses base definition/price sequences of zero.
// docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v2-menus-menuid-get.html
function menuItem(id: number, name = 'Coffee', amount = 4.50) {
  return {
    menuItemId: id, name: { 'en-US': name }, familyGroupRef: 2,
    definitions: [{ definitionSequence: 0, name: { 'en-US': name }, prices: [{ priceSequence: 0, price: amount, level: 0 }] }],
  }
}
const menu = { ...context, menuId, name: 'Pickup menu', menuItems: [menuItem(32)], comboMealsV2: [] }
const availability = { ...context, items: [] }

// Oracle Checks documents totals in decimal currency units, with totalDue as
// remaining balance and paymentTotal separately. The idempotency ID is 32 hex.
// docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-checks-checkref-get.html
const itemLine = { menuItemId: 32, definitionSequence: 0, priceSequence: 0, quantity: 2, unitPrice: 4.50, total: 9, condiments: [], itemDiscounts: [] }
const checkHeader = {
  ...context, checkName: `Xprout ${reference}`, idempotencyId, checkEmployeeRef, orderTypeRef, isTrainingCheck: true,
}
const totals = {
  subtotal: 9, subtotalDiscountTotal: 0, taxTotal: 0, totalDue: 9, paymentTotal: 0,
  autoServiceChargeTotal: 0, serviceChargeTotal: 0,
}
const calculated = {
  header: { ...checkHeader, status: 'open' }, totals, menuItems: [itemLine],
  tenders: [], discounts: [], serviceCharges: [], taxes: [],
}
const written = { ...calculated, header: { ...checkHeader, checkRef, status: 'open' } }

type Options = {
  store?: unknown
  rvc?: unknown
  menu?: unknown
  availability?: unknown
  quote?: unknown
  created?: unknown
  readback?: unknown
  createError?: () => Response
}

function fixture(options: Options = {}) {
  const settings = { ...options }
  const fetcher = vi.fn<PosFetch>(async (resource, init) => {
    const url = new URL(String(resource))
    expect(url.origin).toBe(origin)
    expect(init?.redirect).toBe('error')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${token}`)
    if (init?.method === 'GET' && (url.pathname.includes('/menus/') || url.pathname === `/api/v1/checks/${checkRef}`)) {
      expect(headers.get('simphony-orgshortname')).toBe(context.orgShortName)
      expect(headers.get('simphony-locref')).toBe(context.locRef)
      expect(headers.get('simphony-rvcref')).toBe(String(context.rvcRef))
    }
    switch (url.pathname) {
      case storePath: return Response.json(settings.store ?? venue)
      case `${storePath}/revenueCenters/${context.rvcRef}`: return Response.json(settings.rvc ?? center)
      case `/api/v2/menus/${menuId}`: return Response.json(settings.menu ?? menu)
      case '/api/v1/menus/items/unavailable': return Response.json(settings.availability ?? availability)
      case '/api/v1/checks/calculator': return Response.json(settings.quote ?? calculated)
      case '/api/v1/checks': return settings.createError?.() ?? Response.json(settings.created ?? written, { status: 201 })
      case `/api/v1/checks/${checkRef}`: return Response.json(settings.readback ?? written)
      default: throw new Error('Unexpected request')
    }
  })
  const adapter = new SimphonySandboxAdapter(JSON.stringify(credential), locationId, fetcher)
  const requests = () => fetcher.mock.calls.map(([resource, init]) => ({
    path: new URL(String(resource)).pathname, method: init?.method, headers: new Headers(init?.headers), body: init?.body,
  }))
  const createCalls = () => requests().filter(r => r.path === '/api/v1/checks' && r.method === 'POST')
  return { adapter, fetcher, settings, requests, createCalls }
}

async function frozen(adapter: SimphonySandboxAdapter): Promise<SandboxOrderInput> {
  const [item] = (await adapter.listCatalog()).items
  return {
    reference, idempotencyKey: 'native-delivery-key', totalMinor: item.priceMinor * 2, currency: item.currency,
    items: [{ variationId: item.id, quantity: 2, version: item.version }],
  }
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('SIMPHONY_SANDBOX_ORIGIN', origin)
  vi.stubEnv('SIMPHONY_SANDBOX_CONFIRMED', 'true')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Simphony STS Gen2 Sandbox', () => {
  it.each(['USD', 'CAD'])('verifies store and revenue-center identities with remote %s currency', async currency => {
    const { adapter } = fixture({ store: { ...venue, currency } })
    await expect(adapter.verifyConnection()).resolves.toEqual({
      merchantId: context.orgShortName, locationId, name: 'Test property / Main kitchen', currency,
    })
  })

  it.each([
    [{ store: { ...venue, orgShortName: 'other-org' } }, 'location_mismatch'],
    [{ store: { ...venue, currency: 'EUR' } }, 'invalid_response'],
    [{ rvc: { ...center, rvcRef: 3 } }, 'location_mismatch'],
    [{ rvc: { ...center, orderTypes: [{ orderTypeRef: 9 }] } }, 'pickup_unavailable'],
  ] as const)('rejects foreign connection data or an unavailable pickup type', async (options, code) => {
    await expect(fixture(options).adapter.verifyConnection()).rejects.toMatchObject({ code: `simphony_${code}` })
  })

  it('rejects a foreign menu and a foreign availability feed', async () => {
    await expect(fixture({ menu: { ...menu, menuId: 'foreign' } }).adapter.listCatalog())
      .rejects.toMatchObject({ code: 'simphony_menu_mismatch' })
    await expect(fixture({ availability: { ...availability, locRef: 'foreign' } }).adapter.listCatalog())
      .rejects.toMatchObject({ code: 'simphony_location_mismatch' })
  })

  it('lists only simple available fixed-price menu items with zero base sequences', async () => {
    const normal = menuItem(33)
    const base = normal.definitions[0]
    const menuItems = [
      menuItem(32),
      { ...normal, definitions: [{ ...base, defaultCondiments: [{ condimentRef: 10 }] }] },
      { ...menuItem(34), definitions: [{ ...base, condimentGroupRules: [{ condimentGroupRef: 20 }] }] },
      { ...menuItem(35), definitions: [{ ...base, options: ['containsAlcohol'] }] },
      { ...menuItem(36), definitions: [{ ...base, prices: [...base.prices, { priceSequence: 1, price: 6, level: 1 }] }] },
      menuItem(37), menuItem(38),
    ]
    const { adapter } = fixture({
      menu: { ...menu, menuItems, comboMealsV2: [{ comboMealId: 50, name: { 'en-US': 'Combo' }, mealGroups: [], menuItemRef: 37 }] },
      availability: { ...availability, items: [{ menuItemId: 38, definitions: [{ definitionSequence: 0 }] }] },
    })
    await expect(adapter.listCatalog()).resolves.toEqual({
      items: [{ id: '32:0:0', name: 'Coffee', priceMinor: 450, currency: 'USD', version: expect.any(Number) }], cursor: null,
    })
  })

  it('paginates one content version and invalidates its cursor after a menu change', async () => {
    const menuItems = Array.from({ length: 51 }, (_, index) => menuItem(index + 1))
    const { adapter, settings } = fixture({ menu: { ...menu, menuItems } })
    const first = await adapter.listCatalog()
    expect(first.items).toHaveLength(50)
    expect(first.cursor).toEqual(expect.any(String))
    const last = await adapter.listCatalog(first.cursor ?? undefined)
    expect(last).toMatchObject({ items: [{ id: '51:0:0', version: first.items[0].version }], cursor: null })
    settings.menu = { ...menu, menuItems: [menuItem(1, 'Espresso'), ...menuItems.slice(1)] }
    await expect(adapter.listCatalog(first.cursor ?? undefined)).rejects.toMatchObject({ code: 'simphony_catalog_changed' })
  })

  it('quotes the exact frozen cart, creates at most once and verifies scoped readback', async () => {
    const { adapter, requests, createCalls } = fixture()
    await expect(adapter.createOrder(await frozen(adapter))).resolves.toEqual({
      externalId: checkRef, state: 'OPEN', fulfillmentState: 'NOT_VERIFIED', totalMinor: 900, currency: 'USD',
    })
    expect(requests().filter(r => r.method === 'POST').map(r => r.path))
      .toEqual(['/api/v1/checks/calculator', '/api/v1/checks'])
    expect(requests().find(r => r.path === '/api/v1/checks/calculator')?.headers.get('simphony-features')).toBeNull()
    expect(createCalls()).toHaveLength(1)
    expect(createCalls()[0].headers.get('simphony-features')).toBe('detect-duplicate-request')
    const expected = {
      header: checkHeader,
      menuItems: [{ menuItemId: 32, definitionSequence: 0, priceSequence: 0, quantity: 2 }],
    }
    for (const request of requests().filter(r => r.method === 'POST')) expect(JSON.parse(String(request.body))).toEqual(expected)
    expect(requests().at(-1)).toMatchObject({ path: `/api/v1/checks/${checkRef}`, method: 'GET' })
  })

  it('blocks an outdated catalog mapping before pricing or creating', async () => {
    const { adapter, requests, settings } = fixture()
    const input = await frozen(adapter)
    settings.availability = { ...availability, items: [{ menuItemId: 32 }] }
    await expect(adapter.createOrder(input)).rejects.toMatchObject({ code: 'simphony_catalog_changed' })
    expect(requests().every(r => r.method === 'GET')).toBe(true)
  })

  it.each([
    [{ ...calculated, totals: { ...totals, subtotal: 10, totalDue: 10 }, menuItems: [{ ...itemLine, unitPrice: 5, total: 10 }] }, 'order_mismatch'],
    [{ ...calculated, menuItems: [{ ...itemLine, menuItemId: 87 }] }, 'order_mismatch'],
    [{ ...calculated, header: { ...checkHeader, rvcRef: 9 } }, 'location_mismatch'],
    [{ ...calculated, header: { ...checkHeader, idempotencyId: '00000000000000000000000000000000' } }, 'order_mismatch'],
  ] as const)('blocks a mismatched pricing result before create', async (quote, code) => {
    const { adapter, createCalls } = fixture({ quote })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({ code: `simphony_${code}` })
    expect(createCalls()).toHaveLength(0)
  })

  it('rejects a quote with recorded tender activity before the create request', async () => {
    const { adapter, createCalls } = fixture({
      quote: { ...calculated, totals: { ...totals, totalDue: 7, paymentTotal: 2 } },
    })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({ code: 'simphony_invalid_response' })
    expect(createCalls()).toHaveLength(0)
  })

  it('makes one create request after an ambiguous transport failure without leaking its error', async () => {
    const { adapter, createCalls } = fixture({ createError: () => {
      throw new Error(`Timeout after dispatch of ${token}`)
    } })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({
      code: 'simphony_unavailable', message: 'Simphony Sandbox is unavailable.',
    })
    expect(createCalls()).toHaveLength(1)
  })

  it('keeps the original attempt when the create response has a wrong reference', async () => {
    const { adapter, createCalls } = fixture({ created: { ...written, header: { ...written.header, checkName: 'Different check' } } })
    await expect(adapter.createOrder(await frozen(adapter))).rejects.toMatchObject({ code: 'simphony_order_mismatch' })
    expect(createCalls()).toHaveLength(1)
  })

  it('reconciles by check reference using GET only and reports provider kitchen status separately', async () => {
    const { adapter, fetcher } = fixture({ readback: { ...written, header: { ...written.header, preparationStatus: 'Submitted' } } })
    const input = await frozen(adapter)
    fetcher.mockClear()
    await expect(adapter.reconcileOrder(checkRef, input)).resolves.toMatchObject({
      externalId: checkRef, state: 'OPEN', fulfillmentState: 'Submitted', totalMinor: 900, currency: 'USD',
    })
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
  })

  it.each([
    { ...written, header: { ...written.header, checkRef: 'other-check' } },
    { ...written, header: { ...written.header, status: 'voided' } },
    { ...written, header: { ...written.header, status: undefined } },
    { ...written, header: { ...written.header, isTrainingCheck: false } },
    { ...written, menuItems: [{ ...itemLine, quantity: 1, unitPrice: 9 }] },
    { ...written, tenders: [{ tenderId: 17, total: 0 }] },
  ])('rejects foreign, voided or altered receipts during reconciliation', async readback => {
    const { adapter, createCalls } = fixture({ readback })
    await expect(adapter.reconcileOrder(checkRef, await frozen(adapter))).rejects.toMatchObject({
      code: expect.stringMatching(/^simphony_(order_mismatch|invalid_response)$/),
    })
    expect(createCalls()).toHaveLength(0)
  })

  it('rejects a currency mismatch during read-only reconciliation', async () => {
    const { adapter } = fixture()
    const input = await frozen(adapter)
    await expect(adapter.reconcileOrder(checkRef, { ...input, currency: 'CAD' }))
      .rejects.toMatchObject({ code: 'simphony_order_mismatch' })
  })

  it.each([
    'http://stsgen2-lab.example.oraclecloud.com',
    'https://stsgen2-lab.example.oraclecloud.com@evil.example',
    'https://stsgen2-lab.example.oraclecloud.com.evil.example',
    'https://stsgen2-lab.example.oraclecloud.com:8443',
    'https://stsgen2-lab.example.oraclecloud.com/api',
    'https://127.0.0.1',
  ])('rejects unsafe operator origins before outbound requests', candidate => {
    vi.stubEnv('SIMPHONY_SANDBOX_ORIGIN', candidate)
    const fetcher = vi.fn<PosFetch>()
    expect(() => new SimphonySandboxAdapter(JSON.stringify(credential), locationId, fetcher)).toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects tenant-controlled origins, header injection and a mismatched local revenue center', () => {
    const fetcher = vi.fn<PosFetch>()
    for (const invalid of [
      { ...credential, origin: 'https://evil.example' },
      { ...credential, idToken: `${token}\r\nX-Injected: yes` },
      { ...credential, locRef: 'store66\r\nX-Injected: yes' },
    ]) expect(() => new SimphonySandboxAdapter(JSON.stringify(invalid), locationId, fetcher)).toThrow()
    expect(() => new SimphonySandboxAdapter(JSON.stringify(credential), 'elsewhere:2', fetcher)).toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses production or unconfirmed test configuration before credentials are used', async () => {
    const { adapter, fetcher } = fixture()
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => new SimphonySandboxAdapter(JSON.stringify(credential), locationId, fetcher)).toThrow()
    await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'simphony_sandbox_disabled' })
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('SIMPHONY_SANDBOX_CONFIRMED', 'false')
    expect(() => new SimphonySandboxAdapter(JSON.stringify(credential), locationId, fetcher)).toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects redirects and overlong streamed responses', async () => {
    const redirect = Object.defineProperty(Response.json({}), 'redirected', { value: true })
    const oversized = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1))
        controller.close()
      },
    }), { headers: { 'content-type': 'application/json' } })
    for (const response of [redirect, oversized]) {
      const fetcher = vi.fn<PosFetch>().mockResolvedValue(response)
      const adapter = new SimphonySandboxAdapter(JSON.stringify(credential), locationId, fetcher)
      await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: expect.stringMatching(/^simphony_(request_rejected|invalid_response)$/) })
    }
  })

  it('times out and aborts an unresponsive transport', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<PosFetch>().mockImplementation(() => new Promise(() => {}))
    const adapter = new SimphonySandboxAdapter(JSON.stringify(credential), locationId, fetcher)
    const pending = expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'simphony_timeout' })
    await vi.advanceTimersByTimeAsync(40_000)
    await pending
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })
})
