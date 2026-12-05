import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from '@/app/api/admin/pos-pix/route'
import { OrderDataError } from '@/lib/data/orders'
import { isBrazilPixMarket, pixSandboxLocations } from '@/lib/orders/pos-pix-config'

const pixRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/data/pos-pix-runtime', () => ({ pixRegisterRequest: pixRequest }))
vi.mock('@/lib/observability/with-api', () => ({ withApi: (_name: string, handler: unknown) => handler }))

const tenantId = '1fe04b43-62e8-4438-9576-6eb3606fc3f7'
const location = '6b143d84-ad42-4813-b2ee-7e3e98cf667b'
const orderId = '07cc80d7-f063-4e07-9da2-ac61198429a7'
const url = `http://localhost/api/admin/pos-pix?location=${location}&order=${orderId}`

beforeEach(() => pixRequest.mockReset().mockResolvedValue({ attempts: [] }))

describe('Pix register boundary', () => {
  it('reads a scoped private list and rejects unavailable locations', async () => {
    const response = await GET(new Request(url), undefined)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(pixRequest).toHaveBeenCalledWith(location, orderId)
    pixRequest.mockRejectedValueOnce(new OrderDataError(404, 'Simulated Pix is unavailable at this location'))
    expect((await GET(new Request(url), undefined)).status).toBe(404)
    expect((await GET(new Request(url.replace(location, 'other')), undefined)).status).toBe(400)
  })

  it('rejects operator-supplied payment facts and exposes only the allowed commands', async () => {
    const command = { orderId, action: 'refresh' }
    const post = (body: unknown, contentType = 'application/json') =>
      POST(new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': contentType } }), undefined)
    expect((await post({ ...command, action: 'paid' })).status).toBe(400)
    expect((await post({ ...command, amountMinor: 1, currency: 'BRL' })).status).toBe(400)
    expect((await post(command, 'text/plain')).status).toBe(415)
    expect((await post(command)).status).toBe(200)
    expect(pixRequest).toHaveBeenCalledExactlyOnceWith(location, orderId, command)
  })

  it('confines pilot configuration to local opt-in and Brazilian reais', () => {
    const env = { NODE_ENV: 'development', POS_PIX_SANDBOX_PORT: '4511', POS_PIX_SANDBOX_PILOTS: `${tenantId}:${location}` }
    expect(pixSandboxLocations(tenantId, env)).toEqual([{ port: 4511, locationId: location }])
    expect(pixSandboxLocations(tenantId, { ...env, NODE_ENV: 'production' })).toEqual([])
    expect(pixSandboxLocations(tenantId, { ...env, POS_PIX_SANDBOX_PORT: '65536' })).toEqual([])
    expect(pixSandboxLocations(location, env)).toEqual([])
    expect(isBrazilPixMarket('BR', 'brl')).toBe(true)
    expect(isBrazilPixMarket('BR', 'USD')).toBe(false)
    expect(isBrazilPixMarket('US', 'BRL')).toBe(false)
  })
})
