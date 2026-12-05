export const dynamic = 'force-dynamic'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { getEffectiveTenant } from '@/lib/get-effective-tenant'
import { getTenantCapabilities } from '@/lib/tenant-plan'
import OrdersClient from './OrdersClient'
import { OrderDataError, ordersDataOwned } from '@/lib/data/orders'
import { readLegacyKdsOrders, readOwnedOrdersKdsPage } from '@/lib/data/orders-runtime'
import { schedulingTimeZone } from '@/lib/orders/scheduled-orders'
import { restaurantPosLocale } from '@/lib/orders/pos-locale'

export default async function OrdersPage() {
  const effective = (await getEffectiveTenant())!
  const { tenantId } = effective
  if (effective.role === 'customer') redirect('/dashboard')

  if (ordersDataOwned()) {
    const data = await readOwnedOrdersKdsPage({ tenantId, role: effective.role })
    if (!data.capabilities.kds) redirect('/dashboard')
    return <OrdersClient key={tenantId} initialOrders={data.orders} initialLoadError={data.ordersError} tenantId={tenantId} amberThreshold={data.amberThreshold}
      redThreshold={data.redThreshold} locations={data.locations} currency={data.currency} locale={data.locale} timeZone={data.timeZone} restaurantName={data.restaurantName} canExportContacts={effective.role !== 'store-staff'} />
  }

  const supabase = await createClient()

  // The sidebar already hides Orders on a plan without them; this covers a typed URL.
  const capabilities = await getTenantCapabilities(tenantId)
  if (!capabilities.kds) redirect('/dashboard')

  const [{ orders, ordersError }, { data: settings }, { data: locations }, { data: tenantRow }] = await Promise.all([
    readLegacyKdsOrders(supabase, tenantId)
      .then(orders => ({ orders, ordersError: null }))
      .catch(error => {
        if (!(error instanceof OrderDataError) || error.status !== 503) throw error
        return { orders: [], ordersError: error.message }
      }),
    supabase
      .from('tenant_settings')
      .select('amber_threshold_minutes, red_threshold_minutes, currency, country, region')
      .eq('tenant_id', tenantId)
      .single(),
    supabase
      .from('locations')
      .select('id, name, slug')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('created_at', { ascending: true }),
    supabase.from('tenants').select('name').eq('id', tenantId).maybeSingle(),
  ])

  return (
    <OrdersClient
      key={tenantId}
      initialOrders={orders}
      initialLoadError={ordersError}
      tenantId={tenantId}
      amberThreshold={settings?.amber_threshold_minutes ?? 10}
      redThreshold={settings?.red_threshold_minutes ?? 20}
      locations={locations ?? []}
      currency={settings?.currency ?? 'USD'}
      locale={restaurantPosLocale(settings?.country, settings?.currency)}
      restaurantName={tenantRow?.name ?? null}
      canExportContacts={effective.role !== 'store-staff'}
      timeZone={schedulingTimeZone({ country: settings?.country, region: settings?.region, currency: settings?.currency })}
    />
  )
}
