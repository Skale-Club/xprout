import { createHash, randomUUID } from 'node:crypto'
import { COUNTER_TENDER_COLUMNS } from '../orders/counter-tender'
import { CASH_MAX_MINOR, cashCurrencyDigits } from '../orders/cash-money'
import type { CheckItemSelection, CheckItemUnit } from '../orders/check-item-split'
import { OrderDataError, orderPaymentEvidenceColumns, type OrderQuery } from './orders'
import { checkItemSplitReady, normalizeCheckItemSelection, quoteCheckItemSplit, recordCheckItemSplit } from './pos-check-item-split'
import { readTableCheckBalance, tableCheckRefundSchemaReady, tableCheckSchemaReady } from './pos-table-checks'

export type CashRegisterContext = {
  tenantId: string
  actorId: string
  role: 'store-admin' | 'store-staff' | 'superadmin'
  locationId: string
}

type DrawerOperation = { key: string; drawerId: string }
export type CashRegisterOperation =
  | { type: 'open'; key: string; openingMinor: number }
  | (DrawerOperation & { type: 'cash_in' | 'cash_out'; amountMinor: number; reason: string })
  | (DrawerOperation & { type: 'collect'; orderId: string; receivedMinor: number })
  | (DrawerOperation & { type: 'check_collect'; checkId: string; amountMinor: number; receivedMinor: number; itemUnits?: CheckItemSelection[] })
  | (DrawerOperation & { type: 'refund'; orderId: string; amountMinor: number; reason: string })
  | (DrawerOperation & { type: 'check_refund'; checkId: string; receiptId: string; amountMinor: number; reason: string })
  | (DrawerOperation & { type: 'close'; countedMinor: number; reason?: string })

export type CashRegisterSummary = {
  id: string
  locationId: string
  currency: string
  state: 'open' | 'closed'
  openedAt: string
  openedBy: string
  openingMinor: number
  expectedMinor: number
  closedAt: string | null
  closedBy: string | null
  countedMinor: number | null
  differenceMinor: number | null
}

export type CashRegisterEntry = {
  id: string
  type: CashRegisterOperation['type']
  actorId: string
  reason: string | null
  orderId: string | null
  tableCheckId?: string
  itemUnits?: CheckItemUnit[]
  remainingMinor?: number
  reversesEntryId?: string
  amountMinor: number
  receivedMinor: number | null
  changeMinor: number | null
  createdAt: string
}
export type CashRegisterResult = { drawer: CashRegisterSummary; entry: CashRegisterEntry }
export const CASH_COLLECTIBLE_STATUSES = ['pending', 'preparing', 'ready', 'out_for_delivery'] as const
export const TABLE_CHECK_REFUNDABLE_MINOR = `original.amount_minor - COALESCE((
  SELECT SUM(refund.amount_minor) FROM public.pos_cash_entries refund
  WHERE refund.kind='check_refund' AND refund.reverses_entry_id=original.id
    AND refund.tenant_id=original.tenant_id AND refund.location_id=original.location_id AND refund.table_check_id=original.table_check_id
),0)`
export const TABLE_CHECK_ITEM_RECEIPT = `COALESCE(jsonb_typeof(original.response #> '{entry,itemUnits}')='array', false)`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const drawerJson = `jsonb_build_object(
  'id',id,'locationId',location_id,'currency',currency,
  'state',CASE WHEN closed_at IS NULL THEN 'open' ELSE 'closed' END,
  'openedAt',opened_at,'openedBy',opened_by,'openingMinor',opening_minor,'expectedMinor',expected_minor,
  'closedAt',closed_at,'closedBy',closed_by,'countedMinor',counted_minor,'differenceMinor',difference_minor
) AS drawer`

function validateContext(context: CashRegisterContext) {
  if (!['store-admin', 'store-staff', 'superadmin'].includes(context.role)) throw new OrderDataError(403, 'Forbidden')
  if (![context.tenantId, context.actorId, context.locationId].every(value => typeof value === 'string' && UUID.test(value))) {
    throw new OrderDataError(400, 'Invalid cash register context')
  }
}

function minor(value: number, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum || value > CASH_MAX_MINOR) throw new OrderDataError(400, 'Invalid cash amount')
  return value
}

function reasonText(value: string | undefined, required: boolean) {
  const reason = typeof value === 'string' ? value.trim() : ''
  if (reason.length > 240 || reason.includes('\0') || (!reason && required)) throw new OrderDataError(400, 'Enter a cash movement reason')
  return reason || null
}

/** A normalized payload lets the same key recover the exact original result. */
function fingerprint(operation: CashRegisterOperation, actorId: string, itemUnits?: CheckItemSelection[]) {
  if (typeof operation.key !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(operation.key)) {
    throw new OrderDataError(400, 'Invalid cash register operation key')
  }
  if (operation.type !== 'open' && !UUID.test(operation.drawerId)) throw new OrderDataError(400, 'Invalid cash drawer')
  let payload: unknown[]
  switch (operation.type) {
    case 'open': payload = [minor(operation.openingMinor)]; break
    case 'cash_in':
    case 'cash_out': payload = [operation.drawerId.toLowerCase(), minor(operation.amountMinor, 1), reasonText(operation.reason, true)]; break
    case 'collect':
    case 'refund':
      if (!UUID.test(operation.orderId)) throw new OrderDataError(400, 'Invalid order')
      payload = [operation.drawerId.toLowerCase(), operation.orderId.toLowerCase()]
      if (operation.type === 'collect') payload.push(minor(operation.receivedMinor, 1))
      else payload.push(minor(operation.amountMinor, 1), reasonText(operation.reason, true))
      break
    case 'check_collect':
      if (!UUID.test(operation.checkId)) throw new OrderDataError(400, 'Invalid table check')
      payload = [operation.drawerId.toLowerCase(), operation.checkId.toLowerCase(), minor(operation.amountMinor, 1), minor(operation.receivedMinor, 1)]
      if (itemUnits) payload.push(itemUnits)
      break
    case 'check_refund':
      if (!UUID.test(operation.checkId)) throw new OrderDataError(400, 'Invalid table check')
      if (!UUID.test(operation.receiptId)) throw new OrderDataError(400, 'Invalid table payment receipt')
      payload = [operation.drawerId.toLowerCase(), operation.checkId.toLowerCase(), operation.receiptId.toLowerCase(),
        minor(operation.amountMinor, 1), reasonText(operation.reason, true)]
      break
    case 'close': payload = [operation.drawerId.toLowerCase(), minor(operation.countedMinor), reasonText(operation.reason, false)]; break
    default: throw new OrderDataError(400, 'Invalid cash register operation')
  }
  return createHash('sha256').update(JSON.stringify([actorId.toLowerCase(), operation.type, ...payload])).digest('hex')
}

function currencyCode(value: unknown) {
  return typeof value === 'string' && /^[a-z]{3}$/i.test(value) ? value.toUpperCase() : null
}

export function cashOrderTotalMinor(total: unknown, currency: string) {
  if (typeof total !== 'string') throw new OrderDataError(409, 'Order total cannot be verified')
  const decimal = /^(\d+)(?:\.(\d+))?$/.exec(total)
  const digits = cashCurrencyDigits(currency)
  const fraction = decimal?.[2]?.replace(/0+$/, '') ?? ''
  if (!decimal || fraction.length > digits) throw new OrderDataError(409, 'Order total cannot be represented in cash minor units')
  const units = Number(decimal[1] + fraction.padEnd(digits, '0'))
  if (!Number.isSafeInteger(units) || units <= 0 || units > CASH_MAX_MINOR) throw new OrderDataError(409, 'Order total cannot be collected in cash')
  return units
}

async function activeLocation(query: OrderQuery, scope: string[], lock: boolean) {
  const location = await query(`SELECT l.id FROM public.locations l JOIN public.tenants t ON t.id=l.tenant_id
    WHERE l.tenant_id=$1 AND l.id=$2 AND l.is_active=true AND t.is_active=true${lock ? ' FOR SHARE OF l' : ''}`, scope)
  if (!location.rows.length) throw new OrderDataError(404, 'Active location not found')
}

export async function readCashRegister(query: OrderQuery, context: CashRegisterContext): Promise<CashRegisterSummary | null> {
  validateContext(context)
  const scope = [context.tenantId, context.locationId]
  await activeLocation(query, scope, false)
  const result = await query(`SELECT ${drawerJson} FROM public.pos_cash_drawers WHERE tenant_id=$1 AND location_id=$2
    ORDER BY (closed_at IS NULL) DESC, opened_at DESC, id DESC LIMIT 1`, scope)
  return (result.rows[0]?.drawer as CashRegisterSummary | undefined) ?? null
}

async function orderCollection(query: OrderQuery, scope: string[], orderId: string, currency: string, receivedMinor: number) {
  const evidence = await orderPaymentEvidenceColumns(query)
  const stripeConfirmation = evidence.includes('payment_confirmed_at') ? 'o.payment_confirmed_at' : 'NULL'
  const tableCheck = evidence.includes('pos_table_check_id') ? 'o.pos_table_check_id' : 'NULL'
  const reserved = COUNTER_TENDER_COLUMNS.filter(column => evidence.includes(column)).map(column => `o.${column}`).join(' OR ')
  const found = await query(`SELECT o.status,o.currency,o.total::text,o.payment_intent_id,
      o.cash_collection_id,${stripeConfirmation} AS payment_confirmed_at,${tableCheck} AS pos_table_check_id,
      (${reserved || 'false'}) AS reserved_counter_tender
    FROM public.orders o WHERE o.tenant_id=$1 AND o.location_id=$2 AND o.id=$3 FOR UPDATE`, [...scope, orderId])
  const order = found.rows[0]
  if (!order) throw new OrderDataError(404, 'Order not found at this location')
  if (!CASH_COLLECTIBLE_STATUSES.some(status => status === order.status) || order.payment_intent_id !== null
    || order.payment_confirmed_at !== null || order.cash_collection_id !== null || order.pos_table_check_id !== null
    || order.reserved_counter_tender === true) {
    throw new OrderDataError(409, 'Order is already collected or unavailable for cash collection')
  }
  if (currencyCode(order.currency) !== currency) throw new OrderDataError(409, 'Order currency does not match the cash drawer')
  const amountMinor = cashOrderTotalMinor(order.total, currency)
  if (receivedMinor < amountMinor) throw new OrderDataError(409, 'Cash received is below the order total')
  return { amountMinor, receivedMinor, changeMinor: receivedMinor - amountMinor, orderId }
}

async function lockOpenRegisterCheck(query: OrderQuery, context: CashRegisterContext, currency: string, checkId: string) {
  const check = await readTableCheckBalance(query, { tenantId: context.tenantId, locationId: context.locationId, checkId }, true)
  if (!check) throw new OrderDataError(404, 'Table check not found at this location')
  if (check.closedAt !== null) throw new OrderDataError(409, 'This table check is closed')
  if (check.currency !== currency) throw new OrderDataError(409, 'Table check currency does not match the cash drawer')
  return check
}

async function checkCollection(query: OrderQuery, context: CashRegisterContext, currency: string,
  operation: Extract<CashRegisterOperation, { type: 'check_collect' }>, itemUnits?: CheckItemSelection[]) {
  if (!(await tableCheckSchemaReady(query))) throw new OrderDataError(503, 'Table check payments are unavailable')
  const { amountMinor, receivedMinor } = operation
  if (receivedMinor < amountMinor) throw new OrderDataError(409, 'Cash received is below the payment amount')
  const tableCheckId = operation.checkId.toLowerCase()
  const check = await lockOpenRegisterCheck(query, context, currency, tableCheckId)
  if (amountMinor > check.dueMinor) throw new OrderDataError(409, 'Payment exceeds the table check balance')
  const collection = { amountMinor, receivedMinor, changeMinor: receivedMinor - amountMinor, tableCheckId, remainingMinor: check.dueMinor - amountMinor }
  if (!itemUnits) return collection
  if (!(await checkItemSplitReady(query))) throw new OrderDataError(503, 'Table item payments are unavailable')
  const quote = await quoteCheckItemSplit(query, { tenantId: context.tenantId, locationId: context.locationId, checkId: tableCheckId }, itemUnits)
  if (quote.totalMinor !== amountMinor) throw new OrderDataError(409, 'The selected item total has changed')
  return { ...collection, itemUnits: quote.units }
}

async function checkRefund(query: OrderQuery, context: CashRegisterContext, currency: string, operation: Extract<CashRegisterOperation, { type: 'check_refund' }>) {
  if (!(await tableCheckRefundSchemaReady(query))) throw new OrderDataError(503, 'Table check refunds are unavailable')
  const tableCheckId = operation.checkId.toLowerCase()
  const receiptId = operation.receiptId.toLowerCase()
  const check = await lockOpenRegisterCheck(query, context, currency, tableCheckId)
  const receipt = (await query(`SELECT source.currency, ${TABLE_CHECK_REFUNDABLE_MINOR} AS refundable_minor, ${TABLE_CHECK_ITEM_RECEIPT} AS item_receipt
    FROM public.pos_cash_entries original
    JOIN public.pos_cash_drawers source ON source.id=original.drawer_id AND source.tenant_id=original.tenant_id AND source.location_id=original.location_id
    WHERE original.tenant_id=$1 AND original.location_id=$2 AND original.table_check_id=$3 AND original.id=$4 AND original.kind='check_collect'`,
  [context.tenantId, context.locationId, tableCheckId, receiptId])).rows[0]
  if (!receipt) throw new OrderDataError(404, 'Table payment receipt not found for this check')
  if (receipt.currency !== currency) throw new OrderDataError(409, 'Original cash collection currency does not match the cash drawer')
  const refundableMinor = Number(receipt.refundable_minor)
  if (!Number.isSafeInteger(refundableMinor)) throw new OrderDataError(503, 'Table payment receipt balance is unavailable')
  if (operation.amountMinor > refundableMinor) {
    throw new OrderDataError(409, 'Refund amount exceeds the remaining cash collected')
  }
  if (receipt.item_receipt === true && operation.amountMinor !== refundableMinor) {
    throw new OrderDataError(409, 'Item payments require a full receipt refund')
  }
  return { tableCheckId, reversesEntryId: receiptId, amountMinor: operation.amountMinor,
    reason: reasonText(operation.reason, true), remainingMinor: check.dueMinor + operation.amountMinor }
}

async function orderRefund(query: OrderQuery, scope: string[], currency: string, operation: Extract<CashRegisterOperation, { type: 'refund' }>) {
  const orderId = operation.orderId.toLowerCase()
  const found = await query(`SELECT o.cash_refunded_minor,sale.id AS collection_id,sale.amount_minor,source_drawer.currency
    FROM public.orders o
    LEFT JOIN public.pos_cash_entries sale ON sale.id=o.cash_collection_id AND sale.order_id=o.id AND sale.kind='collect'
      AND sale.tenant_id=o.tenant_id AND sale.location_id=o.location_id
    LEFT JOIN public.pos_cash_drawers source_drawer ON source_drawer.id=sale.drawer_id
    WHERE o.tenant_id=$1 AND o.location_id=$2 AND o.id=$3 FOR UPDATE OF o`, [...scope, orderId])
  const order = found.rows[0]
  if (!order) throw new OrderDataError(404, 'Order not found at this location')
  if (typeof order.collection_id !== 'string' || typeof order.amount_minor !== 'number' || typeof order.cash_refunded_minor !== 'number') {
    throw new OrderDataError(409, 'Verified cash collection not found for this order')
  }
  if (order.currency !== currency) throw new OrderDataError(409, 'Original cash collection currency does not match the cash drawer')
  if (operation.amountMinor > order.amount_minor - order.cash_refunded_minor) {
    throw new OrderDataError(409, 'Refund amount exceeds the remaining cash collected')
  }
  return { orderId, reversesEntryId: order.collection_id, amountMinor: operation.amountMinor, reason: reasonText(operation.reason, true) }
}

/** Run every mutation through one read-write READ COMMITTED transaction. */
export async function mutateCashRegister(query: OrderQuery, context: CashRegisterContext, operation: CashRegisterOperation): Promise<CashRegisterResult> {
  validateContext(context)
  if (context.role === 'store-staff' && (operation.type === 'cash_out' || operation.type === 'close' || operation.type === 'refund' || operation.type === 'check_refund')) {
    throw new OrderDataError(403, 'A manager must approve this cash register operation')
  }
  const itemUnits = operation.type === 'check_collect' && operation.itemUnits !== undefined
    ? normalizeCheckItemSelection(operation.itemUnits) : undefined
  const requestFingerprint = fingerprint(operation, context.actorId, itemUnits)
  const scope = [context.tenantId, context.locationId]
  await query(`SELECT pg_advisory_xact_lock(hashtextextended('pos-drawer:' || $1::uuid::text || ':' || $2::uuid::text, 0))`, scope)
  await activeLocation(query, scope, true)
  const existing = (await query(`SELECT request_fingerprint,response FROM public.pos_cash_entries
    WHERE tenant_id=$1 AND location_id=$2 AND idempotency_key=$3`, [...scope, operation.key])).rows[0]
  if (existing) {
    if (existing.request_fingerprint !== requestFingerprint) throw new OrderDataError(409, 'Cash register operation key was already used')
    return existing.response as CashRegisterResult
  }
  const current = (await query(`SELECT ${drawerJson} FROM public.pos_cash_drawers WHERE tenant_id=$1 AND location_id=$2 AND closed_at IS NULL`, scope))
    .rows[0]?.drawer as CashRegisterSummary | undefined

  const entry: Omit<CashRegisterEntry, 'createdAt'> = {
    id: randomUUID(), type: operation.type, actorId: context.actorId.toLowerCase(),
    reason: null, orderId: null, amountMinor: 0, receivedMinor: null, changeMinor: null,
  }
  let saved: Record<string, unknown> | undefined
  if (operation.type === 'open') {
    if (current) throw new OrderDataError(409, 'A cash drawer is already open at this location')
    const settings = (await query('SELECT currency FROM public.tenant_settings WHERE tenant_id=$1', [context.tenantId])).rows[0]
    const currency = currencyCode(settings?.currency)
    if (!currency) throw new OrderDataError(409, 'Set a restaurant currency before opening the cash drawer')
    entry.amountMinor = operation.openingMinor
    saved = (await query(`INSERT INTO public.pos_cash_drawers (tenant_id,location_id,id,currency,opened_by,opening_minor,expected_minor)
      VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING ${drawerJson}`,
    [...scope, randomUUID(), currency, context.actorId, operation.openingMinor])).rows[0]
  } else {
    if (!current || current.id !== operation.drawerId.toLowerCase()) throw new OrderDataError(409, 'This cash drawer is no longer open')
    if (operation.type === 'close') {
      const difference = operation.countedMinor - current.expectedMinor
      entry.reason = reasonText(operation.reason, difference !== 0)
      entry.amountMinor = operation.countedMinor
      saved = (await query(`UPDATE public.pos_cash_drawers SET closed_at=statement_timestamp(),closed_by=$4,counted_minor=$5,difference_minor=$6
        WHERE tenant_id=$1 AND location_id=$2 AND id=$3 AND closed_at IS NULL RETURNING ${drawerJson}`,
      [...scope, current.id, context.actorId, operation.countedMinor, difference])).rows[0]
    } else {
      if (operation.type === 'collect') {
        Object.assign(entry, await orderCollection(query, scope, operation.orderId.toLowerCase(), current.currency, operation.receivedMinor))
      } else if (operation.type === 'check_collect') {
        Object.assign(entry, await checkCollection(query, context, current.currency, operation, itemUnits))
      } else if (operation.type === 'refund') {
        Object.assign(entry, await orderRefund(query, scope, current.currency, operation))
      } else if (operation.type === 'check_refund') {
        Object.assign(entry, await checkRefund(query, context, current.currency, operation))
      } else {
        entry.amountMinor = operation.amountMinor
        entry.reason = reasonText(operation.reason, true)
      }
      const outgoing = operation.type === 'cash_out' || operation.type === 'refund' || operation.type === 'check_refund'
      const expected = current.expectedMinor + entry.amountMinor * (outgoing ? -1 : 1)
      if (expected < 0 || expected > CASH_MAX_MINOR) throw new OrderDataError(409, 'Cash movement would exceed the drawer balance limits')
      saved = (await query(`UPDATE public.pos_cash_drawers SET expected_minor=$4
        WHERE tenant_id=$1 AND location_id=$2 AND id=$3 AND closed_at IS NULL RETURNING ${drawerJson}`,
      [...scope, current.id, expected])).rows[0]
    }
  }
  const drawer = saved?.drawer as CashRegisterSummary | undefined
  if (!drawer) throw new OrderDataError(409, 'Cash drawer changed during the operation')
  const stamp = (await query("SELECT to_jsonb(statement_timestamp()) AS created_at")).rows[0]?.created_at
  if (typeof stamp !== 'string') throw new OrderDataError(503, 'Cash register timestamp is unavailable')
  const response = { drawer, entry: { ...entry, createdAt: stamp } }
  const referenceColumns: string[] = []
  const referenceIds: string[] = []
  if (entry.reversesEntryId) {
    referenceColumns.push('reverses_entry_id')
    referenceIds.push(entry.reversesEntryId)
  }
  if (entry.tableCheckId) {
    referenceColumns.push('table_check_id')
    referenceIds.push(entry.tableCheckId)
  }
  await query(`INSERT INTO public.pos_cash_entries (tenant_id,location_id,drawer_id,id,kind,actor_id,reason,order_id,
      amount_minor,received_minor,change_minor,created_at,idempotency_key,request_fingerprint,response${referenceColumns.map(name => `,${name}`).join('')})
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb${referenceIds.map((_, index) => `,$${index + 16}`).join('')})`,
  [...scope, drawer.id, entry.id, entry.type, entry.actorId, entry.reason, entry.orderId,
    entry.amountMinor, entry.receivedMinor, entry.changeMinor, stamp, operation.key, requestFingerprint, JSON.stringify(response),
    ...referenceIds])
  if (entry.itemUnits && entry.tableCheckId) {
    await recordCheckItemSplit(query, { tenantId: context.tenantId, locationId: context.locationId, checkId: entry.tableCheckId }, entry.id, entry.itemUnits)
  }
  if (operation.type === 'collect') {
    const linked = await query(`UPDATE public.orders SET cash_collection_id=$4
      WHERE tenant_id=$1 AND location_id=$2 AND id=$3 AND cash_collection_id IS NULL AND payment_intent_id IS NULL RETURNING id`,
    [...scope, entry.orderId, entry.id])
    if (linked.rows.length !== 1) throw new OrderDataError(409, 'Order changed during cash collection')
  }
  return response
}
