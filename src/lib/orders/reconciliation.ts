import { toStripeAmount } from './payment-money'

export interface ReconciliationOrder {
  id: string
  tenant_id: string
  status: string
  total: string
  currency: string | null
  payment_intent_id: string
  payment_confirmed_at: string | null
}

export interface ReconciliationIntent {
  id: string
  status: string
  amount_received: number
  currency: string
  metadata: { order_id?: string; tenant_id?: string }
}

export function reconcileOrder(order: ReconciliationOrder, intent: ReconciliationIntent) {
  if (intent.id !== order.payment_intent_id || intent.metadata.order_id !== order.id
    || (intent.metadata.tenant_id && intent.metadata.tenant_id !== order.tenant_id)) return 'identity_mismatch'
  const confirmed = order.status === 'paid' || Boolean(order.payment_confirmed_at)
  if (intent.status !== 'succeeded') return confirmed ? 'confirmed_without_succeeded_intent' : null
  if (!order.currency) return 'currency_unverified'
  const currency = order.currency.toLowerCase()
  if (intent.currency.toLowerCase() !== currency) return 'currency_mismatch'
  const expected = toStripeAmount(Number(order.total), currency)
  if (!Number.isSafeInteger(expected) || expected <= 0) return 'order_amount_unverified'
  if (intent.amount_received !== expected) return 'amount_mismatch'
  if (order.status === 'cancelled') return 'charged_cancelled_order'
  if (!confirmed) return 'succeeded_without_local_confirmation'
  return null
}
