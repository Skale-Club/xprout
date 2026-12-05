import { NextResponse } from 'next/server'
import { log } from '@/lib/observability/log'
import { getEffectiveTenant } from '@/lib/get-effective-tenant'
import { getActiveMenuForTenant } from '@/lib/get-active-menu'
import { AdminMenuError } from '@/lib/data/admin-menus'
import { hasSameOriginAdminMutation } from '@/lib/data/admin-display-settings'
import { createOwnedQrCode, deleteOwnedQrCode, mutateOwnedRestaurantTable, readOwnedQrCodes, readOwnedRestaurantTables } from '@/lib/data/admin-store-operations-runtime'
import { parseTableParam } from '@/lib/service-modes'
import { createServiceClient } from '@/lib/supabase/server'

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

function errorResponse(error: unknown, label: string) {
  if (error instanceof AdminMenuError && error.status < 500) return json({ error: error.message }, error.status)
  if (error instanceof SyntaxError) return json({ error: 'Invalid request body' }, 400)
  if (!(error instanceof AdminMenuError)) log.error('admin.store_operations_unexpected_error', { label, err: error })
  return json({ error: `${label} service is unavailable` }, 503)
}

async function currentTenant() {
  const effective = await getEffectiveTenant()
  if (!effective) return null
  return { tenantId: effective.tenantId, slug: effective.slug, role: effective.role }
}

function originAllowed(request: Request) {
  return hasSameOriginAdminMutation(request)
}

function baseUrlFor(request: Request) {
  if (process.env.NEXT_PUBLIC_APP_URL) return process.env.NEXT_PUBLIC_APP_URL
  const target = new URL(request.url)
  const host = request.headers.get('host') ?? target.host
  return `${host.startsWith('localhost') ? 'http' : 'https'}://${host}`
}

export async function ownedQrCollectionHttp(request: Request, kind: 'list' | 'create') {
  try {
    const effective = await currentTenant()
    if (!effective) return json({ error: 'Unauthorized' }, 401)
    const context = { tenantId: effective.tenantId, role: effective.role }
    if (kind === 'list') return json(await readOwnedQrCodes(context))
    if (!originAllowed(request)) return json({ error: 'Origin mismatch' }, 403)
    if (effective.role === 'store-staff') return json({ error: 'Forbidden' }, 403)
    const body = await request.json() as { label?: unknown }
    const label = body?.label
    if (typeof label !== 'string' || !label.trim()) return json({ error: 'A QR label is required' }, 400)
    const activeMenu = await getActiveMenuForTenant(effective.tenantId)
    const menuPath = `/${effective.slug}${activeMenu && !activeMenu.is_default ? `/${activeMenu.slug}` : ''}`
    const menuUrl = `${baseUrlFor(request)}${menuPath}`
    const targetUrl = `${menuUrl}?source=${encodeURIComponent(label)}`
    return json(await createOwnedQrCode(context, label, targetUrl), 201)
  } catch (error) { return errorResponse(error, 'QR code') }
}

export async function ownedQrItemHttp(request: Request, id: string) {
  try {
    const effective = await currentTenant()
    if (!effective) return json({ error: 'Unauthorized' }, 401)
    if (!originAllowed(request)) return json({ error: 'Origin mismatch' }, 403)
    if (effective.role === 'store-staff') return json({ error: 'Forbidden' }, 403)
    return json(await deleteOwnedQrCode({ tenantId: effective.tenantId, role: effective.role }, id))
  } catch (error) { return errorResponse(error, 'QR code') }
}

export async function ownedRestaurantTableCollectionHttp(request: Request, kind: 'list' | 'create' | 'reorder') {
  try {
    const effective = await currentTenant()
    if (!effective) return json({ error: 'Unauthorized' }, 401)
    const context = { tenantId: effective.tenantId, role: effective.role }
    if (kind === 'list') {
      const { tables, locationsReady } = await readOwnedRestaurantTables(context)
      const response = json(tables)
      response.headers.set('X-Table-Locations', locationsReady ? '1' : '0')
      return response
    }
    if (!originAllowed(request)) return json({ error: 'Origin mismatch' }, 403)
    const body = await request.json() as Record<string, unknown>
    if (kind === 'create') {
      const table = await mutateOwnedRestaurantTable(context, body?.location_id === undefined ? { kind, name: body?.name } : { kind, name: body?.name, locationId: body.location_id })
      return json(table, 201)
    }
    if (typeof body?.firstId !== 'string' || typeof body?.secondId !== 'string') return json({ error: 'Invalid table order' }, 400)
    return json({ tables: await mutateOwnedRestaurantTable(context, { kind, firstId: body.firstId, secondId: body.secondId }) })
  } catch (error) { return errorResponse(error, 'Restaurant table') }
}

export async function ownedRestaurantTableItemHttp(request: Request, id: string, kind: 'delete' | 'assign' = 'delete') {
  try {
    const effective = await currentTenant()
    if (!effective) return json({ error: 'Unauthorized' }, 401)
    if (!originAllowed(request)) return json({ error: 'Origin mismatch' }, 403)
    const context = { tenantId: effective.tenantId, role: effective.role }
    if (kind === 'delete') return json(await mutateOwnedRestaurantTable(context, { kind, id }))
    const body = await request.json() as { location_id?: unknown }
    return json(await mutateOwnedRestaurantTable(context, { kind, id, locationId: body?.location_id }))
  } catch (error) { return errorResponse(error, 'Restaurant table') }
}

export async function legacyAssignTableLocationHttp(request: Request, id: string) {
  try {
    const effective = await currentTenant()
    if (!effective) return json({ error: 'Unauthorized' }, 401)
    if (!['superadmin', 'store-admin', 'store-staff'].includes(effective.role)) return json({ error: 'Forbidden' }, 403)
    if (!originAllowed(request)) return json({ error: 'Origin mismatch' }, 403)
    if (!parseTableParam(id)) return json({ error: 'Not found' }, 404)
    const body = await request.json() as { location_id?: unknown }
    const locationId = body?.location_id === null ? null : typeof body?.location_id === 'string' ? parseTableParam(body.location_id) : null
    if (!locationId && body?.location_id !== null) return json({ error: 'Invalid table location' }, 400)
    const service = createServiceClient()
    if (locationId) {
      const { data, error } = await service.from('locations').select('id').eq('id', locationId).eq('tenant_id', effective.tenantId).eq('is_active', true).maybeSingle()
      if (error) throw error
      if (!data) return json({ error: 'Choose an active location for this restaurant' }, 400)
    }
    const { data, error } = await service.from('restaurant_tables').update({ location_id: locationId }).eq('id', id).eq('tenant_id', effective.tenantId).select('*').maybeSingle()
    if (error) throw error
    return data ? json(data) : json({ error: 'Not found' }, 404)
  } catch (error) { return errorResponse(error, 'Restaurant table') }
}
