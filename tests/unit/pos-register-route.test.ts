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

  it('downloads the latest close through the manager-only runtime', async () => {
    exportRegisterClose.mockResolvedValueOnce({ drawerId: drawer, csv: 'currency,expected_minor\r\nBRL,1850' })
    const response = await GET(new Request(`${url}&export=close`), undefined)
    expect(response.headers.get('Content-Disposition')).toContain(drawer)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.text()).toContain('BRL,1850')
    expect(exportRegisterClose).toHaveBeenCalledWith(location)
  })
})
