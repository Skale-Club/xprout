import { BRAND_PRIMARY } from '@/lib/brand'
export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'
import { ownedAuthSelected } from '@/lib/auth/owned-principal'
import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import { waiterAccess } from '@/lib/auth/waiter-access'
import { readOwnedWaiter } from '@/lib/data/owned-waiter-runtime'
import { readOwnedTenantCapabilities } from '@/lib/data/tenant-plan-runtime'
import { cashRegisterLocations } from '@/lib/data/pos-cash-runtime'
import { terminalRegisterLocationIds } from '@/lib/data/pos-terminal-runtime'
import { pixRegisterLocationIds } from '@/lib/data/pos-pix-runtime'
import { restaurantPosLocale } from '@/lib/orders/pos-locale'
import { isUsTerminalMarket } from '@/lib/orders/pos-terminal-config'
import { isBrazilPixMarket } from '@/lib/orders/pos-pix-config'
import { sharedCheckLocationIds } from '@/lib/orders/pos-pilot-locations'
import type { ServiceSettings } from '@/lib/service-modes'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/server'
import WaiterPage from './WaiterPage'
import { getTenantCapabilities } from '@/lib/tenant-plan'
import type { GroupWithOptions } from '@/app/(admin)/menu/products/[id]/page'
import type { ProductIngredientWithIngredient } from '@/types/database'

interface Props {
  params: Promise<{ slug: string }>
}

export default async function WaiterServerPage({ params }: Props) {
  const { slug } = await params

  // Native mode: the session is the owned one (xm_identity); Supabase is not consulted,
  // otherwise staff signed in natively would be sent away from the waiter screen.
  const owned = ownedAuthSelected()
  let actorId: string
  let actor: { role: unknown; tenantId: string | null } | null = null
  if (owned) {
    const principal = await getOwnedPrincipal()
    if (!principal || principal.mustChangePassword) redirect(`/${slug}`)
    actorId = principal.userId
    actor = { role: principal.role, tenantId: principal.tenantId }
  } else {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect(`/${slug}`)
    actorId = user.id
    const { data: profile } = await supabase
      .from('profiles')
      .select('tenant_id, role')
      .eq('id', user.id)
      .single()
    actor = profile ? { role: profile.role, tenantId: profile.tenant_id } : null
  }

  if (owned) {
    // Native mode: tenant, tables and menu come from the owned database, never the stale Supabase copy.
    const data = await readOwnedWaiter(slug)
    if (!data || !waiterAccess(actor, data.tenant.id)) redirect(`/${slug}`)
    const settings = data.settings as ServiceSettings | null
    const capabilities = await readOwnedTenantCapabilities(data.tenant.id, settings)
    if (!capabilities.waiterOrdering) redirect(`/${slug}`)
    const group = <T extends { product_id: string }>(rows: T[]) => rows.reduce<Record<string, T[]>>((acc, row) => { (acc[row.product_id] ??= []).push(row); return acc }, {})
    const colors = data.settings as { currency?: string; primary_color?: string; country?: string } | null
    const terminalLocationIds = isUsTerminalMarket(colors?.country, colors?.currency) ? await terminalRegisterLocationIds(data.tenant.id) : []
    const pixLocationIds = isBrazilPixMarket(colors?.country, colors?.currency) ? await pixRegisterLocationIds(data.tenant.id) : []
    return (
      <WaiterPage
        key={`${actorId}:${data.tenant.id}`}
        actorId={actorId}
        slug={slug}
        tenantId={data.tenant.id}
        tenantName={data.tenant.name}
        tables={data.tables as never[]}
        categories={data.categories as never[]}
        products={data.products as never[]}
        optionGroupsByProductId={group(data.groups) as unknown as Record<string, GroupWithOptions[]>}
        productIngredientsByProductId={capabilities.ingredientCustomization ? group(data.ingredients) as unknown as Record<string, ProductIngredientWithIngredient[]> : {}}
        capabilities={capabilities}
        activeOrders={data.activeOrders as never[] | null}
        locations={data.locations as never[]}
        counterLocationIds={cashRegisterLocations(data.tenant.id)}
        terminalLocationIds={terminalLocationIds}
        pixLocationIds={pixLocationIds}
        sharedCheckLocationIds={sharedCheckLocationIds(data.tenant.id).filter(id => cashRegisterLocations(data.tenant.id).includes(id))}
        currency={colors?.currency ?? 'USD'}
        locale={restaurantPosLocale(colors?.country, colors?.currency)}
        primaryColor={colors?.primary_color ?? BRAND_PRIMARY}
      />
    )
  }

  const service = createServiceClient()
  const { data: tenant } = await service
    .from('tenants')
    .select('id, name, slug, tenant_settings(*)')
    .eq('slug', slug)
    .eq('is_active', true)
    .single()

  if (!tenant) redirect(`/${slug}`)

  if (!waiterAccess(actor, tenant.id)) {
    redirect(`/${slug}`)
  }

  const settings = tenant.tenant_settings as any
  // The plan must include waiter ordering and the restaurant must have it on
  // (service-modes.ts) — the same rule the orders API applies.
  const capabilities = await getTenantCapabilities(tenant.id, settings, service)
  if (!capabilities.waiterOrdering) {
    redirect(`/${slug}`)
  }

  // Fetch tables
  const { data: tables } = await service
    .from('restaurant_tables')
    .select('*')
    .eq('tenant_id', tenant.id)
    .eq('is_active', true)
    .order('position')

  // The menu staff order from: the default one, else the first active menu
  // (same fallback as the public menu page).
  const { data: defaultMenu } = await service
    .from('menus')
    .select('*')
    .eq('tenant_id', tenant.id)
    .eq('is_active', true)
    .eq('is_default', true)
    .maybeSingle()
  const menu = defaultMenu ?? (await service
    .from('menus')
    .select('*')
    .eq('tenant_id', tenant.id)
    .eq('is_active', true)
    .order('position')
    .limit(1)
    .maybeSingle()).data

  const menuId = menu?.id ?? null
  const [{ data: categories }, { data: products }] = await Promise.all([
    menuId
      ? service.from('categories').select('*').eq('menu_id', menuId).eq('is_active', true).order('position')
      : Promise.resolve({ data: [] }),
    menuId
      ? service.from('products').select('*').eq('menu_id', menuId).eq('is_available', true).order('position')
      : Promise.resolve({ data: [] }),
  ])

  // Fetch option groups for each product
  const productIds = (products ?? []).map((p: any) => p.id)
  // Sizes and add-ons are chosen in the same dish sheet guests use, and the
  // orders API prices them from these ids (option-pricing.ts).
  const optionGroupsByProductId: Record<string, GroupWithOptions[]> = {}
  if (productIds.length > 0) {
    const { data: rawGroups } = await service
      .from('product_option_groups')
      .select('*, options:product_options(*)')
      .in('product_id', productIds)
      .order('position')
      .order('position', { referencedTable: 'product_options' })
    for (const g of rawGroups ?? []) {
      if (!optionGroupsByProductId[g.product_id]) optionGroupsByProductId[g.product_id] = []
      optionGroupsByProductId[g.product_id].push({
        ...g,
        options: ((g.options ?? []) as GroupWithOptions['options']).filter(o => o.is_available),
      })
    }
  }

  const productIngredientsByProductId: Record<string, ProductIngredientWithIngredient[]> = {}
  if (capabilities.ingredientCustomization && productIds.length > 0) {
    const { data: rawPIs } = await service
      .from('product_ingredients')
      .select('*, ingredient:ingredients(*)')
      .in('product_id', productIds)
      .order('position')
    for (const pi of rawPIs ?? []) {
      if (!productIngredientsByProductId[pi.product_id]) productIngredientsByProductId[pi.product_id] = []
      productIngredientsByProductId[pi.product_id].push(pi as ProductIngredientWithIngredient)
    }
  }

  // Fetch pending/preparing/ready orders for status indicators
  const { data: activeOrders, error: activeOrdersError } = await service
    .from('orders')
    .select('id, table_id, table_name, location_id, status')
    .eq('tenant_id', tenant.id)
    .in('status', ['pending', 'paid', 'preparing', 'ready'])
    .not('table_name', 'is', null)
  const { data: locations, error: locationsError } = await service
    .from('locations')
    .select('id, name')
    .eq('tenant_id', tenant.id)
    .eq('is_active', true)
    .order('name')

  const currency = settings?.currency ?? 'USD'
  const primaryColor = settings?.primary_color ?? BRAND_PRIMARY

  return (
    <WaiterPage
      key={`${actorId}:${tenant.id}`}
      actorId={actorId}
      slug={slug}
      tenantId={tenant.id}
      tenantName={tenant.name}
      tables={(tables ?? []) as any[]}
      categories={(categories ?? []) as any[]}
      products={(products ?? []) as any[]}
      optionGroupsByProductId={optionGroupsByProductId}
      productIngredientsByProductId={productIngredientsByProductId}
      capabilities={capabilities}
      activeOrders={activeOrdersError || !activeOrders || activeOrders.length >= 1000 ? null : activeOrders}
      locations={locationsError ? null : locations ?? []}
      currency={currency}
      primaryColor={primaryColor}
    />
  )
}
