import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastSandboxAdapter } from '@/lib/pos/toast'
import type { PosFetch, SandboxOrderInput } from '@/lib/pos/types'

const origin = 'https://ws-sandbox-api.toasttab.com'
const locationId = '497f6eca-6276-4993-bfeb-53cbbbba6f08'
const otherLocation = 'ea0a8ddc-1996-4cd1-bc9b-c9aaabff38dc'
const diningOptionGuid = '7c6843f3-db7d-4096-bdd2-4eefd99b900f'
const menuGuid = 'a2a0b78a-a480-4adb-bbac-b32a7e0c2a12'
const groupGuid = '578c5e48-7d99-438f-be61-f4f972569ce6'
const itemGuid = '2478cec3-bca2-4956-a3aa-eda571d5518a'
const orderGuid = '89488287-f259-435b-a654-0bc391596af0'
const reference = '1a636df4-9314-41ff-8c9e-4d1a53a853f1'
const externalReference = `XPROUT:${reference}`
const externalPath = `/orders/v2/orders/${encodeURIComponent(externalReference)}`
const credential = JSON.stringify({ clientId: 'fixture-id', clientSecret: 'fixture-secret', diningOptionGuid, namingAuthority: 'XPROUT', menuGuid, menuApiVersion: 'v2' })
const visibility = ['ORDERING_PARTNERS']
const item = { guid: itemGuid, name: 'Coffee', price: 4.50, pricingStrategy: 'BASE_PRICE', unitOfMeasure: 'NONE', visibility, modifierGroupReferences: [] }
const picked = { item: { guid: itemGuid }, itemGroup: { guid: groupGuid }, quantity: 2, fulfillmentStatus: 'NEW' }
const order = {
  guid: orderGuid, externalId: externalReference, approvalStatus: 'NEEDS_APPROVAL', diningOption: { guid: diningOptionGuid },
  checks: [{ paymentStatus: 'OPEN', totalAmount: 9, selections: [picked] }],
}

function menuResponse(items: unknown[] = [item], restaurantGuid = locationId) {
  return { restaurantGuid, menus: [{ guid: menuGuid, visibility, menuGroups: [{ guid: groupGuid, visibility, menuItems: items }] }] }
}

function toastMock({
  restaurantGuid = locationId,
  menus = menuResponse(),
  price = 9,
  existing = [null] as unknown[],
  written = order as unknown,
  createStatus = 200,
  menuApiVersion = 'v2',
}: {
  restaurantGuid?: string
  menus?: unknown
  price?: number
  existing?: unknown[]
  written?: unknown
  createStatus?: number
  menuApiVersion?: 'v2' | 'v3'
} = {}) {
  const pending = [...existing]
  return vi.fn<PosFetch>(async (input, init) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(origin)
    expect(init?.redirect).toBe('error')
    expect(init?.cache).toBe('no-store')
    const headers = new Headers(init?.headers)
    if (url.pathname === '/authentication/v1/authentication/login') {
      expect(headers.get('Authorization')).toBeNull()
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({ clientId: 'fixture-id', clientSecret: 'fixture-secret', userAccessType: 'TOAST_MACHINE_CLIENT' })
      return Response.json({ status: 'SUCCESS', token: { accessToken: 'fixture-token', tokenType: 'Bearer', expiresIn: 86400 } })
    }
    expect(headers.get('Authorization')).toBe('Bearer fixture-token')
    expect(headers.get('Toast-Restaurant-External-ID')).toBe(locationId)
    if (url.pathname === `/restaurants/v1/restaurants/${locationId}`) {
      expect(url.searchParams.get('includeArchived')).toBe('false')
      return Response.json({ guid: restaurantGuid, general: { name: 'Fixture Cafe', currencyCode: 'USD', archived: false } })
    }
    if (url.pathname === `/config/v2/diningOptions/${diningOptionGuid}`) {
      return Response.json({ guid: diningOptionGuid, behavior: 'TAKE_OUT', curbside: false, driveThru: false })
    }
    if (url.pathname === `/menus/${menuApiVersion}/menus`) return Response.json(menus)
    if (url.pathname === externalPath) {
      const current = pending.shift()
      return current ? Response.json(current) : Response.json({ details: 'internal detail' }, { status: 404 })
    }
    if (url.pathname === '/orders/v2/prices') return Response.json({ checks: [{ totalAmount: price }] })
    if (url.pathname === '/orders/v2/orders' && init?.method === 'POST') return Response.json(written, { status: createStatus })
    if (url.pathname === `/orders/v2/orders/${orderGuid}`) return Response.json(written)
    throw new Error('Unexpected request')
  })
}

function requests(fetcher: ReturnType<typeof toastMock>, path: string) {
  return fetcher.mock.calls.filter(([input]) => new URL(String(input)).pathname === path)
}

async function checkout(adapter: ToastSandboxAdapter): Promise<SandboxOrderInput> {
  const { items: [coffee] } = await adapter.listCatalog()
  return { idempotencyKey: 'sandbox-fixture', reference, totalMinor: 900, currency: 'USD', items: [{ variationId: coffee.id, version: coffee.version, quantity: 2 }] }
}

describe('Toast Sandbox', () => {
  beforeEach(() => vi.stubEnv('TOAST_SANDBOX_ORIGIN', origin))
  afterEach(() => vi.unstubAllEnvs())

  it('verifies restaurant identity and currency and exposes only fixed, visible, discrete unmodified items', async () => {
    const fetcher = toastMock({ menus: menuResponse([
      item,
      { ...item, name: 'Hidden', visibility: ['POS'] },
      { ...item, name: 'Requires modifiers', modifierGroupReferences: [12] },
      { ...item, name: 'Weighted item', unitOfMeasure: 'LB' },
      { ...item, name: 'Timed pricing', pricingStrategy: 'TIME_SPECIFIC_PRICE' },
    ]) })
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    await expect(adapter.verifyConnection()).resolves.toEqual({ merchantId: locationId, locationId, currency: 'USD', name: 'Fixture Cafe' })
    const catalog = await adapter.listCatalog()
    expect(catalog).toEqual({ items: [{ id: `${groupGuid}_${itemGuid}`, name: 'Coffee', currency: 'USD', priceMinor: 450, version: expect.any(Number) }], cursor: null })
    await expect(adapter.listCatalog()).resolves.toEqual(catalog)
    await expect(new ToastSandboxAdapter(credential, locationId, toastMock({ restaurantGuid: otherLocation })).verifyConnection())
      .rejects.toMatchObject({ code: 'toast_location_mismatch' })
  })

  it('quotes and creates a pickup order with the provider-assigned namespace and synthetic customer', async () => {
    const fetcher = toastMock()
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    const input = await checkout(adapter)
    await expect(adapter.createOrder(input)).resolves.toEqual({
      externalId: orderGuid, state: 'OPEN', fulfillmentState: 'NEEDS_APPROVAL', totalMinor: 900, currency: 'USD',
    })
    const [[, quote]] = requests(fetcher, '/orders/v2/prices')
    const [[, submission]] = requests(fetcher, '/orders/v2/orders')
    expect(submission?.body).toBe(quote?.body)
    expect(JSON.parse(String(submission?.body))).toMatchObject({
      externalId: externalReference,
      diningOption: { guid: diningOptionGuid },
      checks: [{ selections: [{ item: { guid: itemGuid }, itemGroup: { guid: groupGuid }, quantity: 2 }],
        customer: { phone: '2025550100', email: 'pickup_1a636df4931441ff8c9e4d1a@example.invalid' } }],
    })
  })

  it('rejects a changed mapping or a mismatched quote before writing an order', async () => {
    const fetcher = toastMock({ price: 9.09 })
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    const input = await checkout(adapter)
    const [line] = input.items
    await expect(adapter.createOrder({ ...input, items: [{ ...line, version: line.version + 1 }] }))
      .rejects.toMatchObject({ code: 'toast_catalog_changed' })
    await expect(adapter.createOrder(input)).rejects.toMatchObject({ code: 'toast_total_mismatch' })
    expect(requests(fetcher, '/orders/v2/orders')).toHaveLength(0)
  })

  it('recovers the same external reference after a conflict without submitting another create', async () => {
    const fetcher = toastMock({ existing: [null, order, order], createStatus: 409 })
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    const input = await checkout(adapter)
    await expect(adapter.createOrder(input)).resolves.toMatchObject({ externalId: orderGuid })
    await expect(adapter.createOrder(input)).resolves.toMatchObject({ externalId: orderGuid })
    expect(requests(fetcher, '/orders/v2/orders')).toHaveLength(1)
    expect(requests(fetcher, externalPath)).toHaveLength(3)
  })

  it('refuses a recovered order with a different frozen total without creating another order', async () => {
    const wrongTotal = { ...order, checks: [{ ...order.checks[0], totalAmount: 9.01 }] }
    const fetcher = toastMock({ existing: [wrongTotal] })
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    await expect(adapter.createOrder(await checkout(adapter))).rejects.toMatchObject({ code: 'toast_total_changed' })
    expect(requests(fetcher, '/orders/v2/orders')).toHaveLength(0)
    expect(requests(fetcher, '/orders/v2/prices')).toHaveLength(0)
  })

  it.each([{ voided: true }, { deleted: true }, { approvalStatus: 'NOT_APPROVED' }])
    ('refuses an existing receipt with %o without creating a new order', async changes => {
      const fetcher = toastMock({ existing: [{ ...order, ...changes }] })
      const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
      await expect(adapter.createOrder(await checkout(adapter))).rejects.toMatchObject({ code: 'toast_order_not_accepted' })
      expect(requests(fetcher, '/orders/v2/orders')).toHaveLength(0)
    })

  it('validates order reference and uses item firing evidence for kitchen readback', async () => {
    const fired = { ...order, approvalStatus: 'APPROVED', checks: [{ ...order.checks[0], selections: [{ ...picked, fulfillmentStatus: 'SENT' }] }] }
    const adapter = new ToastSandboxAdapter(credential, locationId, toastMock({ written: fired }))
    await expect(adapter.getOrder(orderGuid, reference)).resolves.toMatchObject({ state: 'OPEN', fulfillmentState: 'SENT' })
    await expect(adapter.getOrder(orderGuid, itemGuid)).rejects.toMatchObject({ code: 'toast_order_mismatch' })
  })

  it('rejects non-Toast, ambiguous and non-sandbox origins before sending credentials', () => {
    const fetcher = toastMock()
    for (const invalid of [
      '', 'https://ws-api.toasttab.com', 'https://sandbox.toasttab.com.evil.test', 'https://sandbox.toasttab.com:8443',
      'https://keys@sandbox.toasttab.com', 'https://sandbox.toasttab.com/../', 'https://sandbox.toasttab.com?x=y',
    ]) {
      vi.stubEnv('TOAST_SANDBOX_ORIGIN', invalid)
      expect(() => new ToastSandboxAdapter(credential, locationId, fetcher)).toThrow('Configure the Toast-issued Sandbox hostname')
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects production before validating credentials or making a network request', () => {
    vi.stubEnv('NODE_ENV', 'production')
    const fetcher = toastMock()
    expect(() => new ToastSandboxAdapter('invalid', locationId, fetcher)).toThrow('Toast Sandbox is unavailable in production')
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('defaults ordering partners to V3 and accepts only the channel-filtered response without visibility fields', async () => {
    const partner = JSON.parse(credential)
    delete partner.menuApiVersion
    const visibleItem = { ...item, visibility: undefined }
    const menus = { restaurantGuid: locationId, menus: [{ guid: menuGuid, menuGroups: [{ guid: groupGuid, menuItems: [visibleItem] }] }] }
    const fetcher = toastMock({ menus, menuApiVersion: 'v3' })
    const adapter = new ToastSandboxAdapter(JSON.stringify(partner), locationId, fetcher)
    await expect(adapter.listCatalog()).resolves.toMatchObject({ items: [{ id: `${groupGuid}_${itemGuid}`, priceMinor: 450 }] })
    expect(requests(fetcher, '/menus/v3/menus')).toHaveLength(1)
    expect(requests(fetcher, '/menus/v2/menus')).toHaveLength(0)
  })
  it('keeps explicit V2 custom integrations closed to items without ordering visibility', async () => {
    const fetcher = toastMock({ menus: menuResponse([{ ...item, visibility: undefined }]) })
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    await expect(adapter.listCatalog()).resolves.toEqual({ items: [], cursor: null })
  })

  it('rejects a response marked as redirected instead of accepting its credentials', async () => {
    const redirected = Response.json({ status: 'SUCCESS', token: { accessToken: 'fixture-token', tokenType: 'Bearer', expiresIn: 86400 } })
    Object.defineProperty(redirected, 'redirected', { value: true })
    const fetcher = vi.fn<PosFetch>().mockResolvedValueOnce(redirected)
    const adapter = new ToastSandboxAdapter(credential, locationId, fetcher)
    await expect(adapter.verifyConnection()).rejects.toMatchObject({ code: 'toast_invalid_response' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
