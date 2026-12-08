import { allowsPlayReviewMutation } from '@/lib/google-play/review-mutations'
import { isPlayReviewTenantId } from '@/lib/google-play/review-policy'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { getEffectiveTenant } from '@/lib/get-effective-tenant'
import { isStripeEnabled } from '@/lib/stripe'
import { getTenantCapabilities } from '@/lib/tenant-plan'
import { parseTableParam, type ServiceSettings, type TenantCapabilities } from '@/lib/service-modes'
import { NextResponse } from 'next/server'
import type { IngredientModifications } from '@/types/database'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { phoneMatchKey, sessionPhoneE164, toE164 } from '@/lib/phone'
import { recordTrustedOrderAnalyticsEvent } from '@/lib/analytics/server'
import { OptionSelectionError, resolveOptionSelection } from '@/lib/menu/option-pricing'
import { legacyRecordTaxPromo, legacyTaxPromo } from '@/lib/orders/tax-promo-legacy'
import { DELIVERY_RULES_NOT_READY, deliveryRuleViolation, type DeliveryRulesState } from '@/lib/orders/delivery-rules'
import { legacyDeliveryRules } from '@/lib/orders/delivery-rules-legacy'
import { DEFAULT_CHECKOUT_FIELDS, checkoutFieldViolation, type CheckoutFields } from '@/lib/orders/checkout-fields'
import { legacyCheckoutFields } from '@/lib/orders/checkout-fields-legacy'
import { TAX_PROMO_NOT_READY, normalizePromoCode, priceOrder, promoRejection, type PromoCodeRow, type TaxPromoState } from '@/lib/orders/tax-promo'
import { LOYALTY_NOT_READY, REDEEM_MESSAGES, redeemRejection, rewardDiscountCents, type LoyaltyState } from '@/lib/orders/loyalty'
import { legacyRecordScheduledFor, legacyScheduling } from '@/lib/orders/scheduled-orders-legacy'
import { SCHEDULING_NOT_READY, resolveScheduledFor, type SchedulingState } from '@/lib/orders/scheduled-orders'
import { hasContactValues, resolveContact } from '@/lib/orders/order-contact'
import { legacyContactReady, legacyRecordContact } from '@/lib/orders/order-contact-legacy'
import { notifyOrderEmail } from '@/lib/orders/order-email-data'
import { createOrderSchema, describeInputError, orderFingerprint, parseIdempotencyKey, type OrderItemInput } from '@/lib/orders/order-input'
import { withApi } from '@/lib/observability/with-api'
import { log } from '@/lib/observability/log'
import { ordersDataOwned, OrderDataError, assertUnambiguousOrderOptionPricing, type OrderPriceGroup, type OwnedOrderRepository } from '@/lib/data/orders'
import { readLegacyKdsOrders, withOwnedOrders } from '@/lib/data/orders-runtime'
import { sharedCheckLocationIds } from '@/lib/orders/pos-pilot-locations'
import { isUsTerminalMarket, TERMINAL_MAX_MINOR, TERMINAL_MIN_MINOR } from '@/lib/orders/pos-terminal-config'
import { terminalRegisterReaders } from '@/lib/data/pos-terminal-runtime'
import { isBrazilPixMarket, PIX_MAX_MINOR, PIX_MIN_MINOR } from '@/lib/orders/pos-pix-config'
import { pixRegisterPilots } from '@/lib/data/pos-pix-runtime'
import { paymentsDataOwned } from '@/lib/data/payments'
import { schedulePosSandbox } from '@/lib/pos/dispatch'
import { posSandboxSelected } from '@/lib/pos/security'
import { ownedAuthSelected, OwnedAuthenticationUnavailable } from '@/lib/auth/owned-principal'
import { getOwnedCustomer } from '@/lib/auth/owned-customer-runtime'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type OrderType = 'dine_in' | 'pickup' | 'delivery'

const ORDER_TYPE_DISABLED: Record<OrderType, string> = {
  dine_in: 'Dine-in orders are not enabled for this restaurant',
  pickup: 'Pickup orders are not enabled for this restaurant',
  delivery: 'Delivery orders are not enabled for this restaurant',
}

/** The order types a guest may pick, in checkout order. */
function allowedGuestOrderTypes(caps: TenantCapabilities): OrderType[] {
  const allowed: OrderType[] = []
  if (caps.dineIn) allowed.push('dine_in')
  if (caps.pickup) allowed.push('pickup')
  if (caps.delivery) allowed.push('delivery')
  return allowed
}

/**
 * The caller's phone-verified Supabase session, if any: the same condition the
 * public menu page uses to render a private menu, and the identity an order
 * placed from it belongs to (EX-07).
 */
async function verifiedOrderCustomer(tenantId: string): Promise<{ id: string; phoneE164: string | null } | null> {
  if (ownedAuthSelected()) {
    const principal = await getOwnedCustomer(tenantId)
    return principal ? { id: principal.userId,phoneE164: principal.phoneE164 } : null
  }
  try {
    const cookieClient = await createClient()
    const { data: { user } } = await cookieClient.auth.getUser()
    const phoneE164 = sessionPhoneE164(user?.phone)
    return user && phoneE164 ? { id: user.id, phoneE164 } : null
  } catch {
    return null
  }
}

function sanitizeNote(raw: string | undefined | null): string | null {
  if (!raw) return null
  const stripped = raw.replace(/[\x00-\x08\x0B-\x1F\x7F]/g, '')
  const trimmed = stripped.trim()
  if (!trimmed) return null
  return trimmed.slice(0, 140)
}

/** Money in cents, so totals are added as integers, never as floats. */
const toCents = (amount: number) => Math.round(Number(amount) * 100)
const fromCents = (cents: number) => cents / 100

type IngredientPrice = { name: string; extra: number; add: number }

/**
 * Ingredient changes against the product's own ingredients, priced from the
 * database (client unit_price is ignored; removals are free). Unknown ids are
 * dropped — never charged, never shown to the kitchen — names come from the
 * catalog, and quantities were bounded by the input schema (0..99), so a
 * crafted quantity cannot push a line below zero.
 */
function resolveIngredients(
  mods: OrderItemInput['ingredient_modifications'],
  prices: Map<string, IngredientPrice>,
): { modifications: IngredientModifications | null; delta: number } {
  if (!mods) return { modifications: null, delta: 0 }
  let delta = 0
  const removed = mods.removed
    .filter((r) => prices.has(r.ingredient_id))
    .map((r) => ({ ingredient_id: r.ingredient_id, name: prices.get(r.ingredient_id)!.name }))
  const extras = mods.extras
    .filter((e) => prices.has(e.ingredient_id) && (e.qty ?? 0) > 0)
    .map((e) => {
      const p = prices.get(e.ingredient_id)!
      delta += (e.qty ?? 0) * p.extra
      return { ingredient_id: e.ingredient_id, name: p.name, qty: e.qty ?? 0, unit_price: p.extra }
    })
  const added = mods.added
    .filter((a) => prices.has(a.ingredient_id) && (a.qty ?? 0) > 0)
    .map((a) => {
      const p = prices.get(a.ingredient_id)!
      delta += (a.qty ?? 0) * p.add
      return { ingredient_id: a.ingredient_id, name: p.name, qty: a.qty ?? 0, unit_price: p.add }
    })
  const empty = removed.length === 0 && extras.length === 0 && added.length === 0
  return { modifications: empty ? null : { removed, extras, added }, delta }
}

/** A line the catalog does not allow (unknown option, missing required choice…). */
class OrderRejected extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function handlePOST(request: Request) {
  try {
    if (ownedAuthSelected() && !ordersDataOwned()) return NextResponse.json({ error: 'Independent orders must be enabled' },{ status: 503 })
    const rl = await rateLimit('orders-create', getClientIp(request), 12, '1 m')
    if (!rl.ok) return NextResponse.json({ error: 'Too many requests. Please slow down.' }, { status: 429 })

    // S04 / EX-03: one bounded contract for the whole payload (ids, sizes,
    // quantities, selections) before anything touches pricing or the database.
    const parsed = createOrderSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: describeInputError(parsed.error) }, { status: 400 })
    }
    if (!(await allowsPlayReviewMutation(request, parsed.data.tenant_id))) return NextResponse.json({error:'Use the sample restaurant for review orders'}, {status:403})
    const idempotencyKey = parseIdempotencyKey(request.headers.get('idempotency-key'))
    // Set by checkout once the guest gave an email; used after the transaction commits.
    const afterCommit: { email?: { tenantId: string; orderId: string; requiresPayment: boolean } } = {}
    const checkout = async (owned?: OwnedOrderRepository) => {
      const { tenant_id, customer_name, customer_phone, items, order_type: rawOrderType, delivery_address: rawDeliveryAddress, delivery_street: rawDeliveryStreet, delivery_complement: rawDeliveryComplement, delivery_zipcode: rawDeliveryZipcode, delivery_city: rawDeliveryCity, delivery_notes: rawDeliveryNotes, location_id: rawLocationId, tip_cents: rawTipCents, menu_id: rawMenuId, promo_code: rawPromoCode, use_loyalty_reward: rawUseLoyaltyReward, scheduled_for: rawScheduledFor, customer_email: rawCustomerEmail, customer_language: rawCustomerLanguage, marketing_sms_opt_in: rawSmsOptIn, marketing_email_opt_in: rawEmailOptIn, table_name: rawTableName, table_id: rawTableId, analytics_session_id: rawAnalyticsSessionId } = parsed.data

      const { table_check_id: sharedCheckId, table_check_token: sharedCheckToken } = parsed.data
      if (parsed.data.counter_terminal && parsed.data.counter_pix) return NextResponse.json({ error: 'Select one counter payment method' }, { status: 400 })
      const service = owned ? undefined : await createServiceClient()

      const { data: tenantSettings, error: tenantError } = owned ? await owned.tenantSettings() : await service!
        .from('tenants')
        // The capability switches (resolveTenantCapabilities) plus the delivery fee.
        .select('id, is_active, tenant_settings(orders_enabled, direct_orders_enabled, table_management_enabled, whatsapp_orders_enabled, whatsapp, tips_enabled, item_notes_enabled, ingredient_customization_enabled, dine_in_enabled, pickup_enabled, delivery_enabled, upsell_enabled, delivery_fee_cents, currency, country)')
        .eq('id', tenant_id)
        .eq('is_active', true)
        .single()

      if (tenantError || !tenantSettings) {
        return NextResponse.json({ error: 'Invalid tenant' }, { status: 400 })
      }
      const rawSettings = tenantSettings.tenant_settings as unknown
      const settings = (Array.isArray(rawSettings) ? rawSettings[0] : rawSettings) as (ServiceSettings & { delivery_fee_cents?: number | null; currency?: string | null; country?: string | null }) | null | undefined
      if (!settings?.orders_enabled) {
        return NextResponse.json({ error: 'Orders not enabled for this tenant' }, { status: 403 })
      }

      // Analytics attribution is best-effort and can never block an order. Only a
      // real session owned by this tenant is attached; invalid or unavailable
      // analytics data is silently ignored.
      let analyticsSessionId: string | null = null
      if (rawAnalyticsSessionId && UUID_PATTERN.test(rawAnalyticsSessionId)) {
        const { data: analyticsSession } = owned ? await owned.analyticsSession(rawAnalyticsSessionId) : await service!
          .from('menu_sessions')
          .select('id, menu_id, location_id')
          .eq('id', rawAnalyticsSessionId)
          .eq('tenant_id', tenant_id)
          .maybeSingle()
        const menuMatches = !rawMenuId || analyticsSession?.menu_id === rawMenuId
        const locationMatches = !rawLocationId || analyticsSession?.location_id === rawLocationId
        if (analyticsSession && menuMatches && locationMatches) {
          analyticsSessionId = analyticsSession.id
        }
      }

      // Payment gating by order origin:
      //  - Staff/waiter orders (authenticated member of THIS tenant placing the
      //    order from the admin/waiter UI) skip online payment — paid at the
      //    counter. getEffectiveTenant() reflects the cookie session, which a
      //    waiter has and an anonymous QR customer does not.
      //  - Every other order (public menu / QR customer) MUST be paid online
      //    before reaching the kitchen, but only when the tenant actually has
      //    Stripe configured. If Stripe isn't enabled, fall back to the legacy
      //    "place order, pay in person" behavior.
      const effective = await getEffectiveTenant()
      if (effective && isPlayReviewTenantId(effective.tenantId) && tenant_id !== effective.tenantId) return NextResponse.json({error:'Use the sample restaurant for review orders'}, {status:403})
      const isStaffOrder = !!effective
        && effective.tenantId === tenant_id
        && (effective.role === 'store-admin' || effective.role === 'store-staff' || effective.role === 'superadmin')

      // The plan sets which modes exist (service-modes.ts): staff orders need the
      // waiter mode, guest orders the self-service mode — each also switched on
      // by the restaurant. Checked here so a stale page or a script can't order
      // around a menu-only plan.
      const capabilities = owned ? await owned.capabilities(settings) : await getTenantCapabilities(tenant_id, settings, service)
      if (isStaffOrder && !capabilities.waiterOrdering) {
        return NextResponse.json({ error: 'Waiter ordering is not enabled for this restaurant' }, { status: 403 })
      }
      if (!isStaffOrder && !capabilities.guestOrdering) {
        return NextResponse.json({ error: 'This restaurant does not take orders from the menu' }, { status: 403 })
      }

      // Order type: guests may only use the types the restaurant switched on.
      // Staff orders are taken at a table, so a table link always means dine-in;
      // the guest checkout switches don't apply to them.
      const requestedTableId = parseTableParam(rawTableId ?? undefined)
      let orderType: OrderType
      if (isStaffOrder) {
        orderType = requestedTableId ? 'dine_in' : (rawOrderType || 'dine_in')
      } else {
        const allowed = allowedGuestOrderTypes(capabilities)
        if (rawOrderType) {
          if (!allowed.includes(rawOrderType)) {
            return NextResponse.json({ error: ORDER_TYPE_DISABLED[rawOrderType] }, { status: 400 })
          }
          orderType = rawOrderType
        } else if (allowed.length > 0) {
          orderType = allowed[0]
        } else {
          return NextResponse.json({ error: 'This restaurant has no order type switched on' }, { status: 400 })
        }
      }

      const deliveryStreet = rawDeliveryStreet?.trim() || null
      const deliveryAddress = deliveryStreet
        ? [rawDeliveryStreet?.trim(), rawDeliveryZipcode?.trim(), rawDeliveryCity?.trim()].filter(Boolean).join(', ')
        : (rawDeliveryAddress?.trim() || null)

      if (orderType === 'delivery' && !deliveryStreet && !deliveryAddress) {
        return NextResponse.json({ error: 'Delivery address is required for delivery orders' }, { status: 400 })
      }

      // Name and receipt email as this restaurant asks for them at checkout (the phone is always
      // required, by the schema). Staff orders keep the default: a name, the email optional.
      const checkoutFields: CheckoutFields = !isStaffOrder && capabilities.guestOrdering
        ? await (owned ? owned.checkoutFields() : legacyCheckoutFields(service!, tenant_id))
        : DEFAULT_CHECKOUT_FIELDS
      const fieldViolation = checkoutFieldViolation(checkoutFields, { name: customer_name, email: rawCustomerEmail })
      if (fieldViolation) return NextResponse.json(fieldViolation, { status: 400 })
      // A field the restaurant does not ask for is never stored, whatever the client sent.
      const customerName = checkoutFields.name === 'hidden' ? '' : customer_name.trim()
      const customerEmail = checkoutFields.email === 'hidden' ? null : rawCustomerEmail

      // The schema bounds the tip (integer, 0..1,000,000 cents). A tip is only
      // accepted when the restaurant switched tips on.
      const tipCents = rawTipCents ?? 0
      if (tipCents > 0 && !capabilities.tips) {
        return NextResponse.json({ error: 'Tips are not enabled for this restaurant' }, { status: 400 })
      }

      // Item notes and ingredient changes only exist when switched on; anything a
      // stale page sends otherwise is dropped (ingredient changes before pricing,
      // so a dropped extra is never charged).
      const acceptedItems = items.map((item) => ({
        ...item,
        notes: capabilities.itemNotes ? item.notes : undefined,
        ingredient_modifications: capabilities.ingredientCustomization ? item.ingredient_modifications : null,
      }))

      // Branch: only an active location of this restaurant.
      let locationId: string | null = null
      if (rawLocationId) {
        const { data: location } = owned ? await owned.location(rawLocationId) : await service!
          .from('locations')
          .select('id')
          .eq('id', rawLocationId)
          .eq('tenant_id', tenant_id)
          .eq('is_active', true)
          .maybeSingle()
        if (!location) return NextResponse.json({ error: 'Unknown location for this restaurant' }, { status: 400 })
        locationId = location.id
      }

      // Table: only a real, active table of this restaurant, and only for orders
      // eaten there. Its name comes from the database, never from the client;
      // staff may still type a free-text table when no id is sent.
      let tableId: string | null = null
      let tableName: string | null = isStaffOrder ? (rawTableName?.trim().slice(0, 80) || null) : null
      if (requestedTableId && orderType === 'dine_in') {
        const { data: table, error: tableError } = owned ? await owned.table(requestedTableId) : await service!
          .from('restaurant_tables')
          .select('*')
          .eq('id', requestedTableId)
          .eq('tenant_id', tenant_id)
          .eq('is_active', true)
          .maybeSingle()
        if (tableError) return NextResponse.json({ error: 'Could not verify the table' }, { status: 503 })
        if (!table && isStaffOrder) return NextResponse.json({ error: 'This table is unavailable. Reload the table list.' }, { status: 400 })
        if (table?.location_id) {
          if (locationId && locationId !== table.location_id) {
            return NextResponse.json({ error: 'This table belongs to another location' }, { status: 400 })
          }
          if (!locationId) {
            const { data: assigned } = owned ? await owned.location(table.location_id) : await service!
              .from('locations').select('id').eq('tenant_id', tenant_id)
              .eq('id', table.location_id).eq('is_active', true).maybeSingle()
            if (!assigned) return NextResponse.json({ error: 'This table location is unavailable' }, { status: 400 })
            locationId = assigned.id
          }
        }
        if (table) {
          tableId = table.id
          tableName = table.name
        }
      }
      if (orderType !== 'dine_in') tableName = null

      let sharedCheck: { id: string; currency: string; locationId: string; closedAt: string | null } | null = null
      const eligibleLocations = sharedCheckLocationIds(tenant_id)
      const checkUnavailable = () => NextResponse.json({
        code: 'table_check_unavailable', error: 'This table invitation is unavailable. Ask your server for the current invitation.',
      }, { status: 409 })
      if (sharedCheckId || sharedCheckToken) {
        if (!owned || !ownedAuthSelected() || !idempotencyKey || !tableId || orderType !== 'dine_in'
          || !capabilities.waiterOrdering || isPlayReviewTenantId(tenant_id)
          || Boolean(sharedCheckId) === Boolean(sharedCheckToken) || (sharedCheckId && !isStaffOrder)
          || !eligibleLocations.length || (locationId && !eligibleLocations.includes(locationId))) return checkUnavailable()
        if (rawScheduledFor) {
          return NextResponse.json({ error: 'Scheduled orders use a separate checkout', code: 'schedule_invalid' }, { status: 400 })
        }
        try {
          sharedCheck = await owned.lockSharedCheck({ tableId, locationId, checkId: sharedCheckId ?? undefined,
            token: sharedCheckToken ?? undefined, replayKey: idempotencyKey })
        } catch (error) {
          if (error instanceof OrderDataError && [400, 404, 409].includes(error.status)) return checkUnavailable()
          throw error
        }
        if (!eligibleLocations.includes(sharedCheck.locationId) || settings?.currency?.toUpperCase() !== sharedCheck.currency) return checkUnavailable()
        locationId = sharedCheck.locationId
      } else if (owned && isStaffOrder && tableId && locationId && eligibleLocations.includes(locationId)
        && await owned.staffNeedsSharedCheck(tableId, locationId, idempotencyKey)) {
        return checkUnavailable()
      }

      const requiresPayment = !sharedCheck && !isStaffOrder && (owned ? await owned.stripeEnabled() : await isStripeEnabled(tenant_id, service))
      if(owned&&requiresPayment&&!paymentsDataOwned())throw new OrderDataError(503,'Independent payments must be enabled before accepting online-payment orders')
      const terminalReader = parsed.data.counter_terminal ? terminalRegisterReaders(tenant_id).find(reader => reader.locationId === locationId) : undefined
      if (parsed.data.counter_terminal) {
        if (!owned || !isStaffOrder || !terminalReader || !idempotencyKey || !rawLocationId || rawOrderType !== 'pickup'
          || tableId || sharedCheck || rawScheduledFor || !isUsTerminalMarket(settings.country, settings.currency)) {
          return NextResponse.json({ error: 'Simulated card sales require a configured US staff counter' }, { status: 403 })
        }
      }
      const pixPilot = parsed.data.counter_pix ? pixRegisterPilots(tenant_id).find(pilot => pilot.locationId === locationId) : undefined
      if (parsed.data.counter_pix) {
        if (!owned || !isStaffOrder || !pixPilot || !idempotencyKey || !rawLocationId || rawOrderType !== 'pickup'
          || tableId || sharedCheck || rawScheduledFor || !isBrazilPixMarket(settings.country, settings.currency)) {
          return NextResponse.json({ error: 'Simulated Pix sales require a configured Brazilian staff counter' }, { status: 403 })
        }
      }
      const initialStatus = requiresPayment || terminalReader || pixPilot ? 'awaiting_payment' : 'pending'

      // ── Catalog, from the database only (P2-07 / EX-03) ───────────────────────
      // Products of this restaurant with their menu: the menu decides whether the
      // guest may order them (private menus) and which multiplier applies. Any
      // failed read stops the order: an unreachable catalog must never be priced
      // as an empty one.
      const productIds = Array.from(new Set(items.map((i) => i.product_id)))
      const { data: dbProducts, error: productsError } = owned ? await owned.products(productIds) : await service!
        .from('products')
        .select('id, name, price, tenant_id, is_available, menu_id, menus(id, is_active, is_private, price_multiplier)')
        .in('id', productIds)
        .eq('tenant_id', tenant_id)

      if (productsError || !dbProducts) {
        log.error('orders.products_fetch_error', { err: productsError })
        return NextResponse.json({ error: 'Failed to validate products' }, { status: 503 })
      }
      if (dbProducts.length !== productIds.length) {
        return NextResponse.json({ error: 'One or more products not found for this tenant' }, { status: 400 })
      }
      // Re-validate availability at order time: cached menus can show a sold-out
      // item for a moment, and a replayed/crafted cart must not be able to order
      // a product the kitchen has disabled.
      if (dbProducts.some((p) => p.is_available === false)) {
        return NextResponse.json({ error: 'One or more items are no longer available' }, { status: 409 })
      }

      type MenuRow = { id: string; is_active: boolean | null; is_private: boolean | null; price_multiplier: number | null }
      const menus = new Map<string, MenuRow>()
      for (const p of dbProducts) {
        const raw = (p as { menus?: MenuRow | MenuRow[] | null }).menus
        const m = (Array.isArray(raw) ? raw[0] : raw) ?? null
        if (!m || m.is_active === false) {
          return NextResponse.json({ error: 'One or more items are no longer available' }, { status: 409 })
        }
        menus.set(m.id, m)
      }
      // One order, one menu: its multiplier prices every line, and the menu the
      // page said it showed must be that menu.
      if (menus.size !== 1) {
        return NextResponse.json({ error: 'All items must come from the same menu' }, { status: 400 })
      }
      const [orderMenu] = menus.values()
      if (rawMenuId && rawMenuId !== orderMenu.id) {
        return NextResponse.json({ error: 'Items do not belong to this menu' }, { status: 400 })
      }

      // SEED-019: a private menu is shown (with multiplied prices) only to a
      // phone-verified session, so a guest order on it must come from one. The
      // check follows the products' own menu, so leaving menu_id out of the
      // request cannot skip it. Staff orders may always use it.
      const sessionCustomer = isStaffOrder ? null : await verifiedOrderCustomer(tenant_id)
      if (orderMenu.is_private === true && !isStaffOrder && !sessionCustomer?.phoneE164) {
        return NextResponse.json({ error: 'This menu requires signing in' }, { status: 403 })
      }
      const priceMultiplier = orderMenu.price_multiplier && Number(orderMenu.price_multiplier) > 0 ? Number(orderMenu.price_multiplier) : 1

      const [groupsResult, ingredientsResult] = await Promise.all([
        owned ? owned.optionGroups(productIds) : service!
          .from('product_option_groups')
          .select('id, product_id, name, type, required, min_selections, max_selections, position, product_options(id, name, base_price, price_modifier, is_available)')
          .in('product_id', productIds)
          .order('position'),
        owned ? owned.ingredients(productIds) : service!
          .from('product_ingredients')
          .select('product_id, ingredient_id, extra_price_override, add_price_override, ingredients(name, default_extra_price, default_add_price)')
          .in('product_id', productIds),
      ])
      if (groupsResult.error || ingredientsResult.error) {
        log.error('orders.catalog_fetch_error', { err: groupsResult.error ?? ingredientsResult.error })
        return NextResponse.json({ error: 'Failed to validate the menu, please try again' }, { status: 503 })
      }

      const groupsByProduct = new Map<string, OrderPriceGroup[]>()
      for (const g of (groupsResult.data ?? []) as Array<{ id: string; product_id: string; name: string; type: string; required: boolean | null; min_selections: number | null; max_selections: number | null; position: number; product_options?: Array<{ id: string; name: string; base_price: number | null; price_modifier: number; is_available: boolean | null }> }>) {
        const arr = groupsByProduct.get(g.product_id) ?? []
        arr.push({
          id: g.id,
          name: g.name,
          type: g.type,
          required: g.required,
          min_selections: g.min_selections,
          max_selections: g.max_selections,
          position: g.position,
          options: (g.product_options ?? []).map((o) => ({ id: o.id, name: o.name, base_price: o.base_price, price_modifier: Number(o.price_modifier ?? 0), is_available: o.is_available })),
        })
        groupsByProduct.set(g.product_id, arr)
      }

      const ingredientPricesByProduct = new Map<string, Map<string, IngredientPrice>>()
      for (const pi of (ingredientsResult.data ?? []) as Array<{ product_id: string; ingredient_id: string; extra_price_override: number | null; add_price_override: number | null; ingredients?: { name?: string; default_extra_price?: number; default_add_price?: number } | null }>) {
        const m = ingredientPricesByProduct.get(pi.product_id) ?? new Map<string, IngredientPrice>()
        m.set(pi.ingredient_id, {
          name: pi.ingredients?.name ?? 'Ingredient',
          extra: Number(pi.extra_price_override ?? pi.ingredients?.default_extra_price ?? 0),
          add: Number(pi.add_price_override ?? pi.ingredients?.default_add_price ?? 0),
        })
        ingredientPricesByProduct.set(pi.product_id, m)
      }

      // ── Price every line from the catalog ──────────────────────────────────────
      // Name, option labels and price all come from the database. The multiplier
      // is applied exactly once, to the whole unit (dish, options, ingredients),
      // rounded to cents: the rule the menu page displays.
      const productById = new Map(dbProducts.map((p) => [p.id, p]))
      let trustedItems: Array<{
        product_id: string
        product_name: string
        quantity: number
        unit_cents: number
        notes: string | null
        selected_options: Record<string, string> | null
        ingredient_modifications: IngredientModifications | null
        added_via: 'upsell' | 'chat' | null
      }>
      try {
        trustedItems = acceptedItems.map((item) => {
          const product = productById.get(item.product_id)!
          let options
          try {
            options = resolveOptionSelection(Number(product.price), item.editor_state, groupsByProduct.get(item.product_id) ?? [])
            if (owned) assertUnambiguousOrderOptionPricing(Number(product.price), item.editor_state, groupsByProduct.get(item.product_id) ?? [])
          } catch (e) {
            if (e instanceof OptionSelectionError) throw new OrderRejected(400, `${product.name}: ${e.message}`)
            throw e
          }
          const ingredients = resolveIngredients(item.ingredient_modifications, ingredientPricesByProduct.get(item.product_id) ?? new Map())
          const baseCents = Math.max(0, toCents(options.unit + ingredients.delta))
          return {
            product_id: item.product_id,
            product_name: product.name as string,
            quantity: item.quantity,
            unit_cents: priceMultiplier !== 1 ? Math.round(baseCents * priceMultiplier) : baseCents,
            notes: sanitizeNote(item.notes),
            selected_options: Object.keys(options.labels).length ? options.labels : null,
            ingredient_modifications: ingredients.modifications,
            added_via: item.added_via === 'upsell' || item.added_via === 'chat' ? item.added_via : null,
          }
        })
      } catch (e) {
        if (e instanceof OrderRejected) return NextResponse.json({ error: e.message }, { status: e.status })
        throw e
      }

      const subtotalCents = trustedItems.reduce((sum, item) => sum + item.unit_cents * item.quantity, 0)

      let deliveryFeeCents = orderType === 'delivery'
        ? Number(settings?.delivery_fee_cents ?? 0)
        : 0
      let resolvedZoneId: string | null = null

      // Own-delivery rules (zones only, minimum per zone), once the schema step ran; staff orders are exempt.
      const deliveryRules: DeliveryRulesState = orderType === 'delivery' && !isStaffOrder
        ? await (owned ? owned.deliveryRules() : legacyDeliveryRules(service!, tenant_id))
        : DELIVERY_RULES_NOT_READY
      const cleanZip = rawDeliveryZipcode?.trim().replace(/\D/g, '') ?? ''

      if (orderType === 'delivery' && (cleanZip || deliveryRules.zonesOnly)) {
        const { data: activeZones, error: zonesError } = owned ? await owned.deliveryZones() : await service!
          .from('delivery_zones')
          .select('id, fee_cents, zipcode_prefixes')
          .eq('tenant_id', tenant_id)
          .eq('is_active', true)
        if (zonesError) {
          log.error('orders.zones_fetch_error', { err: zonesError })
          return NextResponse.json({ error: 'Failed to validate the delivery area, please try again' }, { status: 503 })
        }
        const matches = cleanZip ? (activeZones ?? []).filter(z =>
          (z.zipcode_prefixes as string[]).some(p => cleanZip.startsWith(p))
        ) : []
        // The former query has no ordering contract for overlapping zones.
        // An independent restore must not silently choose a different fee.
        if (owned && matches.length > 1) throw new OrderDataError(503, 'Delivery area configuration must be verified')
        const matched = matches[0]
        if (matched) {
          deliveryFeeCents = matched.fee_cents
          resolvedZoneId = matched.id
        }
        const violation = deliveryRuleViolation({ rules: deliveryRules, zonesCount: (activeZones ?? []).length, matchedZoneId: resolvedZoneId, subtotalCents })
        if (violation) return NextResponse.json({ error: violation.error, code: violation.code }, { status: 400 })
      }

      // Sales tax and one promo code (guest checkout only, and only once the schema
      // step ran). The client sends the code, never an amount: the discount, the tax
      // and the total are decided here from the restaurant's own rows.
      const typedPromo = rawPromoCode?.trim() ? rawPromoCode : null
      const promoCode = typedPromo ? normalizePromoCode(typedPromo) : null
      const taxPromo: TaxPromoState = capabilities.guestOrdering
        ? await (owned ? owned.taxPromo(promoCode) : legacyTaxPromo(service!, tenant_id, promoCode))
        : TAX_PROMO_NOT_READY
      if (typedPromo && !taxPromo.ready) {
        return NextResponse.json({ error: 'Promo codes are not available for this restaurant' }, { status: 400 })
      }
      if (typedPromo && (!promoCode || promoRejection(taxPromo.promo, new Date()))) {
        return NextResponse.json({ error: 'This promo code is not valid', code: 'promo_invalid' }, { status: 400 })
      }
      // Loyalty reward (signed-in guest checkout on the owned database, once the schema step ran).
      // It is the order's one discount: a fixed amount capped at the items subtotal, applied before tax
      // exactly like a promo. The balance is re-checked under a lock inside the transaction below.
      let redeemPoints = 0
      let rewardPromo: PromoCodeRow | null = null
      if (rawUseLoyaltyReward === true) {
        const loyalty: LoyaltyState = owned && !isStaffOrder && capabilities.guestOrdering && taxPromo.ready
          ? await owned.loyaltyState(sessionCustomer?.id ?? null)
          : LOYALTY_NOT_READY
        const rejection = redeemRejection({ state: loyalty, signedIn: !!sessionCustomer, promoTyped: !!typedPromo })
        if (rejection) return NextResponse.json({ error: REDEEM_MESSAGES[rejection].error, code: `loyalty_${rejection}` }, { status: REDEEM_MESSAGES[rejection].status })
        redeemPoints = loyalty.rewardPoints
        rewardPromo = { id: 'loyalty', code: 'LOYALTY', kind: 'fixed', value: rewardDiscountCents(subtotalCents, loyalty.rewardCents), starts_at: null, ends_at: null, is_active: true }
      }
      const priced = priceOrder({ subtotalCents, promo: rewardPromo ?? (typedPromo ? taxPromo.promo : null), taxBps: taxPromo.taxBps, deliveryFeeCents, tipCents })
      const totalCents = priced.totalCents
      if (terminalReader && (totalCents < TERMINAL_MIN_MINOR || totalCents > TERMINAL_MAX_MINOR)) {
        return NextResponse.json({ error: 'The order total is outside the simulated card payment range' }, { status: 422 })
      }
      if (pixPilot && (totalCents < PIX_MIN_MINOR || totalCents > PIX_MAX_MINOR)) {
        return NextResponse.json({ error: 'The order total is outside the simulated Pix payment range' }, { status: 422 })
      }
      const storesBreakdown = taxPromo.ready && (priced.discountCents > 0 || priced.taxCents > 0)
      const appliedPromoCode = priced.discountCents > 0 && !rewardPromo ? taxPromo.promo!.code : null

      // Scheduled orders (guest checkout only, and only once the schema step ran): the
      // time, the opening hours and the dishes' notice are all re-checked here.
      const scheduling: SchedulingState = !isStaffOrder && capabilities.guestOrdering
        ? await (owned ? owned.scheduling(productIds) : legacyScheduling(service!, tenant_id, productIds))
        : SCHEDULING_NOT_READY
      const schedule = resolveScheduledFor({ scheduledFor: rawScheduledFor, now: new Date(), state: scheduling, guestOrdering: !isStaffOrder && capabilities.guestOrdering })
      if ('error' in schedule) return NextResponse.json({ error: schedule.error, code: 'schedule_invalid' }, { status: schedule.status })
      const scheduledFor = schedule.scheduledFor

      const orderRow = {
        tenant_id,
        customer_name: customerName,
        customer_phone: customer_phone.trim(),
        // Legacy key, kept for old reports; it grants no access (src/lib/phone.ts).
        customer_phone_key: phoneMatchKey(customer_phone),
        // Identity (EX-07): the verified account placing it, and the typed number
        // in E.164 only when derivable without guessing (restaurant's country).
        customer_id: sessionCustomer?.id ?? null,
        customer_phone_e164: toE164(customer_phone, settings?.country),
        status: initialStatus,
        total: fromCents(totalCents),
        // Snapshot of what was charged: items, delivery, currency at order time.
        subtotal: fromCents(subtotalCents),
        delivery_fee_cents: deliveryFeeCents,
        currency: settings?.currency ?? null,
        order_type: orderType,
        delivery_address: deliveryAddress,
        delivery_street: orderType === 'delivery' ? (deliveryStreet || null) : null,
        delivery_complement: orderType === 'delivery' ? (rawDeliveryComplement?.trim() || null) : null,
        delivery_zipcode: orderType === 'delivery' ? (rawDeliveryZipcode?.trim() || null) : null,
        delivery_city: orderType === 'delivery' ? (rawDeliveryCity?.trim() || null) : null,
        delivery_notes: orderType === 'delivery' ? (rawDeliveryNotes?.trim() || null) : null,
        delivery_zone_id: resolvedZoneId,
        location_id: locationId,
        tip_cents: tipCents,
        table_name: tableName,
        table_id: tableId,
        analytics_session_id: analyticsSessionId,
      }
      const itemRows = trustedItems.map(({ unit_cents, ...item }) => ({ ...item, unit_price: fromCents(unit_cents) }))

      // Order and items in one transaction (the kitchen never sees a header
      // without its items); the same Idempotency-Key with the same order returns
      // the first order instead of creating a second one.
      const trustedOrder = {
        ...orderRow,
        idempotency_key: idempotencyKey,
        request_fingerprint: idempotencyKey ? orderFingerprint({ order: orderRow, items: itemRows, ...(sharedCheck ? { table_check_id: sharedCheck.id } : {}), ...(terminalReader ? { counter_terminal: true } : {}), ...(pixPilot ? { counter_pix: true } : {}), ...(storesBreakdown ? { pricing: { discount: priced.discountCents, tax: priced.taxCents, promo: appliedPromoCode, ...(redeemPoints > 0 ? { loyalty_points: redeemPoints } : {}) } } : {}), ...(scheduledFor ? { scheduled_for: scheduledFor } : {}) }) : null,
      }
      const { data: created, error: createError } = owned ? await owned.create(trustedOrder, itemRows, sessionCustomer?.id ?? null) : await service!.rpc('create_order_with_items', {
        p_order: trustedOrder,
        p_items: itemRows,
      })

      if (createError || !created) {
        if (createError?.code === 'P0409') {
          return NextResponse.json({ error: 'This checkout was already used for a different order' }, { status: 409 })
        }
        log.error('orders.create_error', { err: createError })
        return NextResponse.json({ error: 'Failed to create order' }, { status: 500 })
      }
      const order = created as { id: string; status: string; total: number | string; order_type: string; replayed: boolean }
      if (sharedCheck && owned) await owned.attachSharedCheck(order.id, sharedCheck.id, order.replayed)

      // The order function predates the breakdown columns: write them right after,
      // inside the owned transaction (a failure rolls the order back).
      if (storesBreakdown && !order.replayed) {
        const values = { discountCents: priced.discountCents, taxCents: priced.taxCents, promoCode: appliedPromoCode }
        if (owned) await owned.recordTaxPromo(order.id, values)
        else {
          const { error: breakdownError } = await legacyRecordTaxPromo(service!, tenant_id, order.id, values)
          if (breakdownError) log.error('orders.tax_promo_record_error', { err: breakdownError, order_id: order.id })
        }
      }

      // Spend the points on the order just created. A short balance throws 409 and rolls the whole order back.
      if (redeemPoints > 0 && !order.replayed) await owned!.recordLoyaltyRedeem(order.id, sessionCustomer!.id, redeemPoints)

      // Same for the scheduled time: written right after, rolled back with the order on failure.
      if (scheduledFor && !order.replayed) {
        if (owned) await owned.recordScheduledFor(order.id, scheduledFor)
        else {
          const { error: scheduleError } = await legacyRecordScheduledFor(service!, tenant_id, order.id, scheduledFor)
          if (scheduleError) log.error('orders.scheduled_for_record_error', { err: scheduleError, order_id: order.id })
        }
      }

      // Receipt email and marketing opt-ins, once the schema step ran (a guest-checkout feature).
      const contact = resolveContact({ email: customerEmail, language: rawCustomerLanguage, phone: customer_phone, smsOptIn: rawSmsOptIn, emailOptIn: rawEmailOptIn })
      if (!isStaffOrder && capabilities.guestOrdering && hasContactValues(contact) && !order.replayed) {
        if (owned) { if (await owned.contactReady()) await owned.recordContact(order.id, contact) }
        else if (await legacyContactReady(service!)) {
          const { error: contactError } = await legacyRecordContact(service!, tenant_id, order.id, contact)
          if (contactError) log.error('orders.contact_record_error', { err: contactError, order_id: order.id })
        }
        if (contact.email) afterCommit.email = { tenantId: tenant_id, orderId: order.id, requiresPayment }
      }

      if (analyticsSessionId && !order.replayed) {
        if (owned) await owned.recordAnalytics(order.id, 'order_created')
        else await recordTrustedOrderAnalyticsEvent(order.id, 'order_created')
      }

      if (terminalReader && owned) await owned.attachTerminalAttempt(order.id, terminalReader.locationId, terminalReader, order.replayed)
      if (pixPilot && owned) await owned.attachPixAttempt(order.id, pixPilot.locationId, order.replayed)

      if (owned && !requiresPayment && posSandboxSelected()) await owned.enqueuePosSandbox(order.id)
      return NextResponse.json({
        id: order.id, status: order.status, total: Number(order.total), order_type: order.order_type,
        requires_payment: requiresPayment, ...(sharedCheck ? { on_table_check: true } : {}), ...(terminalReader ? { counter_terminal: true } : {}), ...(pixPilot ? { counter_pix: true } : {}),
      })
    }
    const response = ordersDataOwned() ? await withOwnedOrders(parsed.data.tenant_id, true, checkout) : await checkout()
    if (ordersDataOwned() && response.ok) schedulePosSandbox(parsed.data.tenant_id)
    // "Order received" now only when nothing is left to pay; card orders send it when the payment is confirmed.
    if (afterCommit.email && !afterCommit.email.requiresPayment && response.ok) await notifyOrderEmail(afterCommit.email.tenantId, afterCommit.email.orderId, 'received')
    return response
  } catch (error) {
    if (error instanceof OwnedAuthenticationUnavailable) return NextResponse.json({ error: error.message },{ status: 503 })
    if (error instanceof OrderDataError) return NextResponse.json({ error: error.message }, { status: error.status })
    log.error('orders.error', { err: error })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

async function handleGET() {
  try {
    // P0-07 fix: require auth, derive tenant from session, never trust query
    // string. Forbid customer-role accounts.
    const effective = await getEffectiveTenant()
    if (!effective) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (effective.role === 'customer') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (ordersDataOwned()) return await withOwnedOrders(effective.tenantId, false, async owned => {
      const capabilities = await owned.capabilities()
      if (!capabilities.kds) return NextResponse.json({ error: 'The kitchen display is part of the Menu + Orders plan' }, { status: 403 })
      const { data: orders } = await owned.list(effective)
      return NextResponse.json({ orders })
    })
    const service = await createServiceClient()
    const capabilities = await getTenantCapabilities(effective.tenantId, undefined, service)
    if (!capabilities.kds) {
      return NextResponse.json({ error: 'The kitchen display is part of the Menu + Orders plan' }, { status: 403 })
    }

    return NextResponse.json({ orders: await readLegacyKdsOrders(service, effective.tenantId) })
  } catch (error) {
    if (error instanceof OrderDataError) return NextResponse.json({ error: error.message }, { status: error.status })
    log.error('orders.fetch_error', { err: error })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export const POST = withApi('POST /api/orders', handlePOST)
export const GET = withApi('GET /api/orders', handleGET)
