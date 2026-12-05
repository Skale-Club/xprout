import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderDataError } from '@/lib/data/orders'
import { terminalRegisterRequest } from '@/lib/data/pos-terminal-runtime'

const mock = vi.hoisted(() => ({ actor: vi.fn(), cash: vi.fn(), access: vi.fn(), transaction: vi.fn(),
  query: vi.fn(), ready: vi.fn(), list: vi.fn(), read: vi.fn(), transition: vi.fn() }))
vi.mock('@/lib/data/pos-cash-runtime', () => ({ getRegisterActor: mock.actor, cashRegisterLocations: mock.cash, ensureRegisterAccess: mock.access }))
vi.mock('@/lib/data/orders-runtime', () => ({ ownedOrderTransaction: mock.transaction }))
vi.mock('@/lib/data/pos-terminal-attempts', () => ({
  terminalAttemptSchemaReady: mock.ready, listTerminalAttempts: mock.list, readTerminalAttempt: mock.read,
  transitionTerminalAttempt: mock.transition, reserveTerminalAttempt: vi.fn(),
}))

const tenantId = '1fe04b43-62e8-4438-9576-6eb3606fc3f7'
const locationId = '06395e74-c478-4780-a1a0-014c33ec7fb7'
const orderId = 'dd62fa25-5224-4cbe-a6ab-3b1834bac426'
const scope = { tenantId, locationId }
const attempt = { orderId, readerId: 'tmr_rehearsal', stripeLocationId: 'tml_rehearsal', amountMinor: 1200,
  state: 'reserved', generation: 0, providerIntentId: null, startedAt: null, commandAt: null, submittedAt: null, confirmedAt: null }

beforeEach(() => {
  vi.stubEnv('OWNED_PAYMENT_DATA_ENABLED', 'true')
  vi.stubEnv('POS_TERMINAL_SANDBOX_PORT', '4510')
  vi.stubEnv('POS_TERMINAL_SANDBOX_PILOTS', `${tenantId}:${locationId}:tml_rehearsal:tmr_rehearsal`)
  mock.actor.mockResolvedValue({ tenantId, role: 'store-staff' })
  mock.cash.mockReturnValue([locationId])
  mock.access.mockResolvedValue(undefined)
  mock.transaction.mockImplementation(async (_write, perform) => perform(mock.query))
  mock.query.mockResolvedValue({ rows: [{ id: locationId }] })
  mock.ready.mockResolvedValue(true)
  mock.list.mockResolvedValue([attempt])
  mock.read.mockResolvedValue(attempt)
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

describe('Terminal register runtime', () => {
  it('reads only the staff location and projects browser-safe facts without calling the provider', async () => {
    expect(await terminalRegisterRequest(locationId, orderId)).toEqual({ attempts: [{
      orderId, amountMinor: 1200, state: 'reserved', generation: 0, confirmedAt: null, submitted: false,
    }] })
    expect(mock.list).toHaveBeenCalledWith(mock.query, scope, orderId)
    expect(mock.read).not.toHaveBeenCalled()
    expect(mock.transition).not.toHaveBeenCalled()
  })

  it('rejects out-of-scope locations and does not process missing or reconfigured orders', async () => {
    const operation = { action: 'start' as const, orderId, generation: 0 }
    await expect(terminalRegisterRequest(tenantId, undefined, operation)).rejects.toMatchObject({ status: 404 })
    expect(mock.transaction).not.toHaveBeenCalled()
    mock.read.mockResolvedValueOnce(null)
    await expect(terminalRegisterRequest(locationId, undefined, operation)).rejects.toMatchObject({ status: 404 })
    mock.read.mockResolvedValueOnce({ ...attempt, readerId: 'tmr_replaced' })
    await expect(terminalRegisterRequest(locationId, undefined, operation)).rejects.toMatchObject({ status: 409 })
    expect(mock.read).toHaveBeenLastCalledWith(mock.query, { ...scope, orderId })
    expect(mock.transition).not.toHaveBeenCalled()
  })

  it('retains the pending sale when a different sale holds the reader', async () => {
    mock.transition.mockRejectedValueOnce(new OrderDataError(409, 'The card reader is already reserved for another sale', 'reader_busy'))
    const result = await terminalRegisterRequest(locationId, undefined, { orderId, action: 'start', generation: 0 })
    expect(result.warning).toBe('reader_busy')
    expect(result.attempts[0]).toMatchObject({ orderId, state: 'reserved' })
    expect(mock.transition).toHaveBeenCalledWith(mock.query, { ...scope, orderId }, { kind: 'start', generation: 0 })
  })
})
