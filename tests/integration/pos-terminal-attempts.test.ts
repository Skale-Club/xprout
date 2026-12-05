// Fresh disposable loopback PostgreSQL only. No app environment or provider secrets are loaded.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import Stripe from 'stripe'
import { createPosTerminalFixture } from '../../scripts/pos-terminal-fixture.mjs'
import type { OrderQuery } from '../../src/lib/data/orders'
import { advanceTerminalCheckout, type TerminalCheckoutCommand } from '../../src/lib/orders/pos-terminal-checkout'
import { createStripeTerminalSandbox } from '../../src/lib/orders/pos-terminal-sandbox'
import {
  listTerminalAttempts, readTerminalAttempt, reserveTerminalAttempt, terminalAttemptSchemaReady, transitionTerminalAttempt,
  type TerminalAttemptStep, type TerminalOrderScope, type TerminalReaderConfig,
} from '../../src/lib/data/pos-terminal-attempts'

const url = process.env.POS_TERMINAL_DISPOSABLE_DATABASE_URL
if (!url) throw Error('Explicit POS_TERMINAL_DISPOSABLE_DATABASE_URL required')
const target = new URL(url)
if (target.protocol !== 'postgresql:' || !['127.0.0.1','localhost'].includes(target.hostname)
  || !target.port || target.port === '5432' || target.pathname !== '/xmartmenu'
  || target.username !== 'xmartmenu_owner' || target.search || target.hash) throw Error('Not a disposable POS database')
const database = new pg.Pool({ connectionString: url, max: 5, statement_timeout: 5000 })

async function runtime<T>(operation: (query: OrderQuery) => Promise<T>) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE xmartmenu_runtime')
    const result = await operation((sql, values) => client.query(sql, values))
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

before(async () => {
  const guard = await database.query(`SELECT to_regclass('public.orders') IS NULL AS empty,
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('xmartmenu_runtime','anon','authenticated')) AS existing_roles`)
  if (!guard.rows[0]?.empty || guard.rows[0].existing_roles) throw Error('Terminal fixture requires a fresh database')
  await database.query(`CREATE ROLE xmartmenu_runtime BYPASSRLS NOLOGIN;
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY,is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.locations(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),
      is_active boolean NOT NULL DEFAULT true,UNIQUE(id,tenant_id));
    CREATE TABLE public.orders(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),
      location_id uuid REFERENCES public.locations(id),currency text,status text,total numeric(12,3),subtotal numeric(12,3),
      tip_cents integer,delivery_fee_cents integer,discount_cents integer,tax_cents integer,promo_code text,
      payment_intent_id text,cash_collection_id uuid,pos_table_check_id uuid,table_id uuid,customer_id uuid,
      order_type text,updated_at timestamptz);
    GRANT SELECT ON public.orders TO xmartmenu_runtime;
    GRANT UPDATE (status,total,payment_intent_id,cash_collection_id,pos_table_check_id) ON public.orders TO xmartmenu_runtime;`)
  assert.equal(await runtime(terminalAttemptSchemaReady), false)
  for (const migration of ['20261204172000_order_payment_confirmation.sql','20261204190000_pos_terminal_attempts.sql']) {
    const sql = await readFile(new URL(`../../docs/owned-schema/${migration}`,import.meta.url), 'utf8')
    await database.query(sql)
    await database.query(sql)
  }
  assert.equal(await runtime(terminalAttemptSchemaReady), true)
})
after(() => database.end())

const fixtureToken = () => randomUUID().replaceAll('-','')
const terminalReader = (): TerminalReaderConfig => ({ readerId: `tmr_${fixtureToken()}`, stripeLocationId: `tml_${fixtureToken()}` })

async function order(currency = 'USD', amount = '16.70'): Promise<TerminalOrderScope> {
  const tenantId = randomUUID(), locationId = randomUUID(), orderId = randomUUID()
  await database.query('INSERT INTO public.tenants(id) VALUES($1)', [tenantId])
  await database.query('INSERT INTO public.locations(id,tenant_id) VALUES($1,$2)', [locationId,tenantId])
  await database.query(`INSERT INTO public.orders(id,tenant_id,location_id,currency,status,total,subtotal,tip_cents,
    delivery_fee_cents,discount_cents,tax_cents,order_type) VALUES($1,$2,$3,$4,'awaiting_payment',$5,$5,0,0,0,0,'pickup')`,
  [orderId,tenantId,locationId,currency,amount])
  return { tenantId, locationId, orderId }
}

function reserve(scope: TerminalOrderScope, config: TerminalReaderConfig, replayed = false) {
  return runtime(query => reserveTerminalAttempt(query, scope, config, replayed))
}

function transition(scope: TerminalOrderScope, step: TerminalAttemptStep) {
  return runtime(query => transitionTerminalAttempt(query, scope, step))
}

test('the coordinator reconciles a lost reader response, reuses one intent after decline, and releases the kitchen only on capture', async () => {
  const fixture = createPosTerminalFixture()
  fixture.server.listen(0, '127.0.0.1')
  await once(fixture.server, 'listening')
  try {
    const address = fixture.server.address()
    if (!address || typeof address === 'string') throw new Error('Missing loopback fixture port')
    const gateway = createStripeTerminalSandbox(new Stripe('sk_test_terminal_database_fixture', {
      host: '127.0.0.1', port: address.port, protocol: 'http', apiVersion: '2026-04-22.dahlia', telemetry: false,
    }))
    const scope = await order('USD', '16.70')
    await reserve(scope, { readerId: 'tmr_rehearsal', stripeLocationId: 'tml_rehearsal' })
    const read = () => runtime(query => readTerminalAttempt(query, scope))
    const store = { read, transition: (step: TerminalAttemptStep) => transition(scope, step) }
    const act = (action: TerminalCheckoutCommand['action'], generation: number) =>
      advanceTerminalCheckout({ orderId: scope.orderId, action, generation }, store, gateway)

    fixture.dropNextProcessResponses(2)
    assert.deepEqual(await act('start', 0), { found: true, warning: 'provider_pending' })
    const first = await read()
    assert.ok(first?.providerIntentId)
    assert.equal(first.generation, 1)
    assert.equal(first.submittedAt, null)
    assert.equal((await readOrder(scope)).status, 'awaiting_payment')

    await act('start', 1)
    assert.ok((await read())?.submittedAt)
    fixture.presentCard('declined')
    await act('refresh', 1)
    assert.equal((await read())?.state, 'declined')
    assert.equal((await readOrder(scope)).status, 'awaiting_payment')

    await Promise.all([act('retry', 1), act('retry', 1)])
    const retry = await read()
    assert.equal(retry?.generation, 2)
    assert.equal(retry?.providerIntentId, first.providerIntentId)
    assert.equal((await readOrder(scope)).payment_confirmed_at, null)
    fixture.presentCard('approved')
    await act('refresh', 2)
    assert.equal((await read())?.state, 'paid')
    const captured = await readOrder(scope)
    assert.equal(captured.status, 'paid')
    assert.equal(captured.capture_matches, true)
    assert.equal(captured.payment_intent_id, null)
    await act('refresh', 2)
    assert.deepEqual(await readOrder(scope), captured)
  } finally {
    const closed = once(fixture.server, 'close')
    fixture.server.close()
    fixture.server.closeAllConnections()
    await closed
  }
})

async function readOrder(scope: TerminalOrderScope) {
  return (await database.query(`SELECT o.status,o.payment_confirmed_at,o.payment_intent_id,o.pos_terminal_reserved,
    o.payment_confirmed_at=a.confirmed_at AS capture_matches
    FROM public.orders o LEFT JOIN public.pos_terminal_attempts a ON a.order_id=o.id WHERE o.id=$1`, [scope.orderId])).rows[0]
}

test('reservation derives exact minor units and replay recovers the scoped original reader', async () => {
  const scope = await order('usd','16.7')
  await assert.rejects(reserve(scope, terminalReader(), true), { status:409 })
  assert.equal(await runtime(query => readTerminalAttempt(query, scope)), null)
  const reader = terminalReader()
  const reserved = await reserve(scope, reader)
  assert.deepEqual(reserved, {
    orderId: scope.orderId, ...reader, amountMinor:1670, state:'reserved', generation:0,
    providerIntentId:null, startedAt:null, commandAt:null, submittedAt:null, confirmedAt:null,
  })
  assert.deepEqual(await reserve(scope, terminalReader(), true), reserved)
  assert.equal(await runtime(query => readTerminalAttempt(query, { ...scope, locationId:randomUUID() })), null)
  assert.deepEqual(await runtime(query => listTerminalAttempts(query, { ...scope, tenantId:randomUUID() }, scope.orderId)), [])
  assert.deepEqual(await readOrder(scope), {
    status:'awaiting_payment', payment_confirmed_at:null, payment_intent_id:null, pos_terminal_reserved:true, capture_matches:null,
  })
})

test('only unlinked USD pickups with an exact provider amount can reserve card tender', async () => {
  for (const [currency, total] of [['BRL','16.7'],['USD','0.49'],['USD','999999.999'],['USD','5.001']]) {
    const scope = await order(currency, total)
    await assert.rejects(reserve(scope, terminalReader()), { status:409 })
  }
  const scope = await order()
  await database.query('UPDATE public.orders SET customer_id=$2 WHERE id=$1', [scope.orderId,randomUUID()])
  await assert.rejects(reserve(scope, terminalReader()), { status:409 })
  assert.equal((await readOrder(scope)).pos_terminal_reserved, false)
})

test('a reader has one active reservation across restaurants and pending orders stay out of the kitchen', async () => {
  const first = await order(), second = await order()
  const reader = terminalReader()
  await reserve(first,reader)
  await reserve(second,reader)
  const started = await Promise.allSettled([
    transition(first,{ kind:'start',generation:0 }),transition(second,{ kind:'start',generation:0 }),
  ])
  const winner = started.find(result => result.status === 'fulfilled')
  const loser = started.find(result => result.status === 'rejected')
  assert.equal(winner?.value.state,'starting')
  assert.equal(loser?.reason.status,409)
  assert.match(loser?.reason.message,/reader.*already reserved/)
  const winnerScope = winner.value.orderId === first.orderId ? first : second
  const loserScope = winnerScope === first ? second : first
  assert.equal((await readOrder(winnerScope)).status,'awaiting_payment')
  const intent = `pi_${fixtureToken()}`
  await transition(winnerScope,{ kind:'attach',generation:0,intentId:intent })
  await transition(winnerScope,{ kind:'provider_canceled',generation:1,intentId:intent })
  assert.equal((await transition(loserScope,{ kind:'start',generation:0 })).state,'starting')
})

test('only matching provider evidence releases the kitchen and marks payment exactly once', async () => {
  const scope = await order()
  await reserve(scope,terminalReader())
  const starting = await transition(scope,{ kind:'start',generation:0 })
  assert.ok(starting.startedAt)
  assert.deepEqual(await transition(scope,{ kind:'start',generation:0 }),starting)
  const intentId = `pi_${fixtureToken()}`
  const initializing = await transition(scope,{ kind:'attach',generation:0,intentId })
  assert.equal(initializing.generation,1)
  assert.ok(initializing.commandAt)
  assert.equal((await transition(scope,{ kind:'decline',generation:1,intentId })).state,'reader')
  await transition(scope,{ kind:'mark_submitted',generation:1,intentId })
  assert.equal((await transition(scope,{ kind:'decline',generation:1,intentId })).state,'declined')
  const retried = await transition(scope,{ kind:'retry',generation:1 })
  assert.equal(retried.generation,2)
  assert.equal(retried.submittedAt,null)
  assert.equal(retried.providerIntentId,intentId)
  assert.deepEqual(await transition(scope,{ kind:'retry',generation:1 }),retried)
  assert.deepEqual(await transition(scope,{ kind:'paid',generation:1,intentId }),retried)
  await assert.rejects(transition(scope,{ kind:'paid',generation:2,intentId:'pi_wrong' }),{ status:409 })
  assert.equal((await readOrder(scope)).status,'awaiting_payment')
  const paid = await transition(scope,{ kind:'paid',generation:2,intentId })
  assert.equal(paid.state,'paid')
  const recorded = await readOrder(scope)
  assert.equal(recorded.status,'paid')
  assert.equal(recorded.payment_intent_id,null)
  assert.equal(recorded.capture_matches,true)
  assert.equal(recorded.payment_confirmed_at.toISOString(),paid.confirmedAt)
  for (const status of ['preparing','ready','done']) {
    await runtime(query => query('UPDATE public.orders SET status=$2 WHERE id=$1',[scope.orderId,status]))
  }
  assert.deepEqual(await transition(scope,{ kind:'paid',generation:2,intentId }),paid)
  assert.equal((await readOrder(scope)).status,'done')
  assert.deepEqual(await runtime(query => listTerminalAttempts(query, scope)),[])
  assert.deepEqual(await runtime(query => listTerminalAttempts(query, scope,scope.orderId)),[paid])
})

test('ordinary cash, web checkout, kitchen release and state mutations cannot race a reserved card sale', async () => {
  const scope = await order()
  await reserve(scope,terminalReader())
  for (const statement of [
    'UPDATE public.orders SET status = \'cancelled\' WHERE id=$1',
    'UPDATE public.orders SET status = \'paid\' WHERE id=$1',
    'UPDATE public.orders SET payment_intent_id = \'pi_guest\' WHERE id=$1',
    'UPDATE public.orders SET total = 9 WHERE id=$1',
    'UPDATE public.orders SET cash_collection_id = gen_random_uuid() WHERE id=$1',
    'UPDATE public.orders SET pos_table_check_id = gen_random_uuid() WHERE id=$1',
  ]) {
    await assert.rejects(runtime(query => query(statement,[scope.orderId])),{ code:'23514' })
  }
  await assert.rejects(runtime(query => query('UPDATE public.pos_terminal_attempts SET state=\'starting\' WHERE order_id=$1',[scope.orderId])),
    { code:'42501' })
  const canceled = await transition(scope,{ kind:'cancel_reserved',generation:0 })
  assert.equal(canceled.state,'canceled')
  assert.equal((await readOrder(scope)).status,'cancelled')
  await assert.rejects(
    database.query('DELETE FROM public.pos_terminal_attempts WHERE order_id=$1',[scope.orderId]),{ code:'23514' },
  )
  const online = await order()
  await runtime(query => query("UPDATE public.orders SET status='paid',payment_intent_id='pi_online' WHERE id=$1",[online.orderId]))
  assert.ok((await readOrder(online)).payment_confirmed_at)
})

test('an older repeatable-read web checkout cannot write through a committed reservation', async () => {
  const scope = await order()
  const competitor = await database.connect()
  try {
    await competitor.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    await competitor.query('SET LOCAL ROLE xmartmenu_runtime')
    await competitor.query('SELECT id FROM public.orders WHERE id=$1',[scope.orderId])
    await reserve(scope,terminalReader())
    await assert.rejects(
      competitor.query("UPDATE public.orders SET payment_intent_id='pi_oldCheckout' WHERE id=$1",[scope.orderId]),
      { code:'40001' },
    )
  } finally {
    await competitor.query('ROLLBACK')
    competitor.release()
  }
})
