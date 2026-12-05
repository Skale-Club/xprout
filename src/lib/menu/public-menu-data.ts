/**
 * Data loader for the public menu pages: /[slug] and /[slug]/[menuSlug].
 *
 * Every Supabase call is a network round trip (150–300 ms from the app server),
 * so the queries are grouped by what they depend on and each group runs in
 * parallel. Four sequential stages instead of one await per query:
 *
 *   1. slug          → tenant (+ settings), platform footer brand
 *   2. tenant.id     → active menus, locations, plan capabilities, chat addon
 *                      status + channels, the ?table= row, delivery zones
 *   3. menu.id       → categories, products (+ private-menu session check)
 *   4. product ids   → option groups, product ingredients, product media
 *
 * The menu is picked in memory from the tenant's active menus (one query),
 * with the same rules the pages used to apply with one query per candidate.
 *
 * Everything that does not depend on the visitor is cached for a short while
 * per restaurant and section (src/lib/menu/public-menu-cache.ts); the
 * ?table= row is picked from the cached table list, and a private menu's
 * phone-session check runs on every request.
 */
import { BRAND_NAME } from '@/lib/brand'
import { cache } from 'react'
import { publicMenuSource } from '@/lib/data/public-menu'
import { arModelsByProductId, buildOptionGroupsByProductId, groupByProductId, pickDefaultMenu, pickSectionMenu } from './public-menu-model'
export { buildOptionGroupsByProductId, groupByProductId, pickDefaultMenu, pickSectionMenu } from './public-menu-model'
export type { MenuLike } from './public-menu-model'
import { unstable_cache } from 'next/cache'
import { createServiceClient } from '@/lib/supabase/server'
import { getTenantCapabilities } from '@/lib/tenant-plan'
import { getChatAddonStatus } from '@/lib/chat-addon'
import { hasAnyChannel, resolveChatChannels } from '@/lib/chat-channels'
import type { TenantCapabilities } from '@/lib/service-modes'
import type { DeliveryZone, ProductIngredientWithIngredient, ProductMedia, PublicProductArModel } from '@/types/database'
import type { GroupWithOptions } from '@/app/(admin)/menu/products/[id]/page'
import { menuCacheKey, menuCacheTags, publicMenuCacheSeconds } from '@/lib/menu/public-menu-cache'
import { effectiveMultiplier, scaleOptionGroups, scaleProductIngredients, scaleProducts } from '@/components/menu/price-multiplier'
import { getVerifiedGuestPhone } from '@/lib/auth/verified-guest-phone'

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested in tests/unit/menu/public-menu-data.test.ts)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------

type PublicTable = { id: string; name: string; location_id?: string | null }
type TableLocation = { id: string; name: string; slug?: string }

export interface LoadPublicMenuOptions {
  slug: string
  /**
   * Second path segment (/[slug]/[menuSlug]): a branch slug or a menu slug.
   * Omitted on the tenant root, which shows the branch picker for 2+ branches.
   */
  menuSlug?: string
  /** Parsed ?table= id (parseTableParam), or null. */
  tableId: string | null
  /** An independently selected branch carried across named menu and dish URLs. */
  tableLocationId?: string
  /**
   * Private menus only: whether the caller may see it. Defaults to a
   * phone-verified session. Runs on every request, outside the cache; when it
   * says no, none of the menu's content is in the result.
   */
  checkPrivateAccess?: (tenantId: string) => Promise<boolean>
}

/* eslint-disable @typescript-eslint/no-explicit-any -- rows come from an untyped service client, as in the pages */
export interface PublicMenuData {
  tenant: any
  footerBrand: string
  menu: any | null
  /** The branch, when the section slug is a branch slug. */
  location: any | null
  categories: any[]
  products: any[]
  capabilities: TenantCapabilities
  optionGroupsByProductId: Record<string, GroupWithOptions[]>
  productIngredientsByProductId: Record<string, ProductIngredientWithIngredient[]>
  productMediaByProductId: Record<string, ProductMedia[]>
  /** The dish's 3D model for "See it on your table" (AR) (product_ar_models). */
  productArModelByProductId: Record<string, PublicProductArModel>
  deliveryZones: DeliveryZone[]
  chatAddonEnabled: boolean
  chatAddonAudioEnabled: boolean
  chatAddonTextEnabled: boolean
  /** Suggested-question chips in the chat (chat_addon_settings.suggestions_enabled). */
  chatAddonSuggestionsEnabled: boolean
  /** The widget keeps the guest's conversation (chat_addon_settings.history_enabled); off for a shared tablet. */
  chatAddonHistoryEnabled: boolean
  /** The ?table= row when guests can order to it or call a waiter from it. */
  table: PublicTable | null
  tableLocation: TableLocation | null
  /** menu.is_private and checkPrivateAccess() said yes. */
  privateAccess: boolean
}

export type PublicMenuResult =
  | { kind: 'not_found' }
  | { kind: 'branches'; tenant: any; footerBrand: string; locations: any[]; table: PublicTable | null; tableLocation: TableLocation | null }
  | ({ kind: 'menu' } & PublicMenuData)

/** What the cache holds: the visitor-independent part of PublicMenuResult, plus the tables to pick from. */
type CachedTables = { tables: PublicTable[]; capabilities: TenantCapabilities }
export type CachedPublicMenu =
  | { kind: 'not_found' }
  | ({ kind: 'branches'; tenant: any; footerBrand: string; locations: any[] } & CachedTables)
  | ({ kind: 'menu'; tableLocations: TableLocation[] } & Omit<PublicMenuData, 'table' | 'tableLocation' | 'privateAccess'> & CachedTables)

/**
 * The four query stages, with nothing visitor-specific: safe to cache per
 * (slug, menuSlug). Reads with the service client it creates itself (a cache
 * key must be serialisable, so no client is passed in).
 */
export function loadPublicMenuBase(slug: string, menuSlug: string | undefined): Promise<CachedPublicMenu> {
  return loadPublicMenuFromSource(publicMenuSource(process.env), slug, menuSlug)
}
async function loadPublicMenuFromSource(source: 'legacy' | 'owned-v1', slug: string, menuSlug: string | undefined): Promise<CachedPublicMenu> {
  if (source === 'owned-v1') {
    const { loadOwnedPublicMenuBase } = await import('@/lib/data/public-menu-runtime')
    return loadOwnedPublicMenuBase(slug, menuSlug)
  }
  const supabase = createServiceClient()

  // Stage 1 — needs the slug.
  const [{ data: tenant }, { data: platformRow }] = await Promise.all([
    supabase.from('tenants').select('*, tenant_settings(*)').eq('slug', slug).eq('is_active', true).single(),
    supabase.from('platform_settings').select('menu_footer_brand').single(),
  ])
  if (!tenant) return { kind: 'not_found' }
  const footerBrand: string = platformRow?.menu_footer_brand ?? BRAND_NAME
  const settings = tenant.tenant_settings as any

  // Stage 2 — needs tenant.id.
  const [
    { data: activeMenus },
    { data: locationData },
    capabilities,
    chatStatus,
    { data: chatSettings },
    { data: tableRows },
    { data: zones },
  ] = await Promise.all([
    supabase.from('menus').select('*').eq('tenant_id', tenant.id).eq('is_active', true).order('position'),
    supabase.from('locations').select('*').eq('tenant_id', tenant.id).eq('is_active', true).order('created_at', { ascending: true }),
    // What the plan and the restaurant allow (service-modes.ts), computed once.
    getTenantCapabilities(tenant.id, settings, supabase),
    // SEED-024: chat addon status for the widget
    getChatAddonStatus(tenant.id),
    // One tiny row; fetched up front and dropped below when the addon is off.
    supabase.from('chat_addon_settings').select('audio_enabled, text_enabled, suggestions_enabled, history_enabled').eq('tenant_id', tenant.id).maybeSingle(),
    // Every active table: the ?table= of a link is picked from this list per request.
    supabase.from('restaurant_tables').select('*').eq('tenant_id', tenant.id).eq('is_active', true),
    // Delivery zones for zone-based checkout pricing; kept below only when guests can order delivery.
    settings?.delivery_enabled === true
      ? supabase.from('delivery_zones').select('*').eq('tenant_id', tenant.id).eq('is_active', true).order('created_at')
      : Promise.resolve({ data: [] }),
  ])

  const menus: any[] = activeMenus ?? []
  const locations: any[] = locationData ?? []
  const tables: PublicTable[] = (tableRows ?? []).map(({ id, name, location_id }) => ({ id, name, location_id }))
  let location: any | null = null
  let menu: any | null
  if (menuSlug === undefined) {
    if (locations.length >= 2) return {
      kind: 'branches', tenant, footerBrand, tables, capabilities,
      locations: locations.map(({ id, name, slug, address, city, phone, business_hours }) => ({ id, name, slug, address, city, phone, business_hours })),
    }
    menu = pickDefaultMenu(menus)
  } else {
    location = locations.find(item => item.slug === menuSlug) ?? null
    menu = pickSectionMenu(menus, menuSlug, location)
    if (!location && !menu) return { kind: 'not_found' }
  }

  // Typed messages and voice notes are switched per restaurant; none = no chat box.
  const chatChannels = resolveChatChannels(chatStatus.enabled ? chatSettings : null)
  const deliveryZones = (capabilities.delivery ? zones ?? [] : []) as DeliveryZone[]

  // Stage 3 — needs menu.id.
  const [{ data: categoryRows }, { data: productRows }] = await Promise.all([
    menu?.id
      ? supabase.from('categories').select('*').eq('menu_id', menu.id).eq('is_active', true).order('position')
      : Promise.resolve({ data: [] }),
    menu?.id
      ? supabase.from('products').select('*').eq('menu_id', menu.id).eq('is_available', true).order('position')
      : Promise.resolve({ data: [] }),
  ])
  const categories: any[] = categoryRows ?? []
  const products: any[] = productRows ?? []
  /* eslint-enable @typescript-eslint/no-explicit-any */

  // Stage 4 — needs the product ids. Option groups (sizes, flavours…) are part
  // of the dish: shown even on a browse-only menu. Ingredient add/remove only
  // exists while ordering. For a private menu they are loaded here and dropped
  // per request for a caller who may not see it (withoutDetails).
  const productIds = products.map(p => p.id)
  const loadDetails = productIds.length > 0
  const [{ data: rawGroups }, { data: rawIngredients }, { data: rawMedia }, { data: rawArModels }] = await Promise.all([
    loadDetails
      ? supabase
          .from('product_option_groups')
          .select('*, options:product_options(*)')
          .in('product_id', productIds)
          .order('position')
          .order('position', { referencedTable: 'product_options' })
      : Promise.resolve({ data: [] }),
    loadDetails && capabilities.ingredientCustomization
      ? supabase.from('product_ingredients').select('*, ingredient:ingredients(*)').in('product_id', productIds).order('position')
      : Promise.resolve({ data: [] }),
    // SEED-021: product media for all products on this menu
    loadDetails
      ? supabase.from('product_media').select('*').in('product_id', productIds).order('display_order')
      : Promise.resolve({ data: [] }),
    // Augmented reality: one 3D model per dish, only the fields guests need.
    // Before the table exists the query errors and data is null (no 3D).
    loadDetails
      // '*' rather than a column list: a column a later schema step adds must not drop every model.
      ? supabase.from('product_ar_models').select('*').in('product_id', productIds)
      : Promise.resolve({ data: [] }),
  ])

  return {
    kind: 'menu',
    tenant,
    footerBrand,
    menu: menu ?? null,
    location,
    tableLocations: locations.map(({ id, name, slug }) => ({ id, name, slug })),
    categories,
    products,
    capabilities,
    optionGroupsByProductId: buildOptionGroupsByProductId(rawGroups as GroupWithOptions[] | null),
    productIngredientsByProductId: groupByProductId(rawIngredients as ProductIngredientWithIngredient[] | null),
    productMediaByProductId: groupByProductId(rawMedia as ProductMedia[] | null),
    productArModelByProductId: arModelsByProductId(rawArModels as PublicProductArModel[] | null),
    deliveryZones,
    chatAddonEnabled: chatStatus.enabled && hasAnyChannel(chatChannels),
    chatAddonAudioEnabled: chatChannels.voice,
    chatAddonTextEnabled: chatChannels.text,
    chatAddonSuggestionsEnabled: (chatSettings as { suggestions_enabled?: boolean | null } | null)?.suggestions_enabled !== false,
    chatAddonHistoryEnabled: (chatSettings as { history_enabled?: boolean | null } | null)?.history_enabled !== false,
    tables,
  }
}

/**
 * The cached base for a (slug, menuSlug): one entry per restaurant and
 * section, tagged for revalidation (public-menu-cache.ts), deduplicated per
 * request so generateMetadata and the page share one read.
 */
const cachedMenuBase = cache(async (source: 'legacy' | 'owned-v1', slug: string, menuSlug: string | undefined): Promise<CachedPublicMenu> => {
  const seconds = publicMenuCacheSeconds()
  if (seconds <= 0) return loadPublicMenuFromSource(source, slug, menuSlug)
  const cached = unstable_cache(
    () => loadPublicMenuFromSource(source, slug, menuSlug),
    [...menuCacheKey(slug, menuSlug), source],
    { revalidate: seconds, tags: menuCacheTags(slug) },
  )
  return cached()
})
export async function getPublicMenuBase(slug: string, menuSlug: string | undefined): Promise<CachedPublicMenu> {
  const source = publicMenuSource(process.env)
  if (source === 'owned-v1') {
    const { assertPublicMenuTarget } = await import('@/lib/data/public-menu-runtime')
    assertPublicMenuTarget()
  }
  return cachedMenuBase(source, slug, menuSlug)
}

/** The active tenant (+ settings) for a slug, from the cached base. */
export async function getTenantBySlug(slug: string) {
  const base = await getPublicMenuBase(slug, undefined)
  return base.kind === 'not_found' ? null : base.tenant
}

// ---------------------------------------------------------------------------
// Per-request part (pure helpers, unit-tested)
// ---------------------------------------------------------------------------

/** The ?table= row of a link, when the restaurant serves at the table (orders or waiter calls). */
export function pickTable(
  tables: readonly PublicTable[],
  tableId: string | null,
  capabilities: Pick<TenantCapabilities, 'guestOrdering' | 'waiterCalls'>,
): PublicTable | null {
  if (!tableId || !(capabilities.guestOrdering || capabilities.waiterCalls)) return null
  return tables.find(t => t.id === tableId) ?? null
}

/**
 * A private menu for a caller who may not see it: nothing of its content.
 * Stripping only the details still sent every dish, category and price in the
 * HTML/RSC payload, the JSON API and the JSON-LD, whatever the page showed.
 */
export function withoutPrivateContent<T extends Pick<PublicMenuData, 'categories' | 'products' | 'optionGroupsByProductId' | 'productIngredientsByProductId' | 'productMediaByProductId' | 'productArModelByProductId'>>(data: T): T {
  return {
    ...data,
    categories: [],
    products: [],
    optionGroupsByProductId: {},
    productIngredientsByProductId: {},
    productMediaByProductId: {},
    productArModelByProductId: {},
  }
}

/**
 * The prices guests see on this menu: a private / in-store menu's multiplier
 * applied to every dish, option and ingredient (SEED-019). Every page that
 * renders a menu uses this, so the root and /[menuSlug] cannot disagree.
 */
export function withMenuPrices<T extends Pick<PublicMenuData, 'menu' | 'products' | 'optionGroupsByProductId' | 'productIngredientsByProductId'>>(data: T): T {
  const multiplier = effectiveMultiplier(data.menu?.price_multiplier)
  if (multiplier === 1) return data
  const optionGroupsByProductId: Record<string, GroupWithOptions[]> = {}
  for (const [productId, groups] of Object.entries(data.optionGroupsByProductId)) {
    optionGroupsByProductId[productId] = scaleOptionGroups(groups, multiplier)
  }
  const productIngredientsByProductId: Record<string, ProductIngredientWithIngredient[]> = {}
  for (const [productId, items] of Object.entries(data.productIngredientsByProductId)) {
    productIngredientsByProductId[productId] = scaleProductIngredients(items, multiplier)
  }
  return {
    ...data,
    products: scaleProducts(data.products, multiplier),
    optionGroupsByProductId,
    productIngredientsByProductId,
  }
}

/**
 * Default private-menu check: a phone-verified Supabase session. Runs per
 * request, outside the shared cache, so a cache entry warmed by an authorised
 * visitor never unlocks the menu for the next one.
 */
async function hasPhoneVerifiedSession(tenantId: string): Promise<boolean> {
  return !!(await getVerifiedGuestPhone(tenantId))
}

export async function loadPublicMenuData({
  slug,
  menuSlug,
  tableId,
  tableLocationId,
  checkPrivateAccess = hasPhoneVerifiedSession,
}: LoadPublicMenuOptions): Promise<PublicMenuResult> {
  const base = await getPublicMenuBase(slug, menuSlug)
  if (base.kind === 'not_found') return base

  const table = pickTable(base.tables, tableId, base.capabilities)
  const locations = base.kind === 'branches' ? base.locations : base.tableLocations
  const sectionLocation = base.kind === 'menu' ? base.location : null
  const tableLocation = table ? pickTableLocation(locations, sectionLocation, tableLocationId, table.location_id) : null
  const visibleTable = (tableLocationId !== undefined || table?.location_id) && !tableLocation ? null : table
  if (base.kind === 'branches') {
    return { kind: 'branches', tenant: base.tenant, footerBrand: base.footerBrand, locations: base.locations, table: visibleTable, tableLocation }
  }

  const { tables: _tables, tableLocations: _tableLocations, ...data } = base
  void _tables
  void _tableLocations
  const isPrivate = data.menu?.is_private === true
  const privateAccess = isPrivate ? await checkPrivateAccess(data.tenant.id) : false
  const visible = isPrivate && !privateAccess ? withoutPrivateContent(data) : data
  return {
    ...visible,
    table: visibleTable,
    tableLocation,
    privateAccess,
  }
}

/** A configured table location must agree with the URL and still accept guests. */
function pickTableLocation(locations: readonly TableLocation[], sectionLocation: TableLocation | null, requested?: string, assigned?: string | null) {
  if (assigned) {
    if ((sectionLocation && sectionLocation.id !== assigned) || (requested !== undefined && requested !== assigned)) return null
    return locations.find(location => location.id === assigned) ?? null
  }
  if (sectionLocation) return locations.find(location => location.id === sectionLocation.id) ?? sectionLocation
  if (requested !== undefined) return locations.find(location => location.id === requested) ?? null
  return locations.length === 1 ? locations[0] : null
}
