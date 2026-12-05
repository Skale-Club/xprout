import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { OwnedOrderRepository, ordersDataOwned, type OrderQuery } from '@/lib/data/orders'
import { readLegacyKdsOrders } from '@/lib/data/orders-runtime'
import { KDS_WORK_LIMIT_MESSAGE, KDS_WORK_LIMIT, KDS_WORK_STATUSES } from '@/lib/orders/kds-order-list'

const tenantId = 'e7b7f160-0000-4000-8000-000000000001'
const context = { tenantId, role: 'store-staff' as const }
const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()

function fixtureQuery(overrides: { active?: boolean; features?: string[]; settings?: boolean } = {}) {
  const order = { id: 'order-1', tenant_id: tenantId, status: 'pending', created_at: cutoff, total: 12.5,
    order_items: [{ id: 'item-1', order_id: 'order-1', product_name: 'Soup', quantity: 1, unit_price: 12.5 }] }
  const query = vi.fn<OrderQuery>(async (text, values) => {
    if (text.includes('FROM public.tenants t LEFT JOIN public.tenant_settings')) return { rows: [{ row: {
      id: tenantId, is_active: overrides.active ?? true, tenant_settings: overrides.settings === false ? null : {
        amber_threshold_minutes: 7, red_threshold_minutes: 16, currency: 'BRL', orders_enabled: true,
        table_management_enabled: true, direct_orders_enabled: false,
      },
    } }] }
    if (text.includes('FROM public.tenant_subscriptions')) return { rows: overrides.features === null ? [] : [{ features: overrides.features ?? ['orders'] }] }
    if (text.includes('information_schema.columns')) return { rows: [{ ready: false }] }
    if (text.includes('FROM public.orders o')) return { rows: [{ row: order }] }
    if (text.includes('FROM public.locations l')) return { rows: [{ row: { id: 'location-1', name: 'Downtown', slug: 'downtown' } }] }
    throw new Error(`Unexpected query: ${text}`)
  })
  return { query, order }
}

describe('owned KDS SSR bootstrap', () => {
  it('uses the owned flag and returns scoped orders/items, SQL capabilities, settings and active locations', async () => {
    expect(ordersDataOwned({ OWNED_ORDER_DATA_ENABLED: 'true' })).toBe(true)
    expect(ordersDataOwned({ OWNED_ORDER_DATA_ENABLED: 'false' })).toBe(false)
    const { query } = fixtureQuery()
    const result = await new OwnedOrderRepository(query, tenantId).kdsBootstrap(context, cutoff)
    expect(result.capabilities.kds).toBe(true)
    expect(result.capabilities.tables).toBe(true)
    expect(result.orders[0].order_items[0].product_name).toBe('Soup')
    expect(result.locations).toEqual([{ id: 'location-1', name: 'Downtown', slug: 'downtown' }])
    expect(result.amberThreshold).toBe(7)
    expect(result.redThreshold).toBe(16)
    expect(result.currency).toBe('BRL')
    const orderRead = query.mock.calls.find(([text]) => text.includes('FROM public.orders o'))!
    expect(orderRead[0]).toContain('o.tenant_id=$1 AND o.status=ANY($3::text[])')
    expect(orderRead[0]).toContain('o.tenant_id=$1 AND o.created_at >= $2::timestamptz')
    expect(orderRead[1]).toEqual([tenantId, cutoff, KDS_WORK_STATUSES])
    expect(query.mock.calls.some(([text]) => text.includes('order_items oi') && text.includes('jsonb_agg'))).toBe(true)
    expect(query.mock.calls.find(([text]) => text.includes('FROM public.locations l'))![0]).toContain('l.tenant_id=$1 AND l.is_active=true ORDER BY l.created_at ASC')
  })

  it('uses safe defaults and never loads orders for an inactive tenant', async () => {
    const { query } = fixtureQuery({ active: false })
    await expect(new OwnedOrderRepository(query, tenantId).kdsBootstrap(context, cutoff)).rejects.toMatchObject({ status: 404 })
    expect(query.mock.calls.some(([text]) => text.includes('FROM public.orders o'))).toBe(false)
  })

  it('fails the KDS capability closed when the tenant has no live orders feature', async () => {
    const { query } = fixtureQuery({ features: [], settings: false })
    const result = await new OwnedOrderRepository(query, tenantId).kdsBootstrap(context, cutoff)
    expect(result.capabilities.kds).toBe(false)
    expect(result.amberThreshold).toBe(10)
    expect(result.redThreshold).toBe(20)
    expect(result.currency).toBe('USD')
    expect(query.mock.calls.some(([text]) => text.includes('FROM public.orders o'))).toBe(false)
  })

  it('reports a native overflow on both poll and page instead of returning an incomplete queue', async () => {
    const { query } = fixtureQuery()
    const fixture = query.getMockImplementation()!
    query.mockImplementation((text, values) => text.includes('FROM public.orders o')
      ? Promise.resolve({ rows: [{ row: null, exceeded: true }] }) : fixture(text, values))
    const repository = new OwnedOrderRepository(query, tenantId)
    await expect(repository.list(context, cutoff)).rejects.toMatchObject({ status: 503, message: KDS_WORK_LIMIT_MESSAGE })
    await expect(repository.kdsBootstrap(context, cutoff)).resolves.toMatchObject({ orders: [], ordersError: KDS_WORK_LIMIT_MESSAGE })
  })
})

const fixtureOrder = (index: number, status: string, created_at: string) => ({
  id: `01234567-1234-4000-8000-${String(index).padStart(12, '0')}`,
  tenant_id: tenantId, status, created_at, order_items: [],
})

function legacyFixture(workSize: number) {
  const work = Array.from({ length: workSize }, (_, index) => ({
    ...fixtureOrder(index, index ? 'preparing' : 'paid', '2020-01-01T00:00:00Z'),
    scheduled_for: index ? null : '2030-01-01T00:00:00Z',
  }))
  const recent = Array.from({ length: 501 }, (_, index) => fixtureOrder(KDS_WORK_LIMIT + index + 1, 'done', cutoff))
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const params = new URL(String(input)).searchParams
    expect(params.get('tenant_id')).toBe(`eq.${tenantId}`)
    expect(params.get('select')).toBe('*,order_items(*)')
    if (params.has('created_at')) {
      expect(params.get('created_at')).toBe(`gte.${cutoff}`)
      expect(params.get('order')).toBe('created_at.desc,id.desc')
      expect(params.get('or')).toContain('status.not.in.(pending,paid,preparing,ready,out_for_delivery)')
      return Response.json([...recent].reverse().slice(0, Number(params.get('limit'))))
    }
    expect(params.get('status')).toBe('in.(pending,paid,preparing,ready,out_for_delivery)')
    expect(params.get('order')).toBe('id.asc')
    const after = params.get('id')?.slice(3) ?? ''
    return Response.json(work.filter(order => order.id > after).slice(0, 275))
  })
  const client = createClient('http://localhost:54321', 'test-key', { global: { fetch }, auth: { persistSession: false } })
  return { client, fetch, recent, work }
}

describe('legacy kitchen order listing', () => {
  it('reads old scheduled work past a short PostgREST page and independently bounds recent history', async () => {
    const { client, fetch, recent, work } = legacyFixture(501)
    const result = await readLegacyKdsOrders(client, tenantId, cutoff)
    expect(result).toHaveLength(1001)
    expect(result[0]).toEqual(recent[500])
    expect(result).not.toContainEqual(recent[0])
    expect(result.at(-1)).toEqual(work[0])
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('fails explicitly when outstanding work exceeds its maximum', async () => {
    const { client } = legacyFixture(KDS_WORK_LIMIT + 1)
    await expect(readLegacyKdsOrders(client, tenantId, cutoff)).rejects.toMatchObject({ status: 503, message: KDS_WORK_LIMIT_MESSAGE })
  })
})
