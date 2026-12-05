import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as waiterGet, POST as waiterPost } from '@/app/api/admin/pos-table-checks/route'
import { POST as guestPost } from '@/app/api/public/pos-table-check/route'
import { OrderDataError } from '@/lib/data/orders'

const mocks = vi.hoisted(() => ({
  query: vi.fn(), transaction: vi.fn(), locations: vi.fn(), actor: vi.fn(),
  schemaReady: vi.fn(), capabilities: vi.fn(), readBalance: vi.fn(),
  readForTable: vi.fn(), readCheck: vi.fn(), open: vi.fn(), close: vi.fn(), transfer: vi.fn(),
}))

vi.mock('@/lib/observability/with-api', () => ({ withApi: (_name: string, handler: unknown) => handler }))
vi.mock('@/lib/auth/owned-principal', () => ({ ownedAuthSelected: () => true }))
vi.mock('@/lib/data/orders-runtime', () => ({ ownedOrderTransaction: mocks.transaction }))
vi.mock('@/lib/data/pos-cash-runtime', () => ({ getRegisterActor: mocks.actor }))
vi.mock('@/lib/data/tenant-plan', () => ({ readNativeTenantCapabilities: mocks.capabilities }))
vi.mock('@/lib/orders/pos-pilot-locations', () => ({ sharedCheckLocationIds: mocks.locations }))
vi.mock('@/lib/rate-limit', () => ({ getClientIp: () => '127.0.0.1', rateLimit: async () => ({ ok: true }) }))
vi.mock('@/lib/data/orders', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/data/orders')>()), ordersDataOwned: () => true,
}))
vi.mock('@/lib/data/pos-table-checks', () => ({
  tableCheckSchemaReady: mocks.schemaReady,
  readTableCheckBalance: mocks.readBalance,
  readTableCheckForTable: mocks.readForTable,
  readTableCheck: mocks.readCheck,
  openTableCheck: mocks.open,
  closeTableCheck: mocks.close,
  transferTableCheck: mocks.transfer,
}))

const tenantId = '10000000-0000-4000-8000-000000000001'
const tableId = '10000000-0000-4000-8000-000000000002'
const locationId = '10000000-0000-4000-8000-000000000003'
const checkId = '10000000-0000-4000-8000-000000000004'
const destinationTableId = '10000000-0000-4000-8000-000000000005'
const orderId = '10000000-0000-4000-8000-000000000006'
const otherLocation = '10000000-0000-4000-8000-000000000007'
const token = 'A'.repeat(32)
const nextToken = 'B'.repeat(32)
const actor = { tenantId, actorId: '10000000-0000-4000-8000-000000000008', role: 'store-staff', restaurantName: 'Cafe' }
const context = { ...actor, locationId }
const balance = { currency: 'USD', dueMinor: 1250, paidMinor: 250, totalMinor: 1500 }
const check = { ...balance, id: checkId, tableId, locationId, token, closedAt: null }
const staffUrl = `http://localhost/api/admin/pos-table-checks?location=${locationId}&table=${tableId}`

function jsonRequest(url: string, body: object) {
  return new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

function guest(body: object = {}) {
  return guestPost(jsonRequest('http://localhost/api/public/pos-table-check', { tenantId, tableId, token, ...body }), undefined)
}

function staff(body: object, url = staffUrl) {
  return waiterPost(jsonRequest(url, body), undefined)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transaction.mockImplementation(async (_write: boolean, execute: (query: typeof mocks.query) => unknown) => execute(mocks.query))
  mocks.locations.mockReturnValue([locationId])
  mocks.actor.mockResolvedValue(actor)
  mocks.schemaReady.mockResolvedValue(true)
  mocks.capabilities.mockResolvedValue({ dineIn: true, guestOrdering: true, waiterOrdering: true })
})

describe('guest table check route', () => {
  it('returns a private no-store balance with no check id, token or other metadata', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: checkId, location_id: locationId }] })
    mocks.readBalance.mockResolvedValueOnce(check)
    const response = await guest()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual(balance)
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('c.closed_at IS NULL'), [tenantId, tableId, token, [locationId]])
    expect(mocks.readBalance).toHaveBeenCalledWith(mocks.query, { tenantId, locationId, checkId })
  })

  it('recovers only the exact invited order attempt and projects only id and total', async () => {
    const attemptKey = 'retry-order-1'
    mocks.query.mockResolvedValueOnce({ rows: [{ ready: true }] })
      .mockResolvedValueOnce({ rows: [{ id: orderId, total: '15.00', token, checkId, customer_name: 'private' }] })
    const response = await guest({ attemptKey })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ order: { id: orderId, total: 15 } })
    expect(mocks.query).toHaveBeenNthCalledWith(2, expect.stringContaining('o.idempotency_key=$5'), [tenantId, tableId, token, [locationId], attemptKey])
    expect(mocks.query.mock.calls[1][0]).toContain('p.token_digest=sha256')
    expect(mocks.readBalance).not.toHaveBeenCalled()

    mocks.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [] })
    expect(await (await guest({ attemptKey: 'unrelated-attempt' })).json()).toEqual({ order: null })
  })

  it('fails closed for a check closed during the read and for a disabled pilot', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: checkId, location_id: locationId }] })
    mocks.readBalance.mockResolvedValueOnce({ ...check, closedAt: '2026-12-04T19:00:00Z' })
    const closed = await guest()
    expect(closed.status).toBe(404)
    expect(await closed.json()).toEqual({ error: 'Table invitation is unavailable' })

    mocks.transaction.mockClear()
    mocks.locations.mockReturnValue([])
    expect((await guest()).status).toBe(404)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})

describe('waiter table check route', () => {
  it('scopes a private read to the authenticated tenant, requested location and table', async () => {
    mocks.readForTable.mockResolvedValueOnce(check)
    const response = await waiterGet(new Request(staffUrl), undefined)

    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ check })
    expect(mocks.readForTable).toHaveBeenCalledWith(mocks.query, context, tableId)
  })

  it('closes only a check still at the requested table after locking the check', async () => {
    mocks.readBalance.mockResolvedValueOnce({ ...check, tableId: destinationTableId })
      .mockResolvedValueOnce(check)
    const command = { type: 'close', checkId }

    expect((await staff(command)).status).toBe(404)
    expect(mocks.readBalance).toHaveBeenCalledWith(mocks.query, { tenantId, locationId, checkId }, true)
    expect(mocks.close).not.toHaveBeenCalled()

    const response = await staff(command)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ check: null })
    expect(mocks.close).toHaveBeenCalledWith(mocks.query, context, checkId)
  })

  it('passes source and destination to one scoped transfer and returns the rotated invite', async () => {
    const command = { type: 'transfer', checkId, destinationTableId }
    const moved = { ...check, tableId: destinationTableId, token: nextToken }
    mocks.transfer.mockResolvedValueOnce(moved)
    mocks.readCheck.mockResolvedValueOnce(moved)
    const response = await staff(command)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ check: moved })
    expect(mocks.transfer).toHaveBeenCalledWith(mocks.query, context, checkId, tableId, destinationTableId)
    expect(mocks.readCheck).toHaveBeenCalledWith(mocks.query, context, checkId)

    expect((await staff({ ...command, destinationLocationId: otherLocation })).status).toBe(400)
    expect((await staff(command, staffUrl.replace(locationId, otherLocation))).status).toBe(404)
    expect(mocks.transfer).toHaveBeenCalledTimes(1)
  })

  it('does not return a check when the repository rejects a cross-location destination', async () => {
    mocks.transfer.mockRejectedValueOnce(new OrderDataError(404, 'Destination table unavailable'))
    const response = await staff({ type: 'transfer', checkId, destinationTableId })
    expect(response.status).toBe(404)
    expect(mocks.readCheck).not.toHaveBeenCalled()
  })
})
