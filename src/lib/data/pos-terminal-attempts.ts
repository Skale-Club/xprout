import { OrderDataError, type OrderQuery } from './orders'

type TerminalLocationScope = { tenantId: string; locationId: string }
export type TerminalOrderScope = TerminalLocationScope & { orderId: string }
export type TerminalReaderConfig = { readerId: string; stripeLocationId: string }

const states = ['reserved', 'starting', 'reader', 'declined', 'paid', 'canceled'] as const
type TerminalAttemptState = typeof states[number]
export type TerminalAttempt = TerminalReaderConfig & {
  orderId: string
  amountMinor: number
  state: TerminalAttemptState
  generation: number
  providerIntentId: string | null
  startedAt: string | null
  commandAt: string | null
  submittedAt: string | null
  confirmedAt: string | null
}

const steps = ['start', 'attach', 'mark_submitted', 'decline', 'retry', 'paid', 'cancel_reserved', 'provider_canceled'] as const
export type TerminalAttemptStep = { kind: typeof steps[number]; generation: number; intentId?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PROVIDER_READER = /^tmr_[A-Za-z0-9]{1,124}$/
const PROVIDER_LOCATION = /^tml_[A-Za-z0-9]{1,124}$/
const PROVIDER_INTENT = /^pi_[A-Za-z0-9]{1,124}$/

const FIELDS = `order_id,reader_id,stripe_location_id,amount_minor,state,generation,provider_intent_id,
  started_at,command_at,submitted_at,confirmed_at`

function validId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function validateScope(scope: TerminalLocationScope, orderId?: string) {
  if (!validId(scope.tenantId) || !validId(scope.locationId) || (orderId !== undefined && !validId(orderId))) {
    throw new OrderDataError(400, 'Invalid card sale scope')
  }
}

function unavailable() {
  return new OrderDataError(503, 'Card sale data is unavailable')
}

function timestamp(value: unknown): string | null {
  if (value === null) return null
  if (!(value instanceof Date) && typeof value !== 'string') throw unavailable()
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) throw unavailable()
  return date.toISOString()
}

function attempt(row: Record<string, unknown>): TerminalAttempt {
  const {
    order_id: orderId, reader_id: readerId, stripe_location_id: stripeLocationId, amount_minor: amountMinor,
    state, generation, provider_intent_id: providerIntentId, started_at, command_at, submitted_at, confirmed_at,
  } = row
  if (!validId(orderId) || typeof readerId !== 'string' || !PROVIDER_READER.test(readerId)
    || typeof stripeLocationId !== 'string' || !PROVIDER_LOCATION.test(stripeLocationId)
    || typeof amountMinor !== 'number' || !Number.isInteger(amountMinor) || amountMinor < 50 || amountMinor > 99_999_999
    || typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0
    || typeof state !== 'string' || !(states as readonly string[]).includes(state)
    || (providerIntentId !== null && (typeof providerIntentId !== 'string' || !PROVIDER_INTENT.test(providerIntentId)))) {
    throw unavailable()
  }
  return {
    orderId, readerId, stripeLocationId, amountMinor, state: state as TerminalAttemptState, generation, providerIntentId,
    startedAt: timestamp(started_at), commandAt: timestamp(command_at), submittedAt: timestamp(submitted_at),
    confirmedAt: timestamp(confirmed_at),
  }
}

export async function terminalAttemptSchemaReady(query: OrderQuery): Promise<boolean> {
  return (await query(`SELECT to_regclass('public.pos_terminal_attempts') IS NOT NULL
    AND to_regprocedure('public.reserve_pos_terminal_attempt(uuid,uuid,uuid,text,text)') IS NOT NULL
    AND to_regprocedure('public.transition_pos_terminal_attempt(uuid,uuid,uuid,text,integer,text)') IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.orders')
      AND tgname='guard_pos_terminal_order' AND tgenabled='O' AND NOT tgisinternal) AS ready`)).rows[0]?.ready === true
}

export async function readTerminalAttempt(query: OrderQuery, scope: TerminalOrderScope): Promise<TerminalAttempt | null> {
  validateScope(scope, scope.orderId)
  const row = (await query(`SELECT ${FIELDS} FROM public.pos_terminal_attempts
    WHERE tenant_id=$1 AND location_id=$2 AND order_id=$3`, [scope.tenantId, scope.locationId, scope.orderId])).rows[0]
  return row ? attempt(row) : null
}

export async function listTerminalAttempts(query: OrderQuery, scope: TerminalLocationScope, focusOrderId?: string): Promise<TerminalAttempt[]> {
  validateScope(scope, focusOrderId)
  return (await query(`SELECT ${FIELDS} FROM public.pos_terminal_attempts
    WHERE tenant_id=$1 AND location_id=$2 AND (state NOT IN ('paid','canceled') OR order_id=$3)
    ORDER BY (order_id=$3) DESC NULLS LAST, (state IN ('starting','reader','declined')) DESC, created_at, order_id LIMIT 100`,
  [scope.tenantId, scope.locationId, focusOrderId ?? null])).rows.map(attempt)
}

export async function reserveTerminalAttempt(query: OrderQuery, scope: TerminalOrderScope, config: TerminalReaderConfig, replayed: boolean): Promise<TerminalAttempt> {
  validateScope(scope, scope.orderId)
  if (!replayed) {
    if (!PROVIDER_READER.test(config.readerId) || !PROVIDER_LOCATION.test(config.stripeLocationId)) {
      throw new OrderDataError(400, 'Invalid card reader configuration')
    }
    const result = (await query('SELECT public.reserve_pos_terminal_attempt($1,$2,$3,$4,$5) AS result',
      [scope.tenantId, scope.locationId, scope.orderId, config.readerId, config.stripeLocationId])).rows[0]?.result
    if (result === 'missing') throw new OrderDataError(404, 'Card sale was not found')
    if (result === 'invalid') throw new OrderDataError(409, 'This order cannot be reserved for card payment')
    if (result !== 'ok') throw unavailable()
  }
  const value = await readTerminalAttempt(query, scope)
  if (!value) throw new OrderDataError(409, 'This order attempt has no Terminal reservation')
  return value
}

export async function transitionTerminalAttempt(query: OrderQuery, scope: TerminalOrderScope, step: TerminalAttemptStep): Promise<TerminalAttempt> {
  validateScope(scope, scope.orderId)
  if (!steps.includes(step.kind) || !Number.isInteger(step.generation) || step.generation < 0 || step.generation > 2_147_483_647
    || (step.intentId !== undefined && !PROVIDER_INTENT.test(step.intentId))) {
    throw new OrderDataError(400, 'Invalid card sale operation')
  }
  const result = (await query('SELECT public.transition_pos_terminal_attempt($1,$2,$3,$4,$5,$6) AS result',
    [scope.tenantId, scope.locationId, scope.orderId, step.kind, step.generation, step.intentId ?? null])).rows[0]?.result
  if (result === 'missing') throw new OrderDataError(404, 'Card sale was not found')
  if (result === 'reader_busy') throw new OrderDataError(409, 'The card reader is already reserved for another sale', 'reader_busy')
  if (result === 'intent_conflict') throw new OrderDataError(409, 'The card payment does not match its reservation')
  if (result === 'invalid') throw new OrderDataError(400, 'Invalid card sale operation')
  if (result !== 'ok') throw unavailable()
  const value = await readTerminalAttempt(query, scope)
  if (!value) throw unavailable()
  return value
}
