import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from '@/app/api/admin/pos-terminal/route'
import { OrderDataError } from '@/lib/data/orders'

const terminalRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/data/pos-terminal-runtime', () => ({ terminalRegisterRequest: terminalRequest }))
vi.mock('@/lib/observability/with-api', () => ({ withApi: (_name: string, handler: unknown) => handler }))

const location = '6b143d84-ad42-4813-b2ee-7e3e98cf667b'
const orderId = '07cc80d7-f063-4e07-9da2-ac61198429a7'
const url = `http://localhost/api/admin/pos-terminal?location=${location}&order=${orderId}`

beforeEach(() => terminalRequest.mockReset().mockResolvedValue({ attempts: [] }))

describe('staff Terminal register route', () => {
  it('loads the selected location privately and scopes its closed order read', async () => {
    const response = await GET(new Request(url), undefined)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(terminalRequest).toHaveBeenCalledWith(location, orderId)
  })

  it('passes only a permitted state command and generation to the runtime', async () => {
    const command = { orderId, action: 'retry', generation: 1 }
    const post = (body: unknown, headers = { 'Content-Type': 'application/json' }) =>
      POST(new Request(url, { method: 'POST', body: JSON.stringify(body), headers }), undefined)
    expect((await post(command)).status).toBe(200)
    expect((await post({ ...command, amountMinor: 1 })).status).toBe(400)
    expect((await post({ ...command, generation: -1 })).status).toBe(400)
    expect((await post({ ...command, action: 'paid' })).status).toBe(400)
    expect((await post(command, { 'Content-Type': 'text/plain' })).status).toBe(415)
    expect(terminalRequest).toHaveBeenCalledExactlyOnceWith(location, orderId, command)
  })

  it('preserves unavailable location and invalid scope outcomes', async () => {
    terminalRequest.mockRejectedValueOnce(new OrderDataError(404, 'Simulated card payments are unavailable at this location'))
    expect((await GET(new Request(url), undefined)).status).toBe(404)
    expect((await GET(new Request(url.replace(orderId, 'other')), undefined)).status).toBe(400)
    expect(terminalRequest).toHaveBeenCalledTimes(1)
  })
})
