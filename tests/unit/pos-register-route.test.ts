import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderDataError } from '@/lib/data/orders'
import { GET, POST } from '@/app/api/admin/pos-register/route'

const registerRequest = vi.hoisted(() => vi.fn())
const exportRegisterClose = vi.hoisted(() => vi.fn())
vi.mock('@/lib/data/pos-cash-runtime', () => ({ registerRequest, exportRegisterClose }))
vi.mock('@/lib/observability/with-api', () => ({ withApi: (_name: string, handler: unknown) => handler }))

const location = '6b143d84-ad42-4813-b2ee-7e3e98cf667b'
const drawer = 'fec8ef94-70fc-49c2-b3fc-93485aaf48bb'
const order = '07cc80d7-f063-4e07-9da2-ac61198429a7'
const url = `http://localhost/api/admin/pos-register?location=${location}&order=${order}`
const open = { type: 'open', key: 'attempt-1', openingMinor: 2500 }

beforeEach(() => {
  registerRequest.mockReset().mockResolvedValue({ register: { shift: null } })
})

describe('cash register route', () => {
  it('passes a scoped location and order hint to the runtime', async () => {
    expect((await GET(new Request(url), undefined)).status).toBe(200)
    expect(registerRequest).toHaveBeenCalledWith(location, undefined, order)
  })

  it('returns authorization and stale-drawer outcomes from the runtime', async () => {
    registerRequest.mockRejectedValueOnce(new OrderDataError(404, 'Cash register is unavailable'))
    expect((await GET(new Request(url), undefined)).status).toBe(404)
    registerRequest.mockRejectedValueOnce(new OrderDataError(409, 'This cash drawer is no longer open'))
    const body = { type: 'close', drawerId: drawer, countedMinor: 4200, key: 'attempt-2' }
    const response = await POST(new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }), undefined)
    expect(response.status).toBe(409)
    expect(registerRequest).toHaveBeenLastCalledWith(location, body, order)
  })

  it('rejects a non-JSON request and a movement without its original drawer', async () => {
    const plaintext = await POST(new Request(url, { method: 'POST', body: JSON.stringify(open) }), undefined)
    expect(plaintext.status).toBe(415)
    const noDrawer = await POST(new Request(url, { method: 'POST', body: JSON.stringify({
      type: 'collect', key: 'attempt-1', orderId: order, receivedMinor: 2500,
    }), headers: { 'Content-Type': 'application/json' } }), undefined)
    expect(noDrawer.status).toBe(400)
    expect(registerRequest).not.toHaveBeenCalled()
  })

  it('accepts scoped table check collections with explicit positive amounts and a selection hint', async () => {
    const checkId = '44d99a48-cffc-4cea-95e4-fd884a350269'
    const target = `${url}&check=${checkId}`
    const payment = { type: 'check_collect', key: 'split-cash-1', drawerId: drawer, checkId, amountMinor: 400, receivedMinor: 1000 }
    const post = (body: object) => POST(new Request(target, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }), undefined)
    expect((await GET(new Request(target), undefined)).status).toBe(200)
    expect(registerRequest).toHaveBeenLastCalledWith(location, undefined, order, checkId)
    expect((await post(payment)).status).toBe(200)
    expect(registerRequest).toHaveBeenLastCalledWith(location, payment, order, checkId)

    expect((await post({ ...payment, amountMinor: 0 })).status).toBe(400)
    expect((await post({ ...payment, orderId: order })).status).toBe(400)
    expect(registerRequest).toHaveBeenCalledTimes(2)
  })

  it('accepts only bounded item-unit identifiers for itemized table collections', async () => {
    const checkId = '44d99a48-cffc-4cea-95e4-fd884a350269'
    const payment = { type: 'check_collect', key: 'table-items-1', drawerId: drawer, checkId, amountMinor: 400, receivedMinor: 1000 }
    const unit = { itemId: 'e114331a-00d6-48f7-8edb-aead59e267d3', unit: 2 }
    const post = (itemUnits: unknown) => POST(new Request(url, {
      method: 'POST', body: JSON.stringify({ ...payment, itemUnits }), headers: { 'Content-Type': 'application/json' },
    }), undefined)

    expect((await post([unit])).status).toBe(200)
    expect(registerRequest).toHaveBeenLastCalledWith(location, { ...payment, itemUnits: [unit] }, order)
    expect((await post([])).status).toBe(400)
    expect((await post([{ ...unit, unit: 0 }])).status).toBe(400)
    expect((await post([{ ...unit, unit: 501 }])).status).toBe(400)
    expect((await post([{ ...unit, amountMinor: 1 }])).status).toBe(400)
    expect((await post(Array.from({ length: 101 }, () => unit))).status).toBe(400)
    expect(registerRequest).toHaveBeenCalledTimes(1)
  })

  it('requires an original payment receipt, table check, amount and reason for table refunds', async () => {
    const checkId = '44d99a48-cffc-4cea-95e4-fd884a350269'
    const receiptId = 'e114331a-00d6-48f7-8edb-aead59e267d3'
    const refund = { type: 'check_refund', key: 'table-refund-1', drawerId: drawer, checkId, receiptId, amountMinor: 200, reason: 'Mistaken tender' }
    const post = (body: object) => POST(new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }), undefined)
    expect((await post(refund)).status).toBe(200)
    expect(registerRequest).toHaveBeenLastCalledWith(location, refund, order)
    expect((await post({ ...refund, receiptId: undefined })).status).toBe(400)
    expect((await post({ ...refund, reason: ' ' })).status).toBe(400)
    expect((await post({ ...refund, amountMinor: 0 })).status).toBe(400)
    expect(registerRequest).toHaveBeenCalledTimes(1)
  })

  it('downloads the latest close through the manager-only runtime', async () => {
    exportRegisterClose.mockResolvedValueOnce({ drawerId: drawer, csv: 'currency,expected_minor\r\nBRL,1850' })
    const response = await GET(new Request(`${url}&export=close`), undefined)
    expect(response.headers.get('Content-Disposition')).toContain(drawer)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.text()).toContain('BRL,1850')
    expect(exportRegisterClose).toHaveBeenCalledWith(location)
  })
})
