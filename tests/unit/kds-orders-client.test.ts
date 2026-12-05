import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import OrdersClient, { getKitchenOrderActions, matchesKitchenOrderFilter } from '@/app/(admin)/orders/OrdersClient'
import type { Order, OrderItem } from '@/types/database'

const checkout = (status: Order['status'], order_type: Order['order_type'] = 'dine_in') => ({ status, order_type })

function renderOrders(initialOrders: (Order & { order_items: OrderItem[] })[], initialLoadError?: string) {
  return renderToStaticMarkup(createElement(OrdersClient, {
    initialOrders, initialLoadError, tenantId: 'tenant', amberThreshold: 10, redThreshold: 20,
  }))
}

function order(status: Order['status'], customer_name: string): Order & { order_items: OrderItem[] } {
  return {
    id: `order-${status}`, status, customer_name, tenant_id: 'tenant', customer_phone: '', total: 12,
    payment_intent_id: null, order_type: 'dine_in', delivery_address: null, location_id: null,
    tip_cents: 0, delivery_street: null, delivery_complement: null, delivery_zipcode: null,
    delivery_city: null, delivery_notes: null, delivery_zone_id: null, table_name: null,
    analytics_session_id: null, notes: null, created_at: '2026-12-04T18:00:00Z',
    updated_at: '2026-12-04T18:01:00Z', order_items: [],
  }
}

describe('kitchen display order queues and actions', () => {
  it.each(['pending', 'paid', 'preparing', 'ready', 'out_for_delivery'] as const)(
    'includes %s in the active queue', status => {
      expect(matchesKitchenOrderFilter(checkout(status), 'active')).toBe(true)
    },
  )

  it('includes newly paid orders in Pending and limits Ready to ready orders', () => {
    expect(matchesKitchenOrderFilter(checkout('paid'), 'pending')).toBe(true)
    expect(matchesKitchenOrderFilter(checkout('ready'), 'ready')).toBe(true)
    expect(matchesKitchenOrderFilter(checkout('out_for_delivery', 'delivery'), 'ready')).toBe(false)
  })

  it('uses the same fulfillment actions for cards and details', () => {
    expect(getKitchenOrderActions(checkout('paid'))).toEqual({ next: 'preparing', label: 'Start preparing', canCancel: true })
    expect(getKitchenOrderActions(checkout('ready', 'pickup'))).toEqual({ next: 'done', label: 'Complete', canCancel: true })
    expect(getKitchenOrderActions(checkout('ready', 'delivery'))).toEqual({ next: 'out_for_delivery', label: 'Out for delivery', canCancel: true })
    expect(getKitchenOrderActions(checkout('out_for_delivery', 'delivery'))).toEqual({ next: 'done', label: 'Mark delivered', canCancel: true })
  })

  it('lets the kitchen fulfill a captured Terminal sale without offering cancellation', () => {
    expect(getKitchenOrderActions({ ...checkout('paid', 'pickup'), pos_terminal_reserved: true }))
      .toEqual({ next: 'preparing', label: 'Start preparing', canCancel: false })
    expect(getKitchenOrderActions({ ...checkout('awaiting_payment', 'pickup'), pos_terminal_reserved: true })).toBeNull()
  })

  it('exposes fulfillment on a confirmed Pix sale and keeps it out of kitchen cancellation', () => {
    expect(getKitchenOrderActions({ ...checkout('paid', 'pickup'), pos_pix_reserved: true }))
      .toEqual({ next: 'preparing', label: 'Start preparing', canCancel: false })
    expect(getKitchenOrderActions({ ...checkout('awaiting_payment', 'pickup'), pos_pix_reserved: true })).toBeNull()
  })

  it.each(['awaiting_payment', 'payment_failed', 'done', 'cancelled'] as const)(
    'keeps %s out of the actionable queue', status => {
      expect(getKitchenOrderActions(checkout(status))).toBeNull()
      expect(matchesKitchenOrderFilter(checkout(status), 'active')).toBe(false)
      expect(matchesKitchenOrderFilter(checkout(status), 'pending')).toBe(false)
      expect(matchesKitchenOrderFilter(checkout(status), 'all')).toBe(status !== 'awaiting_payment')
    },
  )

  it('renders paid and ready orders on the default board without unpaid checkout attempts', () => {
    const html = renderOrders([
      order('paid', 'Paid guest'),
      order('ready', 'Ready guest'),
      order('awaiting_payment', 'Awaiting guest'),
      order('payment_failed', 'Failed guest'),
    ])
    expect(html).toContain('Paid guest')
    expect(html).toContain('Ready guest')
    expect(html).toContain('Start preparing')
    expect(html).toContain('Complete')
    expect(html).not.toContain('Awaiting guest')
    expect(html).not.toContain('Failed guest')
  })

  it('shows an initial sync failure without reporting a clear queue', () => {
    const html = renderOrders([], 'Could not load live orders.')
    expect(html).toContain('role="alert"')
    expect(html).toContain('Could not load live orders.')
    expect(html).not.toContain('Queue is clear')
  })
})
