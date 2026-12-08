import { randomUUID } from 'node:crypto'
import { canKitchenMove, isOrderStatus, type OrderStatus } from '../orders/status-machine'
import { resolveTenantCapabilities, type ServiceSettings } from '../service-modes'
import { resolveOptionSelection, type OptionSelectionState, type ServerOptionGroup } from '../menu/option-pricing'
import { TAX_PROMO_NOT_READY, TAX_PROMO_READY_SQL, type PromoCodeRow, type TaxPromoState } from '../orders/tax-promo'
import { loyaltyReady, readLoyaltyState, redeemLoyalty, settleLoyalty } from './loyalty'
import type { LoyaltyState } from '../orders/loyalty'
import { DELIVERY_RULES_NOT_READY, DELIVERY_RULES_READY_SQL, type DeliveryRulesState } from '../orders/delivery-rules'
import { CHECKOUT_FIELDS_READY_SQL, CHECKOUT_FIELDS_SQL, DEFAULT_CHECKOUT_FIELDS, checkoutFieldsFrom, type CheckoutFields } from '../orders/checkout-fields'
import { SCHEDULING_NOT_READY, SCHEDULING_READY_SQL, schedulingTimeZone, type Hours, type SchedulingState } from '../orders/scheduled-orders'
import { CONTACT_READY_SQL, buildOptedInContacts, type OptInOrderRow, type OrderContactValues } from '../orders/order-contact'
import { EMAIL_COLUMN, EMAIL_STATUSES, buildEmailData } from '../orders/order-email-data'
import { KDS_HISTORY_LIMIT, KDS_WORK_LIMIT, KDS_WORK_LIMIT_MESSAGE, KDS_WORK_STATUSES, kdsHistoryCutoff, sortKdsOrders } from '../orders/kds-order-list'
import { restaurantTableLocationReady } from './restaurant-table-locations'
import { restaurantPosLocale, type PosLocale } from '../orders/pos-locale'
import { lockTableCheckForOrder, readTableCheckBalance, tableCheckSchemaReady } from './pos-table-checks'
import { reserveTerminalAttempt, terminalAttemptSchemaReady } from './pos-terminal-attempts'
import { reservePixAttempt, pixAttemptSchemaReady } from './pos-pix-attempts'
import { COUNTER_TENDER_COLUMNS } from '../orders/counter-tender'
import type { OrderEmailData, OrderEmailKind } from '../orders/order-emails'
import type { Order, OrderItem, UserRole } from '@/types/database'
import { posSandboxSelected } from '../pos/security'
import { enqueueSandboxOrder } from './pos'

export type OrderQuery = (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
export type OrderContext = { tenantId: string; role: UserRole }
type Result<T> = { data: T; error: { code?: string } | null }
type Settings = ServiceSettings & { delivery_fee_cents?: number | null; currency?: string | null; country?: string | null;
  amber_threshold_minutes?: number | null; red_threshold_minutes?: number | null; region?: string | null }
type Product = { id: string; tenant_id: string; name: string; price: number; is_available: boolean | null; menu_id: string;
  menus: { id: string; is_active: boolean | null; is_private: boolean | null; price_multiplier: number | null } }
export type CreatedOrder = { id: string; status: string; total: number | string; order_type: string; replayed: boolean }
export type KdsOrder = Order & { order_items: OrderItem[] }
export type KdsLocation = { id: string; name: string; slug: string }
export type KdsBootstrap = {
  orders: KdsOrder[]
  ordersError: string | null
  locations: KdsLocation[]
  capabilities: ReturnType<typeof resolveTenantCapabilities>
  amberThreshold: number
  redThreshold: number
  currency: string
  locale: PosLocale
  /** The restaurant's time zone (from its profile), for scheduled orders; null when unknown. */
  timeZone: string | null
  /** The restaurant's name, for the printed kitchen ticket. */
  restaurantName: string | null
}
export class OrderDataError extends Error {
  constructor(public status: number, message: string, readonly code?: string) { super(message) }
}
export const ordersDataOwned = (env: Record<string, string | undefined> = process.env) => env.OWNED_ORDER_DATA_ENABLED === 'true'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const ORDER_RPC_BODY_SHA256 = 'b579f7885163e682b14649dca2d4fa7b7edb59a7626171d6a6b0fee082d20c75'
export type OrderPriceGroup = ServerOptionGroup & { position: number }

/** Equal positions have no legacy ordering contract. Permit only commuting selected effects. */
export function assertUnambiguousOrderOptionPricing(basePrice: number, editor: OptionSelectionState | null | undefined, groups: OrderPriceGroup[]) {
  const buckets = new Map<number, OrderPriceGroup[]>()
  for (const group of groups) {
    if (!Number.isInteger(group.position)) throw new OrderDataError(503, 'Option ordering must be verified')
    const bucket = buckets.get(group.position) ?? []
    bucket.push(group); buckets.set(group.position, bucket)
  }
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    const resets: number[] = [], additions: number[] = [], labels = new Map<string, string>()
    for (const group of bucket) {
      const selectedSingle = editor?.singleSelections?.[group.id]
      const selectedHalf = editor?.halfSelections?.[group.id]
      const selection = {
        singleSelections: selectedSingle ? { [group.id]: selectedSingle } : {},
        halfSelections: selectedHalf ? { [group.id]: selectedHalf } : {},
        multiSelections: editor?.multiSelections?.[group.id] ? { [group.id]: editor.multiSelections[group.id] } : {},
      }
      const resolved = resolveOptionSelection(basePrice, selection, [group])
      const singleOption = group.options.find(option => option.id === selectedSingle)
      const resetsPrice = (group.type === 'single' && selectedSingle && singleOption?.base_price != null)
        || (group.type === 'half_and_half' && selectedHalf?.half1 && selectedHalf?.half2)
      if (resetsPrice) resets.push(resolved.unit)
      else additions.push(resolved.unit - basePrice)
      for (const [key, value] of Object.entries(resolved.labels)) {
        if (labels.has(key) && labels.get(key) !== value) throw new OrderDataError(503, 'Option ordering must be verified')
        labels.set(key, value)
      }
    }
    // Additions commute; two resets commute only at the same value. A reset
    // and a nonzero addition do not commute, so a UUID tie-break cannot price them.
    if (resets.some(value => !Number.isFinite(value)) || additions.some(value => !Number.isFinite(value))
      || (resets.length > 0 && (new Set(resets).size > 1 || additions.some(value => value !== 0)))) {
      throw new OrderDataError(503, 'Option ordering must be verified')
    }
  }
}
export const ORDER_COLUMNS = 'id tenant_id customer_name customer_phone customer_phone_key customer_id customer_phone_e164 customer_linked_at customer_link_method status total subtotal currency delivery_fee_cents payment_intent_id order_type delivery_address delivery_street delivery_complement delivery_zipcode delivery_city delivery_notes delivery_zone_id location_id tip_cents table_name table_id analytics_session_id notes created_at updated_at'
/** Order columns that exist once docs/owned-schema/20261116130000_tax_and_promo_codes.sql ran. */
export const TAX_PROMO_ORDER_COLUMNS = ' discount_cents tax_cents promo_code'
/** Order column that exists once docs/owned-schema/20261116170000_loyalty.sql ran. */
export const LOYALTY_ORDER_COLUMNS = ' loyalty_points_redeemed'
/** Order column that exists once docs/owned-schema/20261116140000_scheduled_orders.sql ran. */
export const SCHEDULED_ORDER_COLUMNS = ' scheduled_for'

export async function orderPaymentEvidenceColumns(query: OrderQuery) {
  const columns = ['payment_confirmed_at', 'cash_collection_id', 'cash_refunded_minor', 'pos_table_check_id', ...COUNTER_TENDER_COLUMNS]
  const result = await query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public'
    AND table_name='orders' AND column_name=ANY($1::text[])`, [columns])
  return columns.filter(column => result.rows.some(row => row.column_name === column))
}
export const ITEM_COLUMNS = 'id order_id product_id product_name quantity unit_price selected_options notes ingredient_modifications added_via'
const SETTINGS_COLUMNS = 'orders_enabled direct_orders_enabled table_management_enabled whatsapp_orders_enabled whatsapp tips_enabled item_notes_enabled ingredient_customization_enabled dine_in_enabled pickup_enabled delivery_enabled upsell_enabled delivery_fee_cents currency country amber_threshold_minutes red_threshold_minutes region'
const orderFields = new Set(('tenant_id customer_name customer_phone customer_phone_key customer_id customer_phone_e164 status total subtotal currency delivery_fee_cents order_type delivery_address delivery_street delivery_complement delivery_zipcode delivery_city delivery_notes delivery_zone_id location_id tip_cents table_name table_id analytics_session_id idempotency_key request_fingerprint').split(' '))
const itemFields = new Set('product_id product_name quantity unit_price notes selected_options ingredient_modifications added_via'.split(' '))
const projected = (columns: string, alias: string) => `to_jsonb((SELECT projected FROM (SELECT ${columns.split(' ').map(c => `${alias}.${c}`).join(', ')}) projected))`
const ok = <T>(data: T): Result<T> => ({ data, error: null })
function tenant(value: string) { if (!UUID.test(value)) throw new OrderDataError(400, 'Invalid tenant') }
function staff(context: OrderContext, tenantId: string) {
  if (context.tenantId !== tenantId || !['superadmin', 'store-admin', 'store-staff'].includes(context.role)) throw new OrderDataError(403, 'Forbidden')
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
function rows<T>(result: { rows: Record<string, unknown>[] }, maximum: number): T[] {
  if (result.rows.length > maximum || result.rows.some(({ row }) => !object(row))) throw new OrderDataError(503, 'Order data is unavailable')
  return result.rows.map(({ row }) => row as T)
}

/** Inspect the restored function; runtime never creates functions or grants itself privileges. */
export async function assertOrderRpcCompatibility(query: OrderQuery) {
  const result = await query(`SELECT p.prosecdef AS security_definer, p.proretset AS returns_set,
    p.pronargdefaults AS argument_defaults, p.proargnames AS argument_names, p.proconfig AS settings,
    l.lanname AS language, p.prorettype='jsonb'::regtype AS returns_jsonb,
    p.proargtypes='3802 3802'::oidvector AS jsonb_arguments, p.provolatile='v' AS volatile,
    encode(sha256(convert_to(replace(p.prosrc,E'\\r\\n',E'\\n'),'UTF8')),'hex') AS body_sha256,
    has_function_privilege(current_user,p.oid,'EXECUTE') AS executable,
    NOT row_security_active('public.orders'::regclass) AND NOT row_security_active('public.order_items'::regclass) AS independent_of_auth_rls,
    EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
      WHERE c.oid=to_regclass('public.orders_tenant_idempotency_key') AND i.indrelid='public.orders'::regclass
      AND i.indisunique AND i.indisvalid AND i.indisready AND i.indnatts=2 AND i.indexprs IS NULL
      AND pg_get_expr(i.indpred,i.indrelid)='(idempotency_key IS NOT NULL)'
      AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality) FROM unnest(i.indkey) WITH ORDINALITY k(attnum,ordinality)
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum)=ARRAY['tenant_id','idempotency_key']) AS idempotency_index
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
    WHERE n.nspname='public' AND p.proname='create_order_with_items' LIMIT 2`)
  const row = result.rows[0]
  if (result.rows.length !== 1 || !row || row.security_definer !== false || row.returns_set !== false
    || row.argument_defaults !== 0 || JSON.stringify(row.argument_names) !== '["p_order","p_items"]'
    || JSON.stringify(row.settings) !== '["search_path=public"]' || row.language !== 'plpgsql'
    || row.returns_jsonb !== true || row.jsonb_arguments !== true || row.volatile !== true
    || row.body_sha256 !== ORDER_RPC_BODY_SHA256 || row.executable !== true || row.independent_of_auth_rls !== true
    || row.idempotency_index !== true) throw new OrderDataError(503, 'Order database compatibility must be verified')
}

/** One authorized tenant and one bounded transaction; no generic SQL/Data API facade. */
export class OwnedOrderRepository {
  constructor(private query: OrderQuery, readonly tenantId: string) { tenant(tenantId) }
  async enqueuePosSandbox(orderId: string) {
    if (posSandboxSelected()) await enqueueSandboxOrder(this.query, this.tenantId, orderId)
  }
  async tenantSettings() {
    return ok(rows<{ id: string; is_active: boolean; name?: string | null; tenant_settings: Settings | null }>(await this.query(`SELECT
      jsonb_build_object('id',t.id,'is_active',t.is_active,'name',t.name,'tenant_settings',CASE WHEN s.tenant_id IS NULL THEN NULL ELSE ${projected(SETTINGS_COLUMNS, 's')} END) AS row
      FROM public.tenants t LEFT JOIN public.tenant_settings s ON s.tenant_id=t.id WHERE t.id=$1 AND t.is_active=true LIMIT 1`, [this.tenantId]), 1)[0] ?? null)
  }
  async locations() {
    return ok(rows<KdsLocation>(await this.query(`SELECT ${projected('id name slug', 'l')} AS row FROM public.locations l
      WHERE l.tenant_id=$1 AND l.is_active=true ORDER BY l.created_at ASC LIMIT 1001`, [this.tenantId]), 1000))
  }
  async kdsBootstrap(context: OrderContext, cutoff = kdsHistoryCutoff()): Promise<KdsBootstrap> {
    staff(context, this.tenantId)
    const tenant = (await this.tenantSettings()).data
    if (!tenant?.is_active) throw new OrderDataError(404, 'Tenant not available')
    const settings = tenant.tenant_settings
    const capabilities = await this.capabilities(settings)
    let orders: KdsOrder[] = []
    let ordersError: string | null = null
    if (capabilities.kds) {
      try {
        orders = (await this.list(context, cutoff)).data
      } catch (error) {
        if (!(error instanceof OrderDataError) || error.status !== 503) throw error
        ordersError = error.message
      }
    }
    const locations = await this.locations()
    const threshold = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
    return {
      orders,
      ordersError,
      locations: locations.data,
      capabilities,
      amberThreshold: threshold(settings?.amber_threshold_minutes, 10),
      redThreshold: threshold(settings?.red_threshold_minutes, 20),
      currency: typeof settings?.currency === 'string' ? settings.currency : 'USD',
      locale: restaurantPosLocale(settings?.country, settings?.currency),
      timeZone: schedulingTimeZone({ country: settings?.country, region: settings?.region, currency: settings?.currency }),
      restaurantName: typeof tenant.name === 'string' ? tenant.name : null,
    }
  }
  async capabilities(settings?: Settings | null) {
    const source = await this.query(`SELECT CASE WHEN s.status IN ('active','trial') THEN p.features ELSE '[]'::jsonb END AS features
      FROM public.tenant_subscriptions s JOIN public.plans p ON p.id=s.plan_id
      JOIN public.tenants t ON t.id=s.tenant_id AND t.is_active=true WHERE s.tenant_id=$1 LIMIT 2`, [this.tenantId])
    if (source.rows.length > 1) throw new OrderDataError(503, 'Order subscription data is unavailable')
    const features = source.rows[0]?.features ?? []
    if (!Array.isArray(features) || features.some(f => typeof f !== 'string')) throw new OrderDataError(503, 'Order subscription data is unavailable')
    const resolved = settings === undefined ? (await this.tenantSettings()).data?.tenant_settings : settings
    return resolveTenantCapabilities(features, resolved)
  }
  async stripeEnabled() {
    const capabilities = await this.capabilities(null)
    if (!capabilities.plan.stripe) return false
    // Presence only: no Stripe credentials, SDK call or payment mutation.
    const result = await this.query('SELECT id FROM public.stripe_connections WHERE tenant_id=$1 AND is_active=true LIMIT 2', [this.tenantId])
    if (result.rows.length > 1) throw new OrderDataError(503, 'Order payment configuration is unavailable')
    return result.rows.length === 1
  }
  async analyticsSession(id: string) {
    await this.query('SAVEPOINT order_analytics_lookup')
    try {
      const session = rows<{ id: string; menu_id: string; location_id: string | null }>(await this.query(`SELECT ${projected('id menu_id location_id', 's')} AS row
        FROM public.menu_sessions s JOIN public.menus m ON m.id=s.menu_id AND m.tenant_id=$1
        WHERE s.tenant_id=$1 AND s.id=$2 LIMIT 1`, [this.tenantId, id]), 1)[0] ?? null
      await this.query('RELEASE SAVEPOINT order_analytics_lookup')
      return ok(session)
    } catch {
      // Optional attribution errors abort a PG transaction unless rolled back.
      // Retain the legacy behavior: no attribution, but checkout may continue.
      await this.query('ROLLBACK TO SAVEPOINT order_analytics_lookup')
      await this.query('RELEASE SAVEPOINT order_analytics_lookup')
      return ok(null)
    }
  }
  async location(id: string) {
    return ok(rows<{ id: string }>(await this.query(`SELECT jsonb_build_object('id',id) AS row FROM public.locations
      WHERE tenant_id=$1 AND id=$2 AND is_active=true LIMIT 1`, [this.tenantId, id]), 1)[0] ?? null)
  }
  async table(id: string) {
    const columns = await restaurantTableLocationReady(this.query) ? 'id name location_id' : 'id name'
    return ok(rows<{ id: string; name: string; location_id?: string | null }>(await this.query(`SELECT ${projected(columns, 't')} AS row FROM public.restaurant_tables t
      WHERE t.tenant_id=$1 AND t.id=$2 AND t.is_active=true LIMIT 1 FOR SHARE`, [this.tenantId, id]), 1)[0] ?? null)
  }
  async lockSharedCheck(input: { tableId: string; locationId: string | null; checkId?: string; token?: string; replayKey: string }) {
    if (!(await tableCheckSchemaReady(this.query))) throw new OrderDataError(503, 'Table checks are unavailable')
    try {
      return await lockTableCheckForOrder(this.query, { tenantId: this.tenantId, ...input })
    } catch (error) {
      if (!(error instanceof OrderDataError) || error.status !== 404) throw error
      const archive = await this.query("SELECT to_regclass('public.pos_table_check_retired_invites') IS NOT NULL AS ready")
      if (archive.rows[0]?.ready !== true) throw error
      // A moved table never accepts new rounds under an old invitation. The
      // existing idempotency key and original table authorize only a replay.
      const known = (await this.query(`SELECT c.id,c.currency,c.location_id AS "locationId",to_jsonb(c.closed_at) AS "closedAt"
        FROM public.orders o JOIN public.pos_table_checks c ON c.id=o.pos_table_check_id AND c.tenant_id=o.tenant_id
          AND c.location_id=o.location_id
        WHERE o.tenant_id=$1 AND ($2::uuid IS NULL OR o.location_id=$2) AND o.table_id=$3 AND o.idempotency_key=$4
          AND (($5::uuid IS NOT NULL AND c.id=$5) OR ($6::text IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.pos_table_check_retired_invites previous
            WHERE previous.check_id=c.id AND previous.tenant_id=o.tenant_id AND previous.location_id=o.location_id
              AND previous.table_id=o.table_id AND previous.token_digest=sha256(convert_to($6,'UTF8'))
          ))) FOR UPDATE OF c`,
      [this.tenantId, input.locationId, input.tableId, input.replayKey, input.checkId ?? null, input.token ?? null])).rows[0]
      if (typeof known?.id !== 'string' || typeof known.currency !== 'string' || typeof known.locationId !== 'string') throw error
      return { id: known.id, currency: known.currency, locationId: known.locationId, closedAt: typeof known.closedAt === 'string' ? known.closedAt : null }
    }
  }
  async attachSharedCheck(orderId: string, checkId: string, replayed: boolean) {
    if (replayed) {
      const result = await this.query('SELECT id FROM public.orders WHERE tenant_id=$1 AND id=$2 AND pos_table_check_id=$3',
        [this.tenantId, orderId, checkId])
      if (result.rows.length !== 1) throw new OrderDataError(409, 'This order attempt belongs to another check')
      return
    }
    const result = await this.query(`UPDATE public.orders SET pos_table_check_id=$3
      WHERE tenant_id=$1 AND id=$2 AND pos_table_check_id IS NULL RETURNING id`, [this.tenantId, orderId, checkId])
    if (result.rows.length !== 1) throw new OrderDataError(409, 'The order could not be linked to the table check')
  }
  async attachTerminalAttempt(orderId: string, locationId: string, config: { readerId: string; stripeLocationId: string }, replayed: boolean) {
    if (!(await terminalAttemptSchemaReady(this.query))) throw new OrderDataError(503, 'Simulated card orders are unavailable')
    await reserveTerminalAttempt(this.query, { tenantId: this.tenantId, locationId, orderId }, config, replayed)
  }

  async attachPixAttempt(orderId: string, locationId: string, replayed: boolean) {
    if (!(await pixAttemptSchemaReady(this.query))) throw new OrderDataError(503, 'Simulated Pix orders are unavailable')
    await reservePixAttempt(this.query, { tenantId: this.tenantId, locationId, orderId }, replayed)
  }

  async staffNeedsSharedCheck(tableId: string, locationId: string, replayKey: string | null) {
    if (!(await tableCheckSchemaReady(this.query))) return false
    const result = await this.query(`SELECT EXISTS (
      SELECT FROM public.pos_table_checks WHERE tenant_id=$1 AND location_id=$2 AND table_id=$3 AND closed_at IS NULL
    ) AND NOT EXISTS (
      SELECT FROM public.orders WHERE tenant_id=$1 AND location_id=$2 AND table_id=$3 AND idempotency_key=$4 AND pos_table_check_id IS NULL
    ) AS required`, [this.tenantId, locationId, tableId, replayKey])
    return result.rows[0]?.required === true
  }
  async products(ids: string[]) {
    this.productIds(ids)
    return ok(rows<Product>(await this.query(`SELECT ${projected('id tenant_id name price is_available menu_id', 'p')}
      ||jsonb_build_object('menus',${projected('id is_active is_private price_multiplier', 'm')}) AS row
      FROM public.products p JOIN public.menus m ON m.id=p.menu_id AND m.tenant_id=$1
      WHERE p.tenant_id=$1 AND p.id=ANY($2::uuid[]) ORDER BY p.id FOR SHARE OF p,m`, [this.tenantId, ids]), 50))
  }
  async optionGroups(ids: string[]) {
    this.productIds(ids)
    return ok(rows<Record<string, unknown>>(await this.query(`SELECT ${projected('id product_id name type required min_selections max_selections position', 'g')}
      || jsonb_build_object('product_options',COALESCE((SELECT jsonb_agg(${projected('id name base_price price_modifier is_available', 'o')} ORDER BY o.position,o.id)
        FROM public.product_options o WHERE o.group_id=g.id AND o.tenant_id=$1),'[]'::jsonb)) AS row
      FROM public.product_option_groups g JOIN public.products p ON p.id=g.product_id AND p.tenant_id=$1
      WHERE g.tenant_id=$1 AND g.product_id=ANY($2::uuid[]) ORDER BY g.position,g.id LIMIT 1001`, [this.tenantId, ids]), 1000))
  }
  async ingredients(ids: string[]) {
    this.productIds(ids)
    return ok(rows<Record<string, unknown>>(await this.query(`SELECT ${projected('product_id ingredient_id extra_price_override add_price_override', 'pi')}
      ||jsonb_build_object('ingredients',${projected('name default_extra_price default_add_price', 'i')}) AS row
      FROM public.product_ingredients pi JOIN public.ingredients i ON i.id=pi.ingredient_id AND i.tenant_id=$1
      JOIN public.products p ON p.id=pi.product_id AND p.tenant_id=$1
      WHERE pi.tenant_id=$1 AND pi.product_id=ANY($2::uuid[]) ORDER BY pi.product_id,pi.ingredient_id LIMIT 5001`, [this.tenantId, ids]), 5000))
  }
  async deliveryZones() {
    return ok(rows<{ id: string; fee_cents: number; zipcode_prefixes: string[] }>(await this.query(`SELECT ${projected('id fee_cents zipcode_prefixes', 'z')} AS row
      FROM public.delivery_zones z WHERE z.tenant_id=$1 AND z.is_active=true ORDER BY z.created_at,z.id LIMIT 1001`, [this.tenantId]), 1000))
  }
  async create(order: Record<string, unknown>, items: Array<Record<string, unknown>>, verifiedCustomerId: string | null): Promise<Result<CreatedOrder | null>> {
    if (Object.keys(order).some(key => !orderFields.has(key)) || order.tenant_id !== this.tenantId
      || order.customer_id !== verifiedCustomerId || (verifiedCustomerId !== null && !UUID.test(verifiedCustomerId))
      || !['pending', 'awaiting_payment'].includes(String(order.status)) || items.length < 1 || items.length > 50
      || items.some(item => Object.keys(item).some(key => !itemFields.has(key)) || !UUID.test(String(item.product_id))
        || !Number.isInteger(item.quantity) || Number(item.quantity) < 1 || Number(item.quantity) > 99)
      || JSON.stringify({ order, items }).length > 1048576) throw new OrderDataError(400, 'Invalid order')
    const ids = [...new Set(items.map(item => String(item.product_id)))]
    const products = (await this.products(ids)).data
    if (products.length !== ids.length || new Set(products.map(p => p.menu_id)).size !== 1
      || products.some(p => p.is_available === false || p.menus.is_active === false)) throw new OrderDataError(409, 'One or more items are no longer available')
    for (const [field, table] of [['location_id', 'locations'], ['table_id', 'restaurant_tables'], ['delivery_zone_id', 'delivery_zones'], ['analytics_session_id', 'menu_sessions']] as const) {
      if (order[field] === null || order[field] === undefined) continue
      if (!UUID.test(String(order[field]))) throw new OrderDataError(400, 'Invalid order reference')
      const found = await this.query(`SELECT id FROM public.${table} WHERE tenant_id=$1 AND id=$2${table === 'menu_sessions' ? '' : ' AND is_active=true'} LIMIT 1 FOR SHARE`, [this.tenantId, order[field]])
      if (found.rows.length !== 1) throw new OrderDataError(400, 'Invalid order reference')
    }
    await assertOrderRpcCompatibility(this.query)
    const created = rows<CreatedOrder>(await this.query('SELECT public.create_order_with_items($1::jsonb,$2::jsonb) AS row', [JSON.stringify(order), JSON.stringify(items)]), 1)[0]
    if (!created || !UUID.test(created.id) || !['pending','awaiting_payment','paid','payment_failed','preparing','ready','out_for_delivery','done','cancelled'].includes(created.status)
      || typeof created.replayed !== 'boolean') throw new OrderDataError(503, 'Order creation result is unavailable')
    return ok(created)
  }
  /** Whether the delivery-rules schema step ran; until it did, delivery behaves as before. */
  async deliveryRulesReady() {
    return (await this.query(DELIVERY_RULES_READY_SQL)).rows[0]?.ready === true
  }
  /** The "deliver only inside my zones" switch and each active zone's minimum order. */
  async deliveryRules(): Promise<DeliveryRulesState> {
    if (!(await this.deliveryRulesReady())) return DELIVERY_RULES_NOT_READY
    const settings = rows<{ delivery_zones_only: boolean }>(await this.query(`SELECT ${projected('delivery_zones_only', 's')} AS row
      FROM public.tenant_settings s WHERE s.tenant_id=$1 LIMIT 2`, [this.tenantId]), 1)[0]
    const zones = rows<{ id: string; min_order_cents: number }>(await this.query(`SELECT ${projected('id min_order_cents', 'z')} AS row
      FROM public.delivery_zones z WHERE z.tenant_id=$1 AND z.is_active=true ORDER BY z.created_at,z.id LIMIT 1001`, [this.tenantId]), 1000)
    const minByZone: Record<string, number> = {}
    for (const zone of zones) minByZone[zone.id] = Number.isInteger(zone.min_order_cents) ? zone.min_order_cents : 0
    return { ready: true, zonesOnly: settings?.delivery_zones_only === true, minByZone }
  }
  /** Name and receipt email modes at checkout; the defaults until the schema step ran. */
  async checkoutFields(): Promise<CheckoutFields> {
    if ((await this.query(CHECKOUT_FIELDS_READY_SQL)).rows[0]?.ready !== true) return DEFAULT_CHECKOUT_FIELDS
    return checkoutFieldsFrom(rows<Record<string, unknown>>(await this.query(CHECKOUT_FIELDS_SQL, [this.tenantId]), 1)[0])
  }
  /** Whether the tax and promo schema step ran; until it did, orders behave as before. */
  async taxPromoReady() {
    return (await this.query(TAX_PROMO_READY_SQL)).rows[0]?.ready === true
  }
  /** This restaurant's tax rate and the row of the typed code (null when no such code). */
  async taxPromo(code: string | null): Promise<TaxPromoState> {
    if (!(await this.taxPromoReady())) return TAX_PROMO_NOT_READY
    const settings = rows<{ tax_rate_bps: number }>(await this.query(`SELECT jsonb_build_object('tax_rate_bps',s.tax_rate_bps) AS row
      FROM public.tenant_settings s WHERE s.tenant_id=$1 LIMIT 2`, [this.tenantId]), 1)[0]
    const promo = code ? rows<PromoCodeRow>(await this.query(`SELECT ${projected('id code kind value starts_at ends_at is_active', 'p')} AS row
      FROM public.promo_codes p WHERE p.tenant_id=$1 AND p.code=$2 LIMIT 2`, [this.tenantId, code]), 1)[0] ?? null : null
    const taxBps = Number(settings?.tax_rate_bps ?? 0)
    return { ready: true, taxBps: Number.isInteger(taxBps) ? taxBps : 0, promo }
  }
  /** Stores the breakdown on the order just created, in the same transaction (the order function predates these columns). */
  async recordTaxPromo(orderId: string, values: { discountCents: number; taxCents: number; promoCode: string | null }) {
    if (!UUID.test(orderId)) throw new OrderDataError(400, 'Invalid order')
    const updated = await this.query('UPDATE public.orders SET discount_cents=$3,tax_cents=$4,promo_code=$5 WHERE tenant_id=$1 AND id=$2 RETURNING id',
      [this.tenantId, orderId, values.discountCents, values.taxCents, values.promoCode])
    if (updated.rows.length !== 1) throw new OrderDataError(503, 'Order creation result is unavailable')
  }
  /** The loyalty program and, for a signed-in customer, their balance (not ready until the schema step ran). */
  async loyaltyState(customerId: string | null): Promise<LoyaltyState> {
    return readLoyaltyState(this.query, this.tenantId, customerId)
  }
  /** Spends the points on the order just created; throws 409 (rolling the order back) when the balance is short. */
  async recordLoyaltyRedeem(orderId: string, customerId: string, points: number) {
    await redeemLoyalty(this.query, this.tenantId, orderId, customerId, points)
  }
  /** Earn on done, refund/reverse on cancelled; idempotent per order (see data/loyalty.ts). */
  async settleLoyalty(orderId: string, status: string) {
    return settleLoyalty(this.query, this.tenantId, orderId, status)
  }
  /** Whether the scheduled-orders schema step ran; until it did, orders behave as before. */
  async schedulingReady() {
    return (await this.query(SCHEDULING_READY_SQL)).rows[0]?.ready === true
  }
  /** Scheduling switch, hours, time zone, prep time and the longest notice among these products. */
  async scheduling(productIds: string[]): Promise<SchedulingState> {
    this.productIds(productIds)
    if (!(await this.schedulingReady())) return SCHEDULING_NOT_READY
    const settings = rows<{ scheduled_orders_enabled: boolean; business_hours: Hours; country: string | null; region: string | null; currency: string | null; pickup_eta_minutes: number | null }>(
      await this.query(`SELECT ${projected('scheduled_orders_enabled business_hours country region currency pickup_eta_minutes', 's')} AS row
      FROM public.tenant_settings s WHERE s.tenant_id=$1 LIMIT 2`, [this.tenantId]), 1)[0]
    const notice = (await this.query('SELECT coalesce(max(min_notice_minutes),0)::int AS notice FROM public.products WHERE tenant_id=$1 AND id=ANY($2::uuid[])', [this.tenantId, productIds])).rows[0]?.notice
    return {
      ready: true,
      enabled: settings?.scheduled_orders_enabled === true,
      hours: settings?.business_hours ?? null,
      timeZone: schedulingTimeZone({ country: settings?.country, region: settings?.region, currency: settings?.currency }),
      prepMinutes: Number(settings?.pickup_eta_minutes ?? 0) || 0,
      maxNoticeMinutes: Number.isInteger(notice) ? Number(notice) : 0,
    }
  }
  /** Stores the requested time on the order just created, in the same transaction (the order function predates this column). */
  async recordScheduledFor(orderId: string, scheduledFor: string) {
    if (!UUID.test(orderId) || !Number.isFinite(Date.parse(scheduledFor))) throw new OrderDataError(400, 'Invalid order')
    const updated = await this.query('UPDATE public.orders SET scheduled_for=$3::timestamptz WHERE tenant_id=$1 AND id=$2 RETURNING id', [this.tenantId, orderId, scheduledFor])
    if (updated.rows.length !== 1) throw new OrderDataError(503, 'Order creation result is unavailable')
  }
  /** Whether the order-contact schema step ran; until it did, no email or opt-in is stored or sent. */
  async contactReady() {
    return (await this.query(CONTACT_READY_SQL)).rows[0]?.ready === true
  }
  /** Stores the receipt email, language and opt-ins on the order just created, in the same transaction. */
  async recordContact(orderId: string, values: OrderContactValues) {
    if (!UUID.test(orderId)) throw new OrderDataError(400, 'Invalid order')
    const updated = await this.query(`UPDATE public.orders SET customer_email=$3,customer_language=$4,marketing_sms_opt_in=$5,marketing_email_opt_in=$6
      WHERE tenant_id=$1 AND id=$2 RETURNING id`, [this.tenantId, orderId, values.email, values.language, values.smsOptIn, values.emailOptIn])
    if (updated.rows.length !== 1) throw new OrderDataError(503, 'Order creation result is unavailable')
  }
  /**
   * Claims the order's email stamp (conditional UPDATE: once per order and kind) and
   * returns what to send. Null when the schema is not applied, the restaurant does not
   * take guest orders, the order has no email, was already claimed or is not in a
   * status where this email makes sense.
   */
  async claimEmail(orderId: string, kind: OrderEmailKind): Promise<OrderEmailData | null> {
    if (!UUID.test(orderId) || !(kind in EMAIL_COLUMN)) return null
    if (!(await this.contactReady())) return null
    if (!(await this.capabilities()).guestOrdering) return null
    const column = EMAIL_COLUMN[kind]
    const claimed = await this.query(`UPDATE public.orders SET ${column}=now()
      WHERE tenant_id=$1 AND id=$2 AND ${column} IS NULL AND customer_email IS NOT NULL AND status=ANY($3::text[]) RETURNING id`,
    [this.tenantId, orderId, [...EMAIL_STATUSES[kind]]])
    if (claimed.rows.length !== 1) return null
    const columns = 'id customer_email customer_language order_type subtotal total currency delivery_fee_cents tip_cents delivery_address'
      + ((await this.taxPromoReady()) ? TAX_PROMO_ORDER_COLUMNS : '') + ((await this.schedulingReady()) ? SCHEDULED_ORDER_COLUMNS : '')
    const order = rows<Record<string, unknown>>(await this.query(`SELECT ${projected(columns, 'o')} AS row FROM public.orders o WHERE o.tenant_id=$1 AND o.id=$2 LIMIT 2`, [this.tenantId, orderId]), 1)[0]
    if (!order) return null
    const items = rows<Record<string, unknown>>(await this.query(`SELECT ${projected('product_name quantity unit_price selected_options notes ingredient_modifications', 'oi')} AS row
      FROM public.order_items oi WHERE oi.order_id=$1 ORDER BY oi.id LIMIT 201`, [orderId]), 201)
    const settings = rows<Record<string, unknown>>(await this.query(`SELECT ${projected('logo_url primary_color phone address city region postal_code country currency pickup_eta_minutes', 's')} AS row
      FROM public.tenant_settings s WHERE s.tenant_id=$1 LIMIT 2`, [this.tenantId]), 1)[0] ?? null
    const tenant = (await this.query('SELECT name FROM public.tenants WHERE id=$1 LIMIT 1', [this.tenantId])).rows[0]
    return buildEmailData({ order, items: items.slice(0, 200), settings, tenantName: typeof tenant?.name === 'string' ? tenant.name : null })
  }
  /** Gives the claim back after a failed send, so a later retry can still send it. */
  async releaseEmail(orderId: string, kind: OrderEmailKind) {
    if (!UUID.test(orderId) || !(kind in EMAIL_COLUMN)) return
    await this.query(`UPDATE public.orders SET ${EMAIL_COLUMN[kind]}=NULL WHERE tenant_id=$1 AND id=$2`, [this.tenantId, orderId])
  }
  /** Distinct opted-in contacts of this restaurant only (empty until the schema step ran). */
  async optedInContacts(context: OrderContext) {
    staff(context, this.tenantId)
    if (!(await this.contactReady())) return []
    const found = rows<OptInOrderRow>(await this.query(`SELECT ${projected('tenant_id customer_name customer_phone customer_email marketing_sms_opt_in marketing_email_opt_in created_at', 'o')} AS row
      FROM public.orders o WHERE o.tenant_id=$1 AND (o.marketing_sms_opt_in OR o.marketing_email_opt_in) ORDER BY o.created_at DESC,o.id DESC LIMIT 5000`, [this.tenantId]), 5000)
    return buildOptedInContacts(found, this.tenantId)
  }
  async list(context: OrderContext, cutoff = kdsHistoryCutoff()) {
    staff(context, this.tenantId)
    if (!Number.isFinite(Date.parse(cutoff)) || Date.parse(cutoff) < Date.now() - 49 * 3600000) throw new OrderDataError(400, 'Invalid order window')
    const columns = ORDER_COLUMNS + ((await this.taxPromoReady()) ? TAX_PROMO_ORDER_COLUMNS : '') + ((await this.schedulingReady()) ? SCHEDULED_ORDER_COLUMNS : '')
      + ((await loyaltyReady(this.query)) ? LOYALTY_ORDER_COLUMNS : '')
    const evidence = await orderPaymentEvidenceColumns(this.query)
    const selectColumns = [...columns.split(' '), ...evidence].join(',')
    const checkTable = evidence.includes('pos_table_check_id')
      ? `'check_table_name',(SELECT c.table_name FROM public.pos_table_checks c
        WHERE c.id=o.pos_table_check_id AND c.tenant_id=o.tenant_id AND c.location_id=o.location_id),` : ''
    const result = await this.query(`WITH work AS MATERIALIZED (
      SELECT ${selectColumns} FROM public.orders o WHERE o.tenant_id=$1 AND o.status=ANY($3::text[]) LIMIT ${KDS_WORK_LIMIT + 1}
    ), history AS (
      SELECT ${selectColumns} FROM public.orders o WHERE o.tenant_id=$1 AND o.created_at >= $2::timestamptz
        AND (o.status IS NULL OR NOT(o.status=ANY($3::text[])))
      ORDER BY o.created_at DESC,o.id DESC LIMIT ${KDS_HISTORY_LIMIT}
    ), overflow AS (
      SELECT count(*) > ${KDS_WORK_LIMIT} AS exceeded FROM work
    )
    SELECT NULL::jsonb AS row, true AS exceeded FROM overflow WHERE exceeded
    UNION ALL
    SELECT ${projected(selectColumns.replaceAll(',', ' '), 'o')} || jsonb_build_object(
      ${checkTable}
      'order_items',COALESCE((SELECT jsonb_agg(items.row ORDER BY items.id) FROM
        (SELECT oi.id,${projected(ITEM_COLUMNS, 'oi')} AS row FROM public.order_items oi WHERE oi.order_id=o.id ORDER BY oi.id LIMIT 1001) items),'[]'::jsonb)
    ) AS row, false AS exceeded
    FROM (SELECT * FROM work UNION ALL SELECT * FROM history) o
    WHERE NOT (SELECT exceeded FROM overflow)`, [this.tenantId, cutoff, KDS_WORK_STATUSES])
    if (result.rows.some(row => row.exceeded === true)) throw new OrderDataError(503, KDS_WORK_LIMIT_MESSAGE)
    const found = rows<KdsOrder>(result, KDS_WORK_LIMIT + KDS_HISTORY_LIMIT)
    if (found.some(order => order.tenant_id !== this.tenantId || !Array.isArray(order.order_items) || order.order_items.length > 1000)) throw new OrderDataError(503, 'Order data is unavailable')
    return ok(sortKdsOrders(found))
  }
  async move(context: OrderContext, id: string, status: OrderStatus) {
    staff(context, this.tenantId)
    if (!UUID.test(id) || !isOrderStatus(status)) throw new OrderDataError(400, 'Invalid order')
    const evidence = status === 'cancelled' ? await orderPaymentEvidenceColumns(this.query) : []
    const checkColumn = evidence.includes('pos_table_check_id') ? ',location_id,pos_table_check_id' : ''
    const tenderColumns = COUNTER_TENDER_COLUMNS.filter(column => evidence.includes(column)).map(column => `,${column}`).join('')
    const existing = (await this.query(`SELECT id,status,order_type${checkColumn}${tenderColumns} FROM public.orders WHERE tenant_id=$1 AND id=$2 LIMIT 1`, [this.tenantId, id])).rows[0]
    if (!existing) throw new OrderDataError(404, 'Order not found')
    if (!isOrderStatus(existing.status)) throw new OrderDataError(503, 'Order status is unavailable')
    if (existing.status === status) return { id, status }
    if (status === 'cancelled' && existing.pos_terminal_reserved === true) throw new OrderDataError(409, 'Resolve this card payment from the register')
    if (status === 'cancelled' && existing.pos_pix_reserved === true) throw new OrderDataError(409, 'Resolve this Pix payment from the register')
    if (!canKitchenMove(existing.status, status, String(existing.order_type))) throw new OrderDataError(409, `An order cannot go from ${existing.status} to ${status}`)
    if (typeof existing.pos_table_check_id === 'string' && typeof existing.location_id === 'string') {
      const check = await readTableCheckBalance(this.query, {
        tenantId: this.tenantId, locationId: existing.location_id, checkId: existing.pos_table_check_id,
      }, true)
      if (!check || check.closedAt || check.paidMinor > 0) throw new OrderDataError(409, 'This round belongs to a table check with a payment or a completed close')
    }
    const updated = (await this.query('UPDATE public.orders SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status=$4 RETURNING id,status', [this.tenantId, id, status, existing.status])).rows[0]
    if (!updated) throw new OrderDataError(409, 'The order changed meanwhile, refresh and try again')
    if (status === 'done' || status === 'cancelled') {
      await this.recordAnalytics(id, status === 'done' ? 'order_completed' : 'order_cancelled')
      await this.settleLoyalty(id, status)
    }
    return { id: String(updated.id), status: String(updated.status) }
  }
  async recordAnalytics(id: string, event: 'order_created' | 'order_completed' | 'order_cancelled') {
    if (!UUID.test(id) || !['order_created','order_completed','order_cancelled'].includes(event)) return
    await this.query('SAVEPOINT order_analytics')
    try {
      await this.query(`INSERT INTO public.menu_events(client_event_id,server_event_key,tenant_id,session_id,menu_id,location_id,order_id,event_name,occurred_at,amount,source)
        SELECT $3::uuid,$4,o.tenant_id,s.id,s.menu_id,s.location_id,o.id,$5,now(),CASE WHEN $5='order_cancelled' THEN NULL ELSE o.total END,'checkout'
        FROM public.orders o JOIN public.menu_sessions s ON s.id=o.analytics_session_id AND s.tenant_id=$1
        JOIN public.menus m ON m.id=s.menu_id AND m.tenant_id=$1
        WHERE o.tenant_id=$1 AND o.id=$2 AND (s.location_id IS NULL OR EXISTS(SELECT 1 FROM public.locations l WHERE l.id=s.location_id AND l.tenant_id=$1))
        ON CONFLICT(server_event_key) DO NOTHING`, [this.tenantId, id, randomUUID(), `order:${id}:${event}`, event])
    } catch { await this.query('ROLLBACK TO SAVEPOINT order_analytics') }
    await this.query('RELEASE SAVEPOINT order_analytics')
  }
  private productIds(ids: string[]) {
    if (!ids.length || ids.length > 50 || ids.some(id => !UUID.test(id))) throw new OrderDataError(400, 'Invalid products')
  }
}
