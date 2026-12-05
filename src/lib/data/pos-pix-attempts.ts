import { OrderDataError, type OrderQuery } from './orders'

type PixLocationScope = { tenantId: string; locationId: string }
export type PixOrderScope = PixLocationScope & { orderId: string }

const states = ['reserved', 'creating', 'pending', 'paid', 'expired', 'canceled'] as const

export type PixAttempt = {
  orderId: string
  amountMinor: number
  state: typeof states[number]
  chargeId: string | null
  payload: string | null
  expiresAt: string | null
  confirmedAt: string | null
}

export type PixAttemptStep =
  | { kind: 'start' | 'cancel_reserved' }
  | { kind: 'attach'; chargeId: string; payload: string; expiresAt: string }
  | { kind: 'paid'; chargeId: string; paidAt: string }
  | { kind: 'expire' | 'provider_cancel'; chargeId: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CHARGE_ID = /^pxs_[a-f0-9]{32}$/
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const FIELDS = 'order_id,amount_minor,state,charge_id,payload,expires_at,confirmed_at'

function validId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function validateScope(scope: PixLocationScope, orderId?: string) {
  if (!validId(scope.tenantId) || !validId(scope.locationId) || (orderId !== undefined && !validId(orderId))) {
    throw new OrderDataError(400, 'Invalid Pix sale scope')
  }
}

function unavailable() {
  return new OrderDataError(503, 'Pix sale data is unavailable')
}

function timestamp(value: unknown): string | null {
  if (value === null) return null
  if (!(value instanceof Date) && typeof value !== 'string') throw unavailable()
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) throw unavailable()
  return date.toISOString()
}

function validProviderTimestamp(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}

function attempt(row: Record<string, unknown>): PixAttempt {
  const { order_id: orderId, amount_minor: amountMinor, state, charge_id: chargeId, payload, expires_at, confirmed_at } = row
  if (!validId(orderId) || typeof amountMinor !== 'number' || !Number.isInteger(amountMinor)
    || amountMinor < 1 || amountMinor > 99_999_999 || typeof state !== 'string' || !(states as readonly string[]).includes(state)
    || (chargeId !== null && (typeof chargeId !== 'string' || !CHARGE_ID.test(chargeId)))) {
    throw unavailable()
  }
  if (payload !== (chargeId === null ? null : `XPROUT-PIX-TEST:${chargeId}`)) throw unavailable()
  return {
    orderId, amountMinor, state: state as PixAttempt['state'], chargeId, payload: typeof payload === 'string' ? payload : null,
    expiresAt: timestamp(expires_at), confirmedAt: timestamp(confirmed_at),
  }
}

export async function pixAttemptSchemaReady(query: OrderQuery): Promise<boolean> {
  return (await query(`SELECT to_regclass('public.pos_pix_attempts') IS NOT NULL
    AND to_regprocedure('public.reserve_pos_pix_attempt(uuid,uuid,uuid)') IS NOT NULL
    AND to_regprocedure('public.transition_pos_pix_attempt(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz)') IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.orders')
      AND tgname='guard_pos_pix_order' AND tgenabled='O' AND NOT tgisinternal) AS ready`)).rows[0]?.ready === true
}

export async function readPixAttempt(query: OrderQuery, scope: PixOrderScope): Promise<PixAttempt | null> {
  validateScope(scope, scope.orderId)
  const row = (await query(`SELECT ${FIELDS} FROM public.pos_pix_attempts WHERE tenant_id=$1 AND location_id=$2 AND order_id=$3`,
    [scope.tenantId, scope.locationId, scope.orderId])).rows[0]
  return row ? attempt(row) : null
}

export async function listPixAttempts(query: OrderQuery, scope: PixLocationScope, focusOrderId?: string): Promise<PixAttempt[]> {
  validateScope(scope, focusOrderId)
  return (await query(`SELECT ${FIELDS} FROM public.pos_pix_attempts
    WHERE tenant_id=$1 AND location_id=$2 AND (state IN ('reserved','creating','pending') OR order_id=$3)
    ORDER BY (order_id=$3) DESC NULLS LAST, (state IN ('creating','pending')) DESC, created_at, order_id LIMIT 100`,
  [scope.tenantId, scope.locationId, focusOrderId ?? null])).rows.map(attempt)
}

export async function reservePixAttempt(query: OrderQuery, scope: PixOrderScope, replayed: boolean): Promise<PixAttempt> {
  validateScope(scope, scope.orderId)
  if (!replayed) {
    const result = (await query('SELECT public.reserve_pos_pix_attempt($1,$2,$3) AS result',
      [scope.tenantId, scope.locationId, scope.orderId])).rows[0]?.result
    if (result === 'missing') throw new OrderDataError(404, 'Pix sale was not found')
    if (result === 'invalid') throw new OrderDataError(409, 'This order cannot be reserved for Pix payment')
    if (result !== 'ok') throw unavailable()
  }
  const value = await readPixAttempt(query, scope)
  if (!value) throw new OrderDataError(409, 'This order attempt has no Pix reservation')
  return value
}

export async function transitionPixAttempt(query: OrderQuery, scope: PixOrderScope, step: PixAttemptStep): Promise<PixAttempt> {
  validateScope(scope, scope.orderId)
  const chargeId = 'chargeId' in step ? step.chargeId : null
  const payload = step.kind === 'attach' ? step.payload : null
  const expiresAt = step.kind === 'attach' ? step.expiresAt : null
  const paidAt = step.kind === 'paid' ? step.paidAt : null
  if ((chargeId !== null && !CHARGE_ID.test(chargeId))
    || (step.kind === 'attach' && (payload !== `XPROUT-PIX-TEST:${chargeId}` || !validProviderTimestamp(expiresAt)))
    || (step.kind === 'paid' && !validProviderTimestamp(paidAt))) {
    throw new OrderDataError(400, 'Invalid Pix sale evidence')
  }
  const result = (await query('SELECT public.transition_pos_pix_attempt($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [scope.tenantId, scope.locationId, scope.orderId, step.kind, chargeId, payload, expiresAt, paidAt])).rows[0]?.result
  if (result === 'missing') throw new OrderDataError(404, 'Pix sale was not found')
  if (result === 'invalid') throw new OrderDataError(400, 'Invalid Pix sale evidence')
  if (result === 'conflict') throw new OrderDataError(409, 'The Pix payment does not match its reservation')
  if (result !== 'ok') throw unavailable()
  const value = await readPixAttempt(query, scope)
  if (!value) throw unavailable()
  return value
}
