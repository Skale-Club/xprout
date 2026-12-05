import { describe, expect, it } from 'vitest'
import { reconcileOrder, type ReconciliationIntent, type ReconciliationOrder } from '@/lib/orders/reconciliation'

const order: ReconciliationOrder = {
  id: 'order', tenant_id: 'tenant', status: 'preparing', total: '12.50', currency: 'USD',
  payment_intent_id: 'pi_fixture', payment_confirmed_at: null,
}
const intent: ReconciliationIntent = {
  id: 'pi_fixture', status: 'succeeded', amount_received: 1250, currency: 'usd',
  metadata: { order_id: 'order', tenant_id: 'tenant' },
}

describe('read-only payment reconciliation', () => {
  it('uses explicit confirmation even after preparation starts', () => {
    expect(reconcileOrder(order, intent)).toBe('succeeded_without_local_confirmation')
    expect(reconcileOrder({ ...order, payment_confirmed_at: '2026-12-04T12:00:00Z' }, intent)).toBeNull()
    expect(reconcileOrder({ ...order, status: 'paid' }, { ...intent, status: 'processing' })).toBe('confirmed_without_succeeded_intent')
  })

  it('detects provider identity, currency, amount and cancellation exceptions', () => {
    expect(reconcileOrder(order, { ...intent, metadata: { ...intent.metadata, tenant_id: 'other' } })).toBe('identity_mismatch')
    expect(reconcileOrder({ ...order, currency: null }, intent)).toBe('currency_unverified')
    expect(reconcileOrder(order, { ...intent, currency: 'cad' })).toBe('currency_mismatch')
    expect(reconcileOrder(order, { ...intent, amount_received: 1000 })).toBe('amount_mismatch')
    expect(reconcileOrder({ ...order, status: 'cancelled' }, intent)).toBe('charged_cancelled_order')
    expect(reconcileOrder({ ...order, status: 'paid', currency: 'JPY', total: '1250' }, { ...intent, currency: 'jpy' })).toBeNull()
  })
})
