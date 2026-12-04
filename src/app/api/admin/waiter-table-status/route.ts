import { NextResponse } from 'next/server'
import { ownedAuthSelected } from '@/lib/auth/owned-principal'
import { findOwnedWaiterOrderAttempt, readOwnedWaiterTableOrders } from '@/lib/data/owned-waiter-runtime'
import { readOwnedTenantCapabilities } from '@/lib/data/tenant-plan-runtime'
import { getEffectiveTenant } from '@/lib/get-effective-tenant'
import { withApi } from '@/lib/observability/with-api'
import { parseIdempotencyKey } from '@/lib/orders/order-input'
import { createServiceClient } from '@/lib/supabase/server'
import { getTenantCapabilities } from '@/lib/tenant-plan'

async function tableStatus(request: Request) {
  const effective = await getEffectiveTenant()
  if (!effective) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const params = new URL(request.url).searchParams
  if (params.get('tenant') !== effective.tenantId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const unavailable = () => NextResponse.json({ error: 'Table status is unavailable' }, { status: 503 })
  const forbidden = () => NextResponse.json({ error: 'Waiter ordering is disabled' }, { status: 403 })
  const attempt = parseIdempotencyKey(params.get('attempt'))
  if (!attempt && params.has('attempt')) return NextResponse.json({ error: 'Invalid order attempt' }, { status: 400 })
  if (ownedAuthSelected()) {
    if (!(await readOwnedTenantCapabilities(effective.tenantId)).waiterOrdering) return forbidden()
    if (attempt) return NextResponse.json({ order: await findOwnedWaiterOrderAttempt(effective.tenantId, attempt) })
    const orders = await readOwnedWaiterTableOrders(effective.tenantId)
    return orders ? NextResponse.json({ orders }) : unavailable()
  }

  const service = await createServiceClient()
  if (!(await getTenantCapabilities(effective.tenantId, undefined, service)).waiterOrdering) return forbidden()
  if (attempt) {
    const { data: order, error } = await service.from('orders').select('id,status')
      .eq('tenant_id', effective.tenantId).eq('idempotency_key', attempt).maybeSingle()
    return error ? unavailable() : NextResponse.json({ order })
  }
  const { data: orders, error } = await service
    .from('orders')
    .select('id, table_id, table_name, location_id, status')
    .eq('tenant_id', effective.tenantId)
    .in('status', ['pending', 'paid', 'preparing', 'ready'])
    .not('table_name', 'is', null)
  return error || !orders || orders.length >= 1000 ? unavailable() : NextResponse.json({ orders })
}

export const GET = withApi('GET /api/admin/waiter-table-status', tableStatus)
