import type Stripe from 'stripe'
import { TERMINAL_MAX_MINOR, TERMINAL_MIN_MINOR } from './pos-terminal-config'

type TerminalSandboxStripe = Pick<Stripe, 'terminal' | 'paymentIntents'>
type TerminalReaderResponse = Awaited<ReturnType<TerminalSandboxStripe['terminal']['readers']['retrieve']>>

export type TerminalSandboxScope = {
  readerId: string
  locationId: string
  attemptId: string
  amountMinor: number
}

export type TerminalSandboxState = 'ready' | 'waiting' | 'declined' | 'canceled' | 'paid'

type TerminalSandboxErrorCode = 'invalid_scope' | 'reader_unverified' | 'reader_busy' | 'intent_unverified' | 'intent_not_ready' | 'provider_unavailable'

export class TerminalSandboxError extends Error {
  constructor(readonly code: TerminalSandboxErrorCode) {
    super(code)
    this.name = 'TerminalSandboxError'
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const INTENT_ID = /^pi_[A-Za-z0-9]{1,124}$/
const REQUEST_OPTIONS = Object.freeze({ timeout: 6000, maxNetworkRetries: 0 })

function validateScope(scope: TerminalSandboxScope) {
  if (typeof scope?.readerId !== 'string' || !/^tmr_[A-Za-z0-9]{1,124}$/.test(scope.readerId)
    || typeof scope.locationId !== 'string' || !/^tml_[A-Za-z0-9]{1,124}$/.test(scope.locationId)
    || typeof scope.attemptId !== 'string' || !UUID.test(scope.attemptId)
    || !Number.isSafeInteger(scope.amountMinor) || scope.amountMinor < TERMINAL_MIN_MINOR || scope.amountMinor > TERMINAL_MAX_MINOR) {
    throw new TerminalSandboxError('invalid_scope')
  }
  return { ...scope, attemptId: scope.attemptId.toLowerCase() }
}

function metadata(scope: TerminalSandboxScope) {
  return {
    xprout_terminal_attempt_id: scope.attemptId,
    xprout_terminal_reader_id: scope.readerId,
    xprout_terminal_location_id: scope.locationId,
  }
}

async function providerRequest<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request()
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'terminal_reader_busy') {
      throw new TerminalSandboxError('reader_busy')
    }
    throw new TerminalSandboxError('provider_unavailable')
  }
}

function verifyReader(reader: TerminalReaderResponse, scope: TerminalSandboxScope) {
  if (!reader || reader.deleted || reader.object !== 'terminal.reader' || reader.id !== scope.readerId
    || reader.livemode !== false || reader.device_type !== 'simulated_wisepos_e'
    || (typeof reader.location === 'string' ? reader.location : reader.location?.id) !== scope.locationId) {
    throw new TerminalSandboxError('reader_unverified')
  }
  return reader
}

function verifyIntent(intent: Stripe.PaymentIntent, scope: TerminalSandboxScope, expectedId?: string) {
  if (!intent || intent.object !== 'payment_intent' || !INTENT_ID.test(intent.id) || (expectedId && expectedId !== intent.id)
    || intent.livemode !== false || intent.currency !== 'usd' || intent.amount !== scope.amountMinor
    || intent.capture_method !== 'automatic' || !Array.isArray(intent.payment_method_types)
    || intent.payment_method_types.length !== 1 || intent.payment_method_types[0] !== 'card_present'
    || intent.metadata?.order_id !== undefined
    || Object.entries(metadata(scope)).some(([key, value]) => intent.metadata?.[key] !== value)) {
    throw new TerminalSandboxError('intent_unverified')
  }
  return intent
}

function actionIntentId(action: Stripe.Terminal.Reader['action']) {
  if (action?.type !== 'process_payment_intent') return undefined
  const intent = action.process_payment_intent?.payment_intent
  return typeof intent === 'string' ? intent : intent?.id
}

/** Only the coordinator may supply a linked intent and a durable command generation. */
export function createStripeTerminalSandbox(stripe: TerminalSandboxStripe) {
  async function getReader(scope: TerminalSandboxScope) {
    const reader = await providerRequest(() => stripe.terminal.readers.retrieve(scope.readerId, {}, REQUEST_OPTIONS))
    return verifyReader(reader, scope)
  }

  async function getIntent(scope: TerminalSandboxScope, intentId: string) {
    const intent = await providerRequest(() => stripe.paymentIntents.retrieve(intentId, {}, REQUEST_OPTIONS))
    return verifyIntent(intent, scope, intentId)
  }

  return {
    async createIntent(input: TerminalSandboxScope): Promise<{ intentId: string }> {
      const scope = validateScope(input)
      await getReader(scope)
      const created = await providerRequest(() => stripe.paymentIntents.create({
        amount: scope.amountMinor,
        currency: 'usd',
        capture_method: 'automatic',
        payment_method_types: ['card_present'],
        metadata: metadata(scope),
      }, { ...REQUEST_OPTIONS, idempotencyKey: `xprout-terminal-sandbox-intent-v1-${scope.attemptId}` }))
      return { intentId: verifyIntent(created, scope).id }
    },

    async process(input: TerminalSandboxScope, intentId: string, generation: number): Promise<{ state: 'submitted' }> {
      const scope = validateScope(input)
      if (typeof intentId !== 'string' || !INTENT_ID.test(intentId) || !Number.isSafeInteger(generation) || generation < 1) {
        throw new TerminalSandboxError('invalid_scope')
      }
      const reader = await getReader(scope)
      const intent = await getIntent(scope, intentId)
      if (intent.status !== 'requires_payment_method' || intent.amount_received !== 0) {
        throw new TerminalSandboxError('intent_not_ready')
      }
      const activeIntentId = actionIntentId(reader.action)
      if (reader.action && reader.action.status === 'in_progress') {
        if (activeIntentId !== intent.id) throw new TerminalSandboxError('reader_busy')
        return { state: 'submitted' }
      }
      if (reader.action?.status === 'succeeded' && activeIntentId === intent.id) return { state: 'submitted' }
      if (reader.action?.status === 'failed' && activeIntentId === intent.id && reader.action.failure_code !== 'card_declined') {
        throw new TerminalSandboxError('intent_not_ready')
      }

      const response = await providerRequest(() => stripe.terminal.readers.processPaymentIntent(scope.readerId, {
        payment_intent: intent.id,
        process_config: { skip_tipping: true },
      }, { ...REQUEST_OPTIONS, idempotencyKey: `xprout-terminal-sandbox-payment-v1-${scope.attemptId}-${generation}` }))
      const action = verifyReader(response, scope).action
      if (!action || actionIntentId(action) !== intent.id || !['in_progress', 'succeeded', 'failed'].includes(action.status)) {
        throw new TerminalSandboxError('reader_unverified')
      }
      return { state: 'submitted' }
    },

    // Ready describes the current intent. The coordinator retains its reservation until reconciliation.
    async status(input: TerminalSandboxScope, intentId: string): Promise<{ state: TerminalSandboxState }> {
      const scope = validateScope(input)
      if (typeof intentId !== 'string' || !INTENT_ID.test(intentId)) throw new TerminalSandboxError('invalid_scope')
      const intent = await getIntent(scope, intentId)
      if (intent.status === 'succeeded') {
        if (intent.amount_received !== scope.amountMinor) throw new TerminalSandboxError('intent_unverified')
        return { state: 'paid' }
      }
      if (intent.status === 'canceled') {
        if (intent.amount_received !== 0) throw new TerminalSandboxError('intent_unverified')
        return { state: 'canceled' }
      }
      if (intent.status !== 'requires_payment_method') return { state: 'waiting' }

      const reader = await getReader(scope)
      const action = actionIntentId(reader.action) === intent.id ? reader.action : null
      if (action?.status === 'in_progress' || action?.status === 'succeeded') return { state: 'waiting' }
      if (action?.status === 'failed') return { state: action.failure_code === 'card_declined' ? 'declined' : 'waiting' }
      return { state: intent.last_payment_error?.type === 'card_error' ? 'declined' : 'ready' }
    },
  }
}
