import type { AdminMenuQuery } from './admin-menus'
import { orderPaymentEvidenceColumns } from './orders'

export async function readWaiterTableOrders(query: AdminMenuQuery, tenantId: string) {
  const hasChecks = (await orderPaymentEvidenceColumns(query)).includes('pos_table_check_id')
  const table = hasChecks ? 'coalesce(c.table_id,o.table_id) AS table_id,coalesce(c.table_name,o.table_name) AS table_name' : 'o.table_id,o.table_name'
  const checks = hasChecks ? 'LEFT JOIN public.pos_table_checks c ON c.id=o.pos_table_check_id AND c.tenant_id=o.tenant_id AND c.location_id=o.location_id' : ''
  const result = await query(`SELECT o.id,${table},o.location_id,o.status FROM public.orders o ${checks} WHERE o.tenant_id=$1
    AND o.status IN ('pending','paid','preparing','ready') AND o.table_name IS NOT NULL LIMIT 1001`, [tenantId])
  return result.rows.length > 1000 ? null : result.rows
}

/**
 * Everything the waiter screen reads, from the owned database. One tenant by
 * slug; bounded lists. No Supabase client: the legacy copy is stale.
 */
export async function readOwnedWaiterData(query: AdminMenuQuery, slug: string) {
  const tenants = await query(`SELECT t.id,t.name,t.slug,to_jsonb(s) AS settings FROM public.tenants t
    LEFT JOIN public.tenant_settings s ON s.tenant_id=t.id WHERE t.slug=$1 AND t.is_active LIMIT 2`, [slug])
  if (tenants.rows.length !== 1) return null
  const tenant = tenants.rows[0] as { id: string; name: string; slug: string; settings: Record<string, unknown> | null }
  const tables = await query(`SELECT to_jsonb(r) AS row FROM public.restaurant_tables r WHERE r.tenant_id=$1 AND r.is_active ORDER BY r.position,r.id LIMIT 1001`, [tenant.id])
  const locations = await query('SELECT id,name FROM public.locations WHERE tenant_id=$1 AND is_active ORDER BY name,id', [tenant.id])
  // Default menu, else the first active one (same fallback as the public menu).
  const menus = await query(`SELECT id FROM public.menus WHERE tenant_id=$1 AND is_active ORDER BY is_default DESC,position,id LIMIT 1`, [tenant.id])
  const menuId = (menus.rows[0]?.id as string | undefined) ?? null
  const categories = menuId ? await query(`SELECT to_jsonb(c) AS row FROM public.categories c WHERE c.menu_id=$1 AND c.tenant_id=$2 AND c.is_active ORDER BY c.position,c.id LIMIT 1001`, [menuId, tenant.id]) : { rows: [] }
  const products = menuId ? await query(`SELECT to_jsonb(p) AS row FROM public.products p WHERE p.menu_id=$1 AND p.tenant_id=$2 AND p.is_available ORDER BY p.position,p.id LIMIT 2001`, [menuId, tenant.id]) : { rows: [] }
  const productIds = products.rows.map(r => (r.row as { id: string }).id)
  const groups = productIds.length ? await query(`SELECT to_jsonb(g) || jsonb_build_object('options',coalesce((
      SELECT jsonb_agg(to_jsonb(o) ORDER BY o.position,o.id) FROM public.product_options o WHERE o.group_id=g.id AND o.is_available),'[]'::jsonb)) AS row
    FROM public.product_option_groups g WHERE g.product_id=ANY($1::uuid[]) ORDER BY g.position,g.id LIMIT 5001`, [productIds]) : { rows: [] }
  const ingredients = productIds.length ? await query(`SELECT to_jsonb(pi) || jsonb_build_object('ingredient',to_jsonb(i)) AS row
    FROM public.product_ingredients pi JOIN public.ingredients i ON i.id=pi.ingredient_id
    WHERE pi.product_id=ANY($1::uuid[]) ORDER BY pi.position LIMIT 10001`, [productIds]) : { rows: [] }
  const activeOrders = await readWaiterTableOrders(query, tenant.id)
  return {
    tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug }, settings: tenant.settings,
    tables: tables.rows.map(r => r.row), categories: categories.rows.map(r => r.row), products: products.rows.map(r => r.row),
    groups: groups.rows.map(r => r.row as { product_id: string }), ingredients: ingredients.rows.map(r => r.row as { product_id: string }),
    activeOrders,
    locations: locations.rows,
  }
}
