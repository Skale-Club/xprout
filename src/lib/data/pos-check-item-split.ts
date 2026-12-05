import { CASH_MAX_MINOR } from '../orders/cash-money'
import { CHECK_ITEM_SELECTION_LIMIT, CHECK_ITEM_UNIT_LIMIT, type CheckItemReceiptLine, type CheckItemSelection, type CheckItemSplit, type CheckItemUnit } from '../orders/check-item-split'
import { OrderDataError, type OrderQuery } from './orders'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type CheckScope = { tenantId: string; locationId: string; checkId: string }

function scopeValues(scope: CheckScope) {
  const values = [scope.tenantId, scope.locationId, scope.checkId]
  if (!values.every(value => typeof value === 'string' && UUID.test(value))) throw new OrderDataError(400, 'Invalid table check')
  return values
}

export function normalizeCheckItemSelection(value: unknown): CheckItemSelection[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > CHECK_ITEM_SELECTION_LIMIT) {
    throw new OrderDataError(400, 'Select between 1 and 100 table check units')
  }
  const selection = Array.from(value, unit => {
    if (!unit || typeof unit !== 'object' || typeof unit.itemId !== 'string' || !UUID.test(unit.itemId)
      || !Number.isInteger(unit.unit) || unit.unit < 1 || unit.unit > CHECK_ITEM_UNIT_LIMIT) {
      throw new OrderDataError(400, 'Invalid table check item unit')
    }
    return { itemId: unit.itemId.toLowerCase(), unit: Number(unit.unit) }
  }).sort((first, second) => {
    if (first.itemId === second.itemId) return first.unit - second.unit
    return first.itemId < second.itemId ? -1 : 1
  })
  if (selection.some((unit, index) => unit.itemId === selection[index - 1]?.itemId && unit.unit === selection[index - 1]?.unit)) {
    throw new OrderDataError(400, 'Table check item units must be unique')
  }
  return selection
}

export async function checkItemSplitReady(query: OrderQuery) {
  return (await query(`SELECT to_regclass('public.pos_cash_check_item_allocations') IS NOT NULL
    AND to_regprocedure('public.pos_check_item_split_units(uuid,uuid,uuid)') IS NOT NULL
    AND to_regprocedure('public.record_pos_check_item_split(uuid,uuid,uuid,uuid,jsonb)') IS NOT NULL
    AND (SELECT count(*) FROM pg_trigger WHERE tgrelid=to_regclass('public.pos_cash_entries')
      AND tgname IN ('pos_cash_entries_check_amount_lock','pos_cash_entries_check_refund_item_full_amount',
        'pos_cash_entries_check_item_split_reconcile','pos_cash_entries_check_refund_guard')
      AND tgenabled='O' AND NOT tgisinternal)=4 AS ready`)).rows[0]?.ready === true
}

export async function readCheckItemSplit(query: OrderQuery, scope: CheckScope): Promise<CheckItemSplit> {
  const { rows } = await query(`SELECT disabled_reason,item_id,item_name,unit_number,amount_minor,paid
    FROM public.pos_check_item_split_units($1,$2,$3) ORDER BY item_id,unit_number`, scopeValues(scope))
  const reason = rows[0]?.disabled_reason
  if (reason === 'unallocated' || reason === 'capacity') return { enabled: false, reason, lines: [] }

  const lines = new Map<string, CheckItemSplit['lines'][number]>()
  for (const row of rows) {
    if (row.item_id === null) continue
    if (typeof row.item_id !== 'string' || typeof row.item_name !== 'string' || typeof row.unit_number !== 'number'
      || typeof row.amount_minor !== 'number' || typeof row.paid !== 'boolean') {
      throw new OrderDataError(503, 'Table check item amounts are unavailable')
    }
    let line = lines.get(row.item_id)
    if (!line) {
      line = { itemId: row.item_id, name: row.item_name, units: [] }
      lines.set(row.item_id, line)
    }
    line.units.push({ unit: row.unit_number, amountMinor: row.amount_minor, paid: row.paid })
  }
  return { enabled: true, lines: Array.from(lines.values()) }
}

/** The caller locks the check before quoting so the items and paid units are current. */
export async function quoteCheckItemSplit(query: OrderQuery, scope: CheckScope, selection: readonly CheckItemSelection[]) {
  const normalized = normalizeCheckItemSelection(selection)
  const split = await readCheckItemSplit(query, scope)
  if (split.reason === 'unallocated') throw new OrderDataError(409, 'Table check has unallocated cash payments')
  if (!split.enabled) throw new OrderDataError(409, 'Table check exceeds item split capacity')
  const lines = new Map(split.lines.map(line => [line.itemId, line.units]))
  const units = normalized.map(unit => {
    const current = lines.get(unit.itemId)?.[unit.unit - 1]
    if (!current || current.unit !== unit.unit) throw new OrderDataError(409, 'This table check item unit is unavailable')
    if (current.paid) throw new OrderDataError(409, 'This table check item unit is already paid')
    return { ...unit, amountMinor: current.amountMinor }
  })
  const totalMinor = units.reduce((sum, unit) => sum + unit.amountMinor, 0)
  if (totalMinor === 0) throw new OrderDataError(409, 'Selected table check items have no amount due')
  if (totalMinor > CASH_MAX_MINOR) throw new OrderDataError(409, 'Selected table check items exceed the cash limit')
  return { units, totalMinor }
}

/** Append the quoted units after inserting the matching cash entry in the same transaction. */
export async function recordCheckItemSplit(query: OrderQuery, scope: CheckScope, paymentEntryId: string, units: readonly CheckItemUnit[]) {
  await query('SELECT public.record_pos_check_item_split($1,$2,$3,$4,$5::jsonb)',
    [...scopeValues(scope), paymentEntryId, JSON.stringify(units)])
}

/** Use the original allocation even when the check is paid, closed or refunded. */
export async function readCheckItemReceipt(query: OrderQuery, scope: CheckScope, paymentEntryId: string): Promise<CheckItemReceiptLine[]> {
  const { rows } = await query(`SELECT a.order_item_id,i.product_name,
    count(*)::integer AS quantity,sum(a.amount_minor)::integer AS amount_minor
    FROM public.pos_cash_check_item_allocations a JOIN public.order_items i ON i.id=a.order_item_id
    WHERE a.tenant_id=$1 AND a.location_id=$2 AND a.check_id=$3 AND a.payment_entry_id=$4
    GROUP BY a.order_item_id,i.product_name ORDER BY a.order_item_id`, [...scopeValues(scope), paymentEntryId])
  return rows.map(row => ({
    itemId: String(row.order_item_id), name: String(row.product_name), quantity: Number(row.quantity), amountMinor: Number(row.amount_minor),
  }))
}
