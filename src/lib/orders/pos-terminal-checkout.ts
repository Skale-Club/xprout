import type { TerminalAttempt, TerminalAttemptStep } from '../data/pos-terminal-attempts'
import { TerminalSandboxError, type createStripeTerminalSandbox, type TerminalSandboxScope } from './pos-terminal-sandbox'

export type TerminalCheckoutCommand = {
  orderId: string
  action: 'start' | 'refresh' | 'retry' | 'cancel'
  generation: number
}

export type TerminalCheckoutWarning = 'provider_pending' | 'reconciliation_required' | 'reader_busy'

type Gateway = ReturnType<typeof createStripeTerminalSandbox>
type CheckoutStore = {
  read: () => Promise<TerminalAttempt | null>
  transition: (step: TerminalAttemptStep) => Promise<TerminalAttempt>
}

const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000

function inRetryWindow(timestamp: string | null, now: number) {
  return timestamp !== null && now - Date.parse(timestamp) < RETRY_WINDOW_MS
}

function providerScope(attempt: TerminalAttempt): TerminalSandboxScope {
  return { attemptId: attempt.orderId, locationId: attempt.stripeLocationId, readerId: attempt.readerId, amountMinor: attempt.amountMinor }
}

function providerWarning(error: TerminalSandboxError): TerminalCheckoutWarning {
  if (error.code === 'reader_busy') return 'reader_busy'
  if (error.code === 'provider_unavailable' || error.code === 'intent_not_ready') return 'provider_pending'
  return 'reconciliation_required'
}

/** Every transition commits before the next provider call. A stale browser generation cannot trigger another reader command. */
export async function advanceTerminalCheckout(command: TerminalCheckoutCommand, store: CheckoutStore, gateway: Gateway, now = Date.now()) {
  let attempt = await store.read()
  if (!attempt) return { found: false as const }
  if (attempt.generation !== command.generation) return { found: true as const }

  async function observe(current: TerminalAttempt): Promise<TerminalAttempt> {
    if (!current.providerIntentId || (current.state !== 'reader' && current.state !== 'declined')) return current
    const result = await gateway.status(providerScope(current), current.providerIntentId)
    const evidence = { intentId: current.providerIntentId, generation: current.generation }
    if (result.state === 'paid') return store.transition({ kind: 'paid', ...evidence })
    if (result.state === 'canceled') return store.transition({ kind: 'provider_canceled', ...evidence })
    if (result.state === 'declined' && current.state === 'reader' && current.submittedAt) {
      return store.transition({ kind: 'decline', ...evidence })
    }
    return current
  }

  try {
    switch (command.action) {
      case 'cancel':
        if (attempt.state === 'reserved') await store.transition({ kind: 'cancel_reserved', generation: attempt.generation })
        return { found: true as const }
      case 'refresh':
        await observe(attempt)
        return { found: true as const }
      case 'retry': {
        if (attempt.state !== 'declined' || !attempt.providerIntentId) return { found: true as const }
        const intentId = attempt.providerIntentId
        const intent = await gateway.status(providerScope(attempt), intentId)
        const evidence = { intentId, generation: attempt.generation }
        if (intent.state === 'paid') await store.transition({ kind: 'paid', ...evidence })
        else if (intent.state === 'canceled') await store.transition({ kind: 'provider_canceled', ...evidence })
        else if (intent.state === 'declined') attempt = await store.transition({ kind: 'retry', ...evidence })
        break
      }
      case 'start':
        if (attempt.state === 'reserved') attempt = await store.transition({ kind: 'start', generation: attempt.generation })
        if (attempt.state === 'starting') {
          if (!inRetryWindow(attempt.startedAt, now)) return { found: true as const, warning: 'reconciliation_required' as const }
          const { intentId } = await gateway.createIntent(providerScope(attempt))
          attempt = await store.transition({ kind: 'attach', generation: attempt.generation, intentId })
        }
        break
    }

    if (attempt.state === 'reader' && attempt.providerIntentId && !attempt.submittedAt) {
      const observation = await observe(attempt)
      if (observation.state !== 'reader' || observation.generation !== attempt.generation) return { found: true as const }
      if (!inRetryWindow(attempt.commandAt, now)) return { found: true as const, warning: 'reconciliation_required' as const }
      const intentId = attempt.providerIntentId
      await gateway.process(providerScope(attempt), intentId, attempt.generation)
      attempt = await store.transition({ kind: 'mark_submitted', generation: attempt.generation, intentId })
      await observe(attempt)
    }
    return { found: true as const }
  } catch (error) {
    if (error instanceof TerminalSandboxError) return { found: true as const, warning: providerWarning(error) }
    throw error
  }
}
