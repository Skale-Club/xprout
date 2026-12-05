import type { PixAttempt, PixAttemptStep } from '../data/pos-pix-attempts'
import { PixSandboxError, type createPixSandbox } from './pos-pix-sandbox'

export type PixCheckoutCommand = { orderId: string; action: 'start' | 'refresh' | 'cancel' }
type Gateway = ReturnType<typeof createPixSandbox>
type Charge = Awaited<ReturnType<Gateway['create']>>
type PixStore = {
  read(): Promise<PixAttempt | null>
  transition(step: PixAttemptStep): Promise<PixAttempt>
}

export async function advancePixCheckout(command: PixCheckoutCommand, store: PixStore, gateway: Gateway) {
  let attempt = await store.read()
  if (!attempt) return { found: false as const }

  async function reconcile(current: PixAttempt, charge: Charge) {
    if (current.state !== 'pending') return
    if (current.chargeId !== charge.chargeId || current.payload !== charge.payload || current.expiresAt !== charge.expiresAt) {
      throw new PixSandboxError('reconciliation_required')
    }
    if (charge.state === 'paid' && charge.paidAt) await store.transition({ kind: 'paid', chargeId: charge.chargeId, paidAt: charge.paidAt })
    if (charge.state === 'expired') await store.transition({ kind: 'expire', chargeId: charge.chargeId })
    if (charge.state === 'canceled') await store.transition({ kind: 'provider_cancel', chargeId: charge.chargeId })
  }

  try {
    if (command.action === 'cancel') {
      if (attempt.state === 'reserved') await store.transition({ kind: 'cancel_reserved' })
      return { found: true as const }
    }

    const scope = { orderId: attempt.orderId, amountMinor: attempt.amountMinor }
    if (command.action === 'start' && attempt.state === 'reserved') attempt = await store.transition({ kind: 'start' })
    if (command.action === 'start' && attempt.state === 'creating') {
      const charge = await gateway.create(scope)
      const attached = await store.transition({ kind: 'attach', chargeId: charge.chargeId, payload: charge.payload, expiresAt: charge.expiresAt })
      await reconcile(attached, charge)
    } else if (attempt.state === 'pending' && attempt.chargeId) {
      await reconcile(attempt, await gateway.status(scope, attempt.chargeId))
    }
    return { found: true as const }
  } catch (error) {
    if (error instanceof PixSandboxError) return { found: true as const, warning: error.code }
    throw error
  }
}
