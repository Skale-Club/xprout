import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PosActor } from '@/lib/pos/types'

const mocks = vi.hoisted(() => {
  const adapter = { verifyConnection: vi.fn(), createOrder: vi.fn(), getOrder: vi.fn(), listCatalog: vi.fn(), reconcileOrder: vi.fn() }
  return { adapter, square: vi.fn(), toast: vi.fn(), clover: vi.fn(), simphony: vi.fn(), par: vi.fn(), jobProvider: vi.fn(), claim: vi.fn(), settle: vi.fn(), reconciliation: vi.fn(), completeReconciliation: vi.fn(),
    connection: vi.fn(), overview: vi.fn(), submitted: vi.fn(), refresh: vi.fn(), queue: vi.fn(), products: vi.fn(),
    decrypt: vi.fn(), grant: vi.fn(), payment: vi.fn(), save: vi.fn() }
})
vi.mock('@/lib/data/admin-menus-runtime', () => ({ ownedAdminTransaction: async (_write: boolean, operation: (query: unknown) => unknown) => operation(vi.fn()) }))
vi.mock('@/lib/data/admin-menus', () => ({ adminMenusOwned: () => true }))
vi.mock('@/lib/auth/owned-principal', () => ({ ownedAuthSelected: () => true }))
vi.mock('@/lib/pos/security', () => ({ requirePosSandbox: () => {}, sealPosToken: () => 'sealed-fixture', openPosToken: mocks.decrypt }))
vi.mock('@/lib/pos/oauth-runtime', () => ({ readPosGrant: mocks.grant }))
vi.mock('@/lib/pos/square', () => ({ SquareSandboxAdapter: class { constructor(...args: unknown[]) { mocks.square(...args); return mocks.adapter } } }))
vi.mock('@/lib/pos/toast', () => ({ ToastSandboxAdapter: class { constructor(...args: unknown[]) { mocks.toast(...args); return mocks.adapter } } }))
vi.mock('@/lib/pos/clover', () => ({ CloverSandboxAdapter: class { constructor(...args: unknown[]) { mocks.clover(...args); return mocks.adapter } } }))
vi.mock('@/lib/pos/simphony', () => ({ SimphonySandboxAdapter: class { constructor(...args: unknown[]) { mocks.simphony(...args); return mocks.adapter } } }))
vi.mock('@/lib/pos/par', () => ({ ParSandboxAdapter: class { constructor(...args: unknown[]) { mocks.par(...args); return mocks.adapter } } }))
vi.mock('@/lib/data/pos', () => ({
  posJobProvider: mocks.jobProvider, claimPosJob: mocks.claim, settlePosJob: mocks.settle,
  readPosConnection: mocks.connection, readPosOverview: mocks.overview, submittedPosJob: mocks.submitted,
  refreshPosJob: mocks.refresh, enqueuePosOrder: mocks.queue, posProductOptions: mocks.products,
  sandboxPaymentFacts: mocks.payment, savePosConnection: mocks.save,
  posReconciliationFacts: mocks.reconciliation, completePosReconciliation: mocks.completeReconciliation,
}))
import { catalogPos, connectPos, payTestOrderPos, productOptionsPos, queueOrderPos, reconcileOrderPos, sendOrderPos, statusOrderPos } from '@/lib/pos/runtime'

const actor: PosActor = { actorId: 'actor', tenantId: 'tenant', role: 'store-admin' }
const connection = { provider: 'toast', merchantId: 'restaurant', locationId: 'restaurant', ciphertext: 'sealed', revision: 4 }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.jobProvider.mockResolvedValue('toast')
  mocks.connection.mockResolvedValue(connection)
  mocks.decrypt.mockReturnValue('toast-credential-json')
  mocks.grant.mockReturnValue('square-token')
  mocks.overview.mockResolvedValue({ allowedProviders: ['toast'], connections: [], jobs: [] })
  mocks.claim.mockResolvedValue({ claimed: true, connection, payload: { reference: 'order', totalMinor: 900, currency: 'USD' }, leaseToken: 'lease' })
  mocks.adapter.createOrder.mockResolvedValue({ externalId: 'toast-order', state: 'OPEN', totalMinor: 900, currency: 'USD' })
  mocks.submitted.mockResolvedValue({ externalId: 'toast-order', reference: 'order' })
  mocks.adapter.getOrder.mockResolvedValue({ externalId: 'toast-order', state: 'OPEN' })
})

describe('POS provider dispatch', () => {
  it('dispatches using the job provider from the authorized database and its own credential AAD', async () => {
    await sendOrderPos(actor, 'job')
    expect(mocks.claim).toHaveBeenCalledWith(expect.anything(), actor, 'job', 'toast')
    expect(mocks.decrypt).toHaveBeenCalledWith('sealed', 'tenant', 'toast')
    expect(mocks.toast).toHaveBeenCalledWith('toast-credential-json', 'restaurant')
    expect(mocks.square).not.toHaveBeenCalled()
    expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'tenant', 'job', 'lease', expect.objectContaining({ externalId: 'toast-order' }))
  })
  it('does not send an already submitted job a second time', async () => {
    mocks.claim.mockResolvedValue({ submitted: true, externalId: 'toast-order' })
    await sendOrderPos(actor, 'job')
    expect(mocks.adapter.createOrder).not.toHaveBeenCalled()
    expect(mocks.decrypt).not.toHaveBeenCalled()
  })
  it('keeps status, product mapping and queue operations on the selected provider', async () => {
    await statusOrderPos(actor, 'job')
    expect(mocks.submitted).toHaveBeenCalledWith(expect.anything(), actor, 'job', 'toast')
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), actor, 'job', expect.anything(), 4, 'toast')
    await productOptionsPos(actor, 'toast')
    expect(mocks.products).toHaveBeenCalledWith(expect.anything(), actor, 'toast')
    await queueOrderPos(actor, 'order', 'toast')
    expect(mocks.queue).toHaveBeenCalledWith(expect.anything(), actor, 'order', 'toast')
  })
  it('does not route an unimplemented connector to Square or decrypt its credentials', async () => {
    mocks.jobProvider.mockResolvedValue('lightspeed')
    await expect(sendOrderPos(actor, 'job')).rejects.toMatchObject({ code: 'connector_pending' })
    expect(mocks.claim).not.toHaveBeenCalled()
    await expect(catalogPos(actor, 'lightspeed')).rejects.toMatchObject({ code: 'connector_pending' })
    expect(mocks.decrypt).not.toHaveBeenCalled()
    expect(mocks.square).not.toHaveBeenCalled()
  })
  it('refuses credentials before network access when the superadmin grant is missing', async () => {
    mocks.overview.mockResolvedValue({ allowedProviders: [] })
    await expect(connectPos(actor, 'toast', 'credential', 'restaurant')).rejects.toMatchObject({ code: 'provider_disabled' })
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
  })
  it('does not simulate a successful unsupported Toast payment', async () => {
    mocks.payment.mockResolvedValue({ connection })
    await expect(payTestOrderPos(actor, 'job')).rejects.toMatchObject({ code: 'payment_not_supported' })
    expect(mocks.adapter.createOrder).not.toHaveBeenCalled()
  })
  it('sanitizes unexpected delivery failures in durable retry evidence', async () => {
    mocks.adapter.createOrder.mockRejectedValue(new Error('private provider response'))
    await expect(sendOrderPos(actor, 'job')).rejects.toMatchObject({ code: 'delivery_unavailable' })
    expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'tenant', 'job', 'lease', { errorCode: 'delivery_unavailable' })
  })
  it('does not persist successful submission when the remote amount differs from the frozen order', async () => {
    mocks.adapter.createOrder.mockResolvedValue({ externalId: 'toast-order', state: 'OPEN', totalMinor: 901, currency: 'USD' })
    await expect(sendOrderPos(actor, 'job')).rejects.toMatchObject({ code: 'provider_total_mismatch' })
    expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'tenant', 'job', 'lease', { errorCode: 'provider_total_mismatch' })
  })
  it.each(['clover', 'simphony', 'par'] as const)('blocks an uncertain %s attempt and never creates a second order to reconcile it', async provider => {
    const cloverConnection = { ...connection, provider }
    const payload = { reference: 'order', totalMinor: 900, currency: 'USD' }
    mocks.jobProvider.mockResolvedValue(provider)
    mocks.claim.mockResolvedValue({ claimed: true, connection: cloverConnection, payload, leaseToken: 'lease' })
    mocks.adapter.createOrder.mockRejectedValue(new Error('network failed after acceptance'))
    await expect(sendOrderPos(actor, 'job')).rejects.toMatchObject({ code: 'delivery_unavailable' })
    expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'tenant', 'job', 'lease', { errorCode: 'delivery_unavailable', blocked: true })
    mocks.reconciliation.mockResolvedValue({ connection: cloverConnection, payload })
    const result = { externalId: 'clover-order', state: 'OPEN', totalMinor: 900, currency: 'USD' }
    mocks.adapter.reconcileOrder.mockResolvedValue(result)
    await reconcileOrderPos(actor, 'job', 'clover-order')
    expect(mocks.adapter.reconcileOrder).toHaveBeenCalledWith('clover-order', payload)
    expect(mocks.adapter.createOrder).toHaveBeenCalledTimes(1)
    expect(mocks.completeReconciliation).toHaveBeenCalledWith(expect.anything(), actor, 'job', 4, result, provider)
    expect(mocks.reconciliation).toHaveBeenCalledWith(expect.anything(), actor, 'job', false, provider)
    expect(mocks.decrypt).toHaveBeenLastCalledWith('sealed', 'tenant', provider)
  })
  it('does not apply Clover reconciliation to a different provider or persist unverified receipts', async () => {
    await expect(reconcileOrderPos(actor, 'job', 'clover-order')).rejects.toMatchObject({ code: 'reconciliation_unavailable' })
    expect(mocks.reconciliation).not.toHaveBeenCalled()
    mocks.jobProvider.mockResolvedValue('clover')
    mocks.reconciliation.mockResolvedValue({ connection: { ...connection, provider: 'clover' }, payload: {} })
    mocks.adapter.reconcileOrder.mockRejectedValue(new Error('receipt mismatch'))
    await expect(reconcileOrderPos(actor, 'job', 'wrong-order')).rejects.toThrow('receipt mismatch')
    expect(mocks.completeReconciliation).not.toHaveBeenCalled()
    expect(mocks.adapter.createOrder).not.toHaveBeenCalled()
  })
})
