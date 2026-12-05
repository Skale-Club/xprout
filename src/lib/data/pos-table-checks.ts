import { randomBytes, randomUUID } from 'node:crypto'
import { cashCurrencyDigits } from '../orders/cash-money'
import { OrderDataError, type OrderQuery } from './orders'

export type TableCheckContext = {
  tenantId: string
  actorId: string
  role: 'store-admin' | 'store-staff' | 'superadmin'
  locationId: string
}

type CheckScope = Pick<TableCheckContext, 'tenantId' | 'locationId'> & { checkId: string }

export type TableCheckBalance = {
  id: string
  tableId: string
  locationId: string
  tableName: string
  currency: string
  totalMinor: number
  paidMinor: number
  dueMinor: number
  closedAt: string | null
  openedAt: string
}

export type TableCheck = TableCheckBalance & { token: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KEY = /^[A-Za-z0-9._:-]{8,128}$/
const TOKEN = /^[A-Za-z0-9_-]{32}$/
const CHECK_FIELDS = `c.id,c.table_id AS "tableId",c.location_id AS "locationId",c.table_name AS "tableName",c.currency,
  to_jsonb(c.opened_at) AS "openedAt",to_jsonb(c.closed_at) AS "closedAt",b.total_minor AS "totalMinor",b.paid_minor AS "paidMinor"`
const CHECK_BALANCE_JOIN = `CROSS JOIN LATERAL public.pos_table_check_amounts(c.id,c.tenant_id,c.location_id) b`

function validId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function validateContext(context: TableCheckContext) {
  if (!['store-admin', 'store-staff', 'superadmin'].includes(context.role)) throw new OrderDataError(403, 'Forbidden')
  if (![context.tenantId, context.actorId, context.locationId].every(validId)) {
    throw new OrderDataError(400, 'Invalid table check context')
  }
}

function balance(row: Record<string, unknown>): TableCheckBalance {
  const totalMinor = Number(row.totalMinor)
  const paidMinor = Number(row.paidMinor)
  if (row.totalMinor == null || row.paidMinor == null || !Number.isSafeInteger(totalMinor)
    || !Number.isSafeInteger(paidMinor) || paidMinor < 0 || totalMinor < paidMinor) {
    throw new OrderDataError(503, 'Table check balance is unavailable')
  }
  return {
    id: row.id as string, tableId: row.tableId as string, locationId: row.locationId as string,
    tableName: row.tableName as string, currency: row.currency as string,
    openedAt: row.openedAt as string, closedAt: row.closedAt as string | null,
    totalMinor, paidMinor, dueMinor: totalMinor - paidMinor,
  }
}

export async function tableCheckSchemaReady(query: OrderQuery) {
  return (await query(`SELECT to_regclass('public.pos_table_checks') IS NOT NULL
    AND to_regprocedure('public.pos_table_check_amounts(uuid,uuid,uuid)') IS NOT NULL
    AND to_regprocedure('public.move_pos_table_check(uuid,uuid,uuid,uuid,uuid,text)') IS NOT NULL
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='orders' AND column_name='pos_table_check_id')
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='pos_cash_entries' AND column_name='table_check_id') AS ready`)).rows[0]?.ready === true
}

export async function tableCheckRefundSchemaReady(query: OrderQuery) {
  return (await query(`SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.pos_cash_entries')
    AND tgname='pos_cash_entries_check_refund_guard' AND tgenabled='O' AND NOT tgisinternal) AS ready`)).rows[0]?.ready === true
}

export async function listOpenTableChecks(query: OrderQuery, context: TableCheckContext): Promise<TableCheckBalance[]> {
  validateContext(context)
  const result = await query(`SELECT ${CHECK_FIELDS} FROM public.pos_table_checks c ${CHECK_BALANCE_JOIN}
    WHERE c.tenant_id=$1 AND c.location_id=$2 AND c.closed_at IS NULL ORDER BY c.opened_at,c.id`, [context.tenantId, context.locationId])
  return result.rows.map(balance)
}

export async function openTableCheck(query: OrderQuery, context: TableCheckContext, tableId: string, key: string): Promise<TableCheckBalance> {
  validateContext(context)
  if (!validId(tableId) || typeof key !== 'string' || !KEY.test(key)) throw new OrderDataError(400, 'Invalid table check opening')
  const scope = [context.tenantId, context.locationId]
  const replay = async () => {
    const found = (await query(`SELECT id,opened_table_id,opened_by FROM public.pos_table_checks
      WHERE tenant_id=$1 AND location_id=$2 AND open_key=$3`, [...scope, key])).rows[0]
    if (!found) return null
    if (found.opened_table_id !== tableId.toLowerCase() || found.opened_by !== context.actorId.toLowerCase()) {
      throw new OrderDataError(409, 'Table check opening key was already used')
    }
    return String(found.id)
  }
  let checkId = await replay()
  if (!checkId) {
    const table = (await query(`SELECT r.name,s.currency FROM public.restaurant_tables r
      JOIN public.locations l ON l.id=r.location_id AND l.tenant_id=r.tenant_id AND l.is_active
      JOIN public.tenants t ON t.id=r.tenant_id AND t.is_active
      LEFT JOIN public.tenant_settings s ON s.tenant_id=r.tenant_id
      WHERE r.tenant_id=$1 AND r.location_id=$2 AND r.id=$3 AND r.is_active FOR UPDATE OF r FOR SHARE OF l`, [...scope, tableId])).rows[0]
    if (!table) throw new OrderDataError(404, 'Active table not found at this location')
    const currency = typeof table.currency === 'string' ? table.currency.toUpperCase() : ''
    if (!/^[A-Z]{3}$/.test(currency)) throw new OrderDataError(409, 'Set a restaurant currency before opening a table check')
    const inserted = (await query(`INSERT INTO public.pos_table_checks
      (id,tenant_id,location_id,table_id,opened_table_id,table_name,currency,minor_unit_digits,token,opened_by,open_key)
      VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id`,
    [randomUUID(), ...scope, tableId, table.name, currency, cashCurrencyDigits(currency), randomBytes(24).toString('base64url'), context.actorId, key])).rows[0]
    checkId = typeof inserted?.id === 'string' ? inserted.id : await replay()
    if (!checkId) throw new OrderDataError(409, 'A check is already open for this table')
  }
  const result = await readTableCheckBalance(query, { tenantId: context.tenantId, locationId: context.locationId, checkId })
  if (!result) throw new OrderDataError(503, 'Table check is unavailable')
  return result
}

export async function closeTableCheck(query: OrderQuery, context: TableCheckContext, checkId: string): Promise<TableCheckBalance> {
  validateContext(context)
  const scope = { tenantId: context.tenantId, locationId: context.locationId, checkId }
  const check = await readTableCheckBalance(query, scope, true)
  if (!check) throw new OrderDataError(404, 'Table check not found at this location')
  if (check.closedAt) return check
  if (check.dueMinor !== 0) throw new OrderDataError(409, 'Collect the remaining balance before closing the table check')
  const closed = (await query(`UPDATE public.pos_table_checks SET closed_at=statement_timestamp(),closed_by=$4
    WHERE tenant_id=$1 AND location_id=$2 AND id=$3 AND closed_at IS NULL RETURNING to_jsonb(closed_at) AS "closedAt"`,
  [context.tenantId, context.locationId, checkId, context.actorId])).rows[0]
  if (typeof closed?.closedAt !== 'string') throw new OrderDataError(409, 'Table check changed during closing')
  return { ...check, closedAt: closed.closedAt }
}

export async function transferTableCheck(query: OrderQuery, context: TableCheckContext, checkId: string,
  sourceTableId: string, destinationTableId: string): Promise<TableCheckBalance> {
  validateContext(context)
  if (![checkId, sourceTableId, destinationTableId].every(validId) || sourceTableId.toLowerCase() === destinationTableId.toLowerCase()) {
    throw new OrderDataError(400, 'Choose another table for this check')
  }
  const moved = (await query('SELECT public.move_pos_table_check($1,$2,$3,$4,$5,$6) AS result',
    [checkId, context.tenantId, context.locationId, sourceTableId, destinationTableId, randomBytes(24).toString('base64url')])).rows[0]?.result
  switch (moved) {
    case 'moved': break
    case 'check_missing': throw new OrderDataError(404, 'Table check not found at this location')
    case 'destination_missing': throw new OrderDataError(404, 'Destination table not found at this location')
    case 'destination_occupied': throw new OrderDataError(409, 'The destination table already has an open check')
    case 'source_changed': throw new OrderDataError(409, 'This check is no longer at the source table')
    case 'closed': throw new OrderDataError(409, 'This table check is closed')
    default: throw new OrderDataError(503, 'Table check could not be transferred')
  }
  const check = await readTableCheckBalance(query, { tenantId: context.tenantId, locationId: context.locationId, checkId })
  if (!check) throw new OrderDataError(503, 'Table check is unavailable')
  return check
}

export async function readTableCheckBalance(query: OrderQuery, scope: CheckScope, lock = false): Promise<TableCheckBalance | null> {
  if (![scope.tenantId, scope.locationId, scope.checkId].every(validId)) throw new OrderDataError(400, 'Invalid table check')
  const values = [scope.tenantId, scope.locationId, scope.checkId]
  if (lock) {
    const locked = await query(`SELECT id FROM public.pos_table_checks WHERE tenant_id=$1 AND location_id=$2 AND id=$3 FOR UPDATE`, values)
    if (locked.rows.length === 0) return null
  }
  // A separate statement after acquiring the lock sees a preceding collector's commit in READ COMMITTED.
  const row = (await query(`SELECT ${CHECK_FIELDS} FROM public.pos_table_checks c ${CHECK_BALANCE_JOIN}
    WHERE c.tenant_id=$1 AND c.location_id=$2 AND c.id=$3`, values)).rows[0]
  return row ? balance(row) : null
}

/** The invite token is only selected for authorized, single-check server reads. */
export async function readTableCheck(query: OrderQuery, context: TableCheckContext, checkId: string): Promise<TableCheck | null> {
  return readCheck(query, context, checkId, 'c.id=$3')
}

export async function readTableCheckForTable(query: OrderQuery, context: TableCheckContext, tableId: string): Promise<TableCheck | null> {
  return readCheck(query, context, tableId, 'c.table_id=$3 AND c.closed_at IS NULL')
}

async function readCheck(query: OrderQuery, context: TableCheckContext, id: string, condition: string): Promise<TableCheck | null> {
  validateContext(context)
  if (!validId(id)) throw new OrderDataError(400, 'Invalid table check')
  const row = (await query(`SELECT ${CHECK_FIELDS},c.token FROM public.pos_table_checks c ${CHECK_BALANCE_JOIN}
    WHERE c.tenant_id=$1 AND c.location_id=$2 AND ${condition}`, [context.tenantId, context.locationId, id])).rows[0]
  return row ? { ...balance(row), token: String(row.token) } : null
}

type OrderCheck = {
  tenantId: string
  locationId: string | null
  tableId: string
  checkId?: string
  token?: string
  replayKey?: string
}

export async function lockTableCheckForOrder(query: OrderQuery, scope: OrderCheck): Promise<Pick<TableCheckBalance, 'id' | 'currency' | 'locationId' | 'closedAt'>> {
  if (!validId(scope.tenantId) || !validId(scope.tableId) || (scope.locationId !== null && !validId(scope.locationId))
    || (scope.checkId !== undefined && !validId(scope.checkId))
    || (scope.token !== undefined && (typeof scope.token !== 'string' || !TOKEN.test(scope.token)))
    || (!scope.checkId && !scope.token)) throw new OrderDataError(400, 'Invalid table check')
  const table = (await query(`SELECT r.location_id FROM public.restaurant_tables r
    JOIN public.locations l ON l.id=r.location_id AND l.tenant_id=r.tenant_id AND l.is_active
    WHERE r.tenant_id=$1 AND ($2::uuid IS NULL OR r.location_id=$2) AND r.id=$3 AND r.is_active FOR SHARE OF r,l`,
  [scope.tenantId, scope.locationId, scope.tableId])).rows[0]
  if (!table) throw new OrderDataError(404, 'Table check not found')
  const check = (await query(`SELECT c.id,c.currency,c.location_id AS "locationId",to_jsonb(c.closed_at) AS "closedAt"
    FROM public.pos_table_checks c WHERE c.tenant_id=$1 AND c.location_id=$2 AND c.table_id=$3
      AND ($4::uuid IS NULL OR c.id=$4) AND ($5::text IS NULL OR c.token=$5) FOR UPDATE`,
  [scope.tenantId, table.location_id, scope.tableId, scope.checkId ?? null, scope.token ?? null])).rows[0]
  if (!check) throw new OrderDataError(404, 'Table check not found')
  if (check.closedAt) {
    const replay = scope.replayKey && (await query(`SELECT id FROM public.orders
      WHERE tenant_id=$1 AND location_id=$2 AND table_id=$3 AND pos_table_check_id=$4 AND idempotency_key=$5`,
    [scope.tenantId, check.locationId, scope.tableId, check.id, scope.replayKey])).rows[0]
    if (!replay) throw new OrderDataError(409, 'This table check is closed')
  }
  return { id: String(check.id), currency: String(check.currency), locationId: String(check.locationId), closedAt: check.closedAt as string | null }
}
