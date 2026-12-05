import { describe, expect, it, vi } from 'vitest'
import type { TerminalAttempt, TerminalAttemptStep } from '@/lib/data/pos-terminal-attempts'
import { advanceTerminalCheckout, type TerminalCheckoutCommand } from '@/lib/orders/pos-terminal-checkout'
import { TerminalSandboxError } from '@/lib/orders/pos-terminal-sandbox'
import { isUsTerminalMarket, terminalSandboxLocations } from '@/lib/orders/pos-terminal-config'

const tenantId = '1fe04b43-62e8-4438-9576-6eb3606fc3f7'
const locationId = '06395e74-c478-4780-a1a0-014c33ec7fb7'
const orderId = 'dd62fa25-5224-4cbe-a6ab-3b1834bac426'
const now = Date.parse('2026-12-05T00:00:00.000Z')
const timestamp = new Date(now - 5000).toISOString()

function fixture() {
  let current: TerminalAttempt = {
    orderId, amountMinor: 1549, readerId: 'tmr_rehearsal', stripeLocationId: 'tml_rehearsal',
    state: 'reserved', generation: 0, providerIntentId: null, startedAt: null, commandAt: null, submittedAt: null, confirmedAt: null,
  }
  const set = (patch: Partial<TerminalAttempt>) => { current = { ...current, ...patch } }
  const gateway = {
    createIntent: vi.fn(async () => ({ intentId: 'pi_Terminal' })),
    process: vi.fn(async () => ({ state: 'submitted' as const })),
    status: vi.fn().mockResolvedValue({ state: 'waiting' }),
  }
  const transition = vi.fn(async (step: TerminalAttemptStep) => {
    if (step.kind === 'start') set({ state: 'starting', startedAt: timestamp })
    if (step.kind === 'attach') set({ state: 'reader', providerIntentId: step.intentId, generation: 1, commandAt: timestamp })
    if (step.kind === 'mark_submitted') set({ submittedAt: timestamp })
    if (step.kind === 'decline') set({ state: 'declined' })
    if (step.kind === 'retry') set({ state: 'reader', generation: current.generation + 1, commandAt: timestamp, submittedAt: null })
    if (step.kind === 'paid') set({ state: 'paid', confirmedAt: timestamp })
    if (step.kind === 'cancel_reserved' || step.kind === 'provider_canceled') set({ state: 'canceled' })
    return current
  })
  const store = { read: async () => current, transition }
  const run = (action: TerminalCheckoutCommand['action'], generation = current.generation) =>
    advanceTerminalCheckout({ action, generation, orderId }, store, gateway, now)
  return { gateway, run, store, set }
}

describe('Terminal payment coordination', () => {
  it('saves the intent before dispatch, and waits for capture rather than the reader response', async () => {
    const { gateway, run, store } = fixture()
    gateway.createIntent.mockImplementation(async () => {
      expect(await store.read()).toMatchObject({ state: 'starting', providerIntentId: null })
      return { intentId: 'pi_Terminal' }
    })
    gateway.process.mockImplementation(async () => {
      expect(await store.read()).toMatchObject({ state: 'reader', providerIntentId: 'pi_Terminal', generation: 1 })
      return { state: 'submitted' }
    })
    await run('start')
    expect(await store.read()).toMatchObject({ state: 'reader', submittedAt: timestamp, confirmedAt: null })
    gateway.status.mockResolvedValue({ state: 'paid' })
    await run('refresh')
    expect(await store.read()).toMatchObject({ state: 'paid', confirmedAt: timestamp })
    expect(gateway.process).toHaveBeenCalledTimes(1)
  })

  it('recovers already-captured money after a lost reader response without resending', async () => {
    const { gateway, run, store } = fixture()
    gateway.process.mockRejectedValueOnce(new TerminalSandboxError('provider_unavailable'))
    expect(await run('start')).toEqual({ found: true, warning: 'provider_pending' })
    expect(await store.read()).toMatchObject({ state: 'reader', submittedAt: null })
    gateway.status.mockResolvedValue({ state: 'paid' })
    await run('start')
    expect(await store.read()).toMatchObject({ state: 'paid' })
    expect(gateway.process).toHaveBeenCalledTimes(1)
  })

  it('rejects stale command generations and preserves the intent after a known decline', async () => {
    const { gateway, run, store } = fixture()
    await run('start')
    gateway.status.mockResolvedValueOnce({ state: 'declined' })
    await run('refresh')
    expect(await store.read()).toMatchObject({ state: 'declined', generation: 1 })
    gateway.status.mockResolvedValueOnce({ state: 'declined' })
    await run('retry', 1)
    await run('retry', 1)
    expect(gateway.createIntent).toHaveBeenCalledTimes(1)
    expect(gateway.process.mock.calls.map(call => Array.from(call).slice(1))).toEqual([['pi_Terminal', 1], ['pi_Terminal', 2]])
    expect(await store.read()).toMatchObject({ state: 'reader', generation: 2 })
  })

  it('stops provider mutations once the idempotency window has elapsed', async () => {
    const { gateway, run, set, store } = fixture()
    const expired = new Date(now - 24 * 60 * 60 * 1000).toISOString()
    set({ state: 'starting', startedAt: expired })
    expect(await run('start')).toEqual({ found: true, warning: 'reconciliation_required' })
    expect(gateway.createIntent).not.toHaveBeenCalled()
    set({ state: 'reader', generation: 1, providerIntentId: 'pi_Terminal', commandAt: expired })
    expect(await run('start')).toEqual({ found: true, warning: 'reconciliation_required' })
    expect(gateway.process).not.toHaveBeenCalled()
    gateway.status.mockResolvedValue({ state: 'paid' })
    await run('refresh')
    expect(await store.read()).toMatchObject({ state: 'paid' })
  })

  it('cancels a never-started reservation without calling the payment provider', async () => {
    const { gateway, run, store } = fixture()
    await run('cancel')
    expect(await store.read()).toMatchObject({ state: 'canceled' })
    expect(gateway.createIntent).not.toHaveBeenCalled()
    expect(gateway.status).not.toHaveBeenCalled()
  })
})

describe('Terminal pilot scope', () => {
  const row = `${tenantId}:${locationId}:tml_rehearsal:tmr_rehearsal`
  const env = { NODE_ENV: 'development', POS_TERMINAL_SANDBOX_PORT: '4510', POS_TERMINAL_SANDBOX_PILOTS: row }

  it('allows only an explicit local US/USD pilot configuration', () => {
    expect(terminalSandboxLocations(tenantId, env)).toEqual([
      { tenantId, locationId, stripeLocationId: 'tml_rehearsal', readerId: 'tmr_rehearsal', port: 4510 },
    ])
    expect(terminalSandboxLocations(tenantId, { ...env, NODE_ENV: 'production' })).toEqual([])
    expect(terminalSandboxLocations(tenantId, { ...env, POS_TERMINAL_SANDBOX_PORT: '65536' })).toEqual([])
    expect(terminalSandboxLocations(locationId, env)).toEqual([])
    expect(isUsTerminalMarket('US', 'usd')).toBe(true)
    expect(isUsTerminalMarket('BR', 'USD')).toBe(false)
    expect(isUsTerminalMarket('US', 'BRL')).toBe(false)
  })

  it('rejects ambiguous locations and duplicate reader assignments', () => {
    expect(terminalSandboxLocations(tenantId, { ...env, POS_TERMINAL_SANDBOX_PILOTS: `${row},${row}` })).toEqual([])
    expect(terminalSandboxLocations(tenantId, { ...env, POS_TERMINAL_SANDBOX_PILOTS: `${row},${row.replace(locationId, orderId)}` })).toEqual([])
  })
})
