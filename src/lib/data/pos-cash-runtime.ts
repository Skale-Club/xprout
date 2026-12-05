import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import { ownedAuthSelected } from '@/lib/auth/owned-principal'
import { getEffectiveTenant } from '@/lib/get-effective-tenant'
import { isPlayReviewTenantId } from '@/lib/google-play/review-policy'
import { restaurantPosLocale } from '@/lib/orders/pos-locale'
import { sharedCheckLocationIds } from '@/lib/orders/pos-pilot-locations'
import { registerCloseCsv } from '@/lib/orders/register-csv'
import { COUNTER_TENDER_COLUMNS } from '@/lib/orders/counter-tender'
import { readNativeTenantCapabilities } from './tenant-plan'
import { orderTransaction } from './orders-runtime'
import { OrderDataError, orderPaymentEvidenceColumns, ordersDataOwned, type OrderQuery } from './orders'
import { sharedRuntimePool } from './shared-pool'
import { CASH_COLLECTIBLE_STATUSES, TABLE_CHECK_ITEM_RECEIPT, TABLE_CHECK_REFUNDABLE_MINOR, cashOrderTotalMinor, mutateCashRegister, readCashRegister, type CashRegisterContext, type CashRegisterOperation } from './pos-cash-register'
import { checkItemSplitReady, readCheckItemReceipt, readCheckItemSplit } from './pos-check-item-split'
import { listOpenTableChecks, tableCheckRefundSchemaReady, tableCheckSchemaReady } from './pos-table-checks'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const pilotLocations = (tenantId: string) => (process.env.POS_CASH_PILOTS ?? '').split(',')
  .map(entry => entry.trim().split(':'))
  .filter(([tenant, location, ...rest]) => tenant === tenantId && UUID.test(location ?? '') && rest.length === 0)
  .map(([, location]) => location)

export function cashRegisterAvailable(tenantId: string) {
  return ordersDataOwned() && ownedAuthSelected() && !isPlayReviewTenantId(tenantId) && pilotLocations(tenantId).length > 0
}

export function cashRegisterLocations(tenantId: string) {
  return cashRegisterAvailable(tenantId) ? pilotLocations(tenantId) : []
}

type RegisterActor = Omit<CashRegisterContext, 'locationId'>

export async function getRegisterActor(): Promise<RegisterActor & { restaurantName: string }> {
  const tenant = await getEffectiveTenant()
  if (!tenant || tenant.role === 'customer' || !cashRegisterAvailable(tenant.tenantId)) {
    throw new OrderDataError(404, 'Cash register is unavailable')
  }
  const principal = await getOwnedPrincipal()
  if (!principal || principal.mustChangePassword) throw new OrderDataError(401, 'Sign in to open the cash register')
  return { actorId: principal.userId, tenantId: tenant.tenantId, role: tenant.role, restaurantName: tenant.name }
}

function registerTransaction<T>(write: boolean, operation: (query: OrderQuery) => Promise<T>) {
  return orderTransaction(sharedRuntimePool('ORDERS'), write, operation)
}

export async function ensureRegisterAccess(query: OrderQuery, actor: RegisterActor) {
  if (!(await readNativeTenantCapabilities(query, actor.tenantId)).waiterOrdering) {
    throw new OrderDataError(403, 'Cash register requires staff ordering to be enabled')
  }
}

export function registerSetup(actor: RegisterActor) {
  return registerTransaction(false, async query => {
    await ensureRegisterAccess(query, actor)
    const locations = (await query(`SELECT id,name FROM public.locations
      WHERE tenant_id=$1 AND is_active AND id=ANY($2::uuid[]) ORDER BY name,id`,
      [actor.tenantId, pilotLocations(actor.tenantId)])).rows.map(row => ({ id: String(row.id), name: String(row.name) }))
    const settings = (await query('SELECT currency,country FROM public.tenant_settings WHERE tenant_id=$1', [actor.tenantId])).rows
    const currency = String(settings[0]?.currency ?? '').toUpperCase()
    if (settings.length !== 1 || !/^[A-Z]{3}$/.test(currency)) throw new OrderDataError(503, 'Restaurant currency must be verified')
    const locale = restaurantPosLocale(typeof settings[0]?.country === 'string' ? settings[0].country : null, currency)
    return { locations, currency, locale }
  })
}

async function registerSnapshot(query: OrderQuery, context: CashRegisterContext, sharedChecksEnabled: boolean, focusOrderId?: string, focusCheckId?: string) {
  const drawer = await readCashRegister(query, context)
  if (!drawer) return { shift: null, lastClose: null, eligible: [], tableChecks: [], refundable: [], recent: [], currency: null }
  const evidence = drawer.state === 'open' ? await orderPaymentEvidenceColumns(query) : []
  const excludeTableRounds = evidence.includes('pos_table_check_id') ? 'AND pos_table_check_id IS NULL' : ''
  const excludeReservedOrders = COUNTER_TENDER_COLUMNS.filter(column => evidence.includes(column)).map(column => `AND NOT ${column}`).join(' ')
  const checksReady = await tableCheckSchemaReady(query)
  const recent = (await query(`SELECT id,kind,amount_minor,reason,created_at${checksReady ? ',table_check_id' : ''} FROM public.pos_cash_entries
    WHERE tenant_id=$1 AND location_id=$2 AND drawer_id=$3 ORDER BY created_at DESC,id DESC LIMIT 25`,
    [context.tenantId, context.locationId, drawer.id])).rows.map(row => ({
    id: String(row.id), type: String(row.kind), amountMinor: Number(row.amount_minor),
    reason: typeof row.reason === 'string' ? row.reason : null, createdAt: row.created_at,
    tableCheckId: typeof row.table_check_id === 'string' ? row.table_check_id : undefined,
  }))
  const eligible = drawer.state === 'open' ? (await query(`SELECT id,total::text FROM public.orders
    WHERE tenant_id=$1 AND location_id=$2 AND lower(currency)=lower($3)
      AND status=ANY($4::text[])
      AND payment_intent_id IS NULL AND payment_confirmed_at IS NULL AND cash_collection_id IS NULL AND total > 0
      ${excludeTableRounds} ${excludeReservedOrders}
    ORDER BY (id=$5::uuid) DESC NULLS LAST,created_at DESC,id DESC LIMIT 100`,
    [context.tenantId, context.locationId, drawer.currency, CASH_COLLECTIBLE_STATUSES, focusOrderId ?? null])).rows.flatMap(row => {
    const id = String(row.id)
    try {
      return [{ id, totalMinor: cashOrderTotalMinor(row.total, drawer.currency), label: `#${id.slice(0, 8).toUpperCase()}` }]
    } catch (error) {
      if (error instanceof OrderDataError) return []
      throw error
    }
  }) : []
  const tableChecks = drawer.state === 'open' && sharedChecksEnabled && checksReady
    ? (await listOpenTableChecks(query, context)).filter(check => check.currency === drawer.currency && check.dueMinor > 0)
      .sort((first, second) => Number(second.id === focusCheckId) - Number(first.id === focusCheckId))
      .map(({ id, tableName, dueMinor }) => ({ id, tableName, dueMinor }))
    : []
  const checkItemSplit = focusCheckId && tableChecks.some(check => check.id === focusCheckId) && await checkItemSplitReady(query)
    ? { checkId: focusCheckId, ...await readCheckItemSplit(query, { tenantId: context.tenantId, locationId: context.locationId, checkId: focusCheckId }) }
    : undefined
  const refundsReady = drawer.state === 'open' && context.role !== 'store-staff' && evidence.includes('cash_refunded_minor')
  const refundable = refundsReady ? (await query(`SELECT o.id,
      original.amount_minor - o.cash_refunded_minor AS remaining_minor FROM public.orders o
    JOIN public.pos_cash_entries original ON original.id=o.cash_collection_id AND original.tenant_id=o.tenant_id
      AND original.location_id=o.location_id AND original.order_id=o.id AND original.kind='collect'
    JOIN public.pos_cash_drawers source ON source.id=original.drawer_id AND source.tenant_id=original.tenant_id
      AND source.location_id=original.location_id AND source.currency=$3
    WHERE o.tenant_id=$1 AND o.location_id=$2 AND original.amount_minor > o.cash_refunded_minor
    ORDER BY (o.id=$4::uuid) DESC NULLS LAST,original.created_at DESC,o.id DESC LIMIT 100`,
    [context.tenantId, context.locationId, drawer.currency, focusOrderId ?? null])).rows.map(row => ({
    id: String(row.id), remainingMinor: Number(row.remaining_minor), label: `#${String(row.id).slice(0, 8).toUpperCase()}`,
  })) : []
  const checkRefundsReady = drawer.state === 'open' && sharedChecksEnabled && checksReady && context.role !== 'store-staff'
    && await tableCheckRefundSchemaReady(query)
  const refundableCheckReceipts = checkRefundsReady ? (await query(`SELECT receipts.* FROM (
    SELECT original.id, checks.id AS check_id, checks.table_name, original.created_at,
      ${TABLE_CHECK_REFUNDABLE_MINOR} AS remaining_minor, ${TABLE_CHECK_ITEM_RECEIPT} AS full_refund_only
    FROM public.pos_cash_entries original
    JOIN public.pos_table_checks checks ON checks.id=original.table_check_id AND checks.tenant_id=original.tenant_id
      AND checks.location_id=original.location_id AND checks.closed_at IS NULL AND checks.currency=$3
    JOIN public.pos_cash_drawers source ON source.id=original.drawer_id AND source.tenant_id=original.tenant_id
      AND source.location_id=original.location_id AND source.currency=$3
    WHERE original.tenant_id=$1 AND original.location_id=$2 AND original.kind='check_collect'
  ) receipts WHERE receipts.remaining_minor > 0
  ORDER BY (receipts.check_id=$4::uuid) DESC NULLS LAST,receipts.created_at DESC,receipts.id DESC LIMIT 100`,
  [context.tenantId, context.locationId, drawer.currency, focusCheckId ?? null])).rows.map(row => ({
    id: String(row.id), checkId: String(row.check_id), tableName: String(row.table_name), remainingMinor: Number(row.remaining_minor),
    fullRefundOnly: row.full_refund_only === true ? true : undefined,
  })) : undefined
  return {
    shift: drawer.state === 'open' ? { id: drawer.id, openingMinor: drawer.openingMinor, expectedMinor: drawer.expectedMinor, currency: drawer.currency } : null,
    lastClose: drawer.state === 'closed' ? { varianceMinor: drawer.differenceMinor, countedMinor: drawer.countedMinor, closedAt: drawer.closedAt, currency: drawer.currency } : null,
    eligible, tableChecks, checkItemSplit, refundable, refundableCheckReceipts, recent, currency: drawer.currency,
  }
}

export async function registerRequest(locationId: string, operation?: CashRegisterOperation, focusOrderId?: string, focusCheckId?: string) {
  const actor = await getRegisterActor()
  if (!pilotLocations(actor.tenantId).includes(locationId)) throw new OrderDataError(404, 'Register location is unavailable')
  const sharedChecksEnabled = sharedCheckLocationIds(actor.tenantId).includes(locationId)
  if (!sharedChecksEnabled) {
    if (operation?.type === 'check_collect') throw new OrderDataError(404, 'Table check payments are unavailable')
    if (operation?.type === 'check_refund') throw new OrderDataError(404, 'Table check refunds are unavailable')
  }
  const context = { ...actor, locationId }
  return registerTransaction(Boolean(operation), async query => {
    await ensureRegisterAccess(query, actor)
    const updated = operation ? await mutateCashRegister(query, context, operation) : null
    const itemLines = updated?.entry.itemUnits && updated.entry.tableCheckId
      ? await readCheckItemReceipt(query, { tenantId: context.tenantId, locationId: context.locationId, checkId: updated.entry.tableCheckId }, updated.entry.id)
      : undefined
    const result = updated ? {
      entryId: updated.entry.id,
      createdAt: updated.entry.createdAt,
      appliedMinor: updated.entry.amountMinor,
      receivedMinor: updated.entry.receivedMinor ?? undefined,
      changeMinor: updated.entry.changeMinor ?? undefined,
      tableCheckId: updated.entry.tableCheckId,
      reversesEntryId: updated.entry.reversesEntryId,
      remainingMinor: updated.entry.remainingMinor,
      itemUnits: updated.entry.itemUnits,
      itemLines,
      varianceMinor: updated.drawer.differenceMinor ?? undefined,
      currency: updated.drawer.currency,
    } : undefined
    const effectiveCheckId = operation?.type === 'check_collect' || operation?.type === 'check_refund'
      ? operation.checkId.toLowerCase() : focusCheckId
    return { register: await registerSnapshot(query, context, sharedChecksEnabled, focusOrderId, effectiveCheckId), result }
  })
}

export async function exportRegisterClose(locationId: string) {
  const actor = await getRegisterActor()
  if (!pilotLocations(actor.tenantId).includes(locationId)) throw new OrderDataError(404, 'Register location is unavailable')
  if (actor.role === 'store-staff') throw new OrderDataError(403, 'A manager must export cash closes')
  return registerTransaction(false, async query => {
    await ensureRegisterAccess(query, actor)
    const drawer = (await query(`SELECT id AS drawer_id, location_id, currency, opened_at, opened_by, closed_at, closed_by,
      opening_minor, expected_minor, counted_minor, difference_minor FROM public.pos_cash_drawers
      WHERE tenant_id=$1 AND location_id=$2 AND closed_at IS NOT NULL ORDER BY closed_at DESC,id DESC LIMIT 1`,
    [actor.tenantId, locationId])).rows[0]
    if (!drawer) throw new OrderDataError(404, 'There are no closed shifts at this location')
    const checksReady = await tableCheckSchemaReady(query)
    const entries = (await query(`SELECT id AS entry_id, kind, actor_id, created_at, order_id, amount_minor, received_minor,
      change_minor, reason${checksReady ? ', table_check_id, reverses_entry_id' : ''} FROM public.pos_cash_entries WHERE tenant_id=$1 AND location_id=$2 AND drawer_id=$3
      ORDER BY created_at,id LIMIT 10001`, [actor.tenantId, locationId, drawer.drawer_id])).rows
    if (entries.length > 10000) throw new OrderDataError(503, 'This close exceeds the export capacity')
    return { drawerId: String(drawer.drawer_id), csv: registerCloseCsv(drawer, entries, checksReady) }
  })
}
