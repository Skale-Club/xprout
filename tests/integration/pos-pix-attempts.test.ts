// Fresh disposable loopback PostgreSQL only. No app environment or provider secrets are loaded.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { createPosPixFixture } from '../../scripts/pos-pix-fixture.mjs'
import type { OrderQuery } from '../../src/lib/data/orders'
import {
  listPixAttempts, pixAttemptSchemaReady, readPixAttempt, reservePixAttempt, transitionPixAttempt,
  type PixAttemptStep, type PixOrderScope,
} from '../../src/lib/data/pos-pix-attempts'
import { reserveTerminalAttempt } from '../../src/lib/data/pos-terminal-attempts'
import { advancePixCheckout, type PixCheckoutCommand } from '../../src/lib/orders/pos-pix-checkout'
import { createPixSandbox } from '../../src/lib/orders/pos-pix-sandbox'

const url = process.env.POS_PIX_DISPOSABLE_DATABASE_URL
if (!url) throw Error('Explicit POS_PIX_DISPOSABLE_DATABASE_URL required')
const target = new URL(url)
if (target.protocol !== 'postgresql:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
  || !target.port || target.port === '5432' || target.pathname !== '/xmartmenu'
  || target.username !== 'xmartmenu_owner' || target.search || target.hash) throw Error('Not a disposable POS database')
const database = new pg.Pool({ connectionString: url, max: 5, statement_timeout: 5000 })

async function asRole<T>(role: 'xmartmenu_runtime' | 'authenticated', operation: (query: OrderQuery) => Promise<T>) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SET LOCAL ROLE ${role}`)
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

const runtime = <T>(operation: (query: OrderQuery) => Promise<T>) => asRole('xmartmenu_runtime', operation)

before(async () => {
  const guard = await database.query(`SELECT to_regclass('public.orders') IS NULL AS empty,
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('xmartmenu_runtime','anon','authenticated')) AS existing_roles`)
  if (!guard.rows[0]?.empty || guard.rows[0].existing_roles) throw Error('Pix fixture requires a fresh database')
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
  assert.equal(await runtime(pixAttemptSchemaReady), false)
  for (const migration of ['20261204172000_order_payment_confirmation.sql', '20261204190000_pos_terminal_attempts.sql', '20261204200000_pos_pix_attempts.sql']) {
    const sql = await readFile(new URL(`../../docs/owned-schema/${migration}`, import.meta.url), 'utf8')
    await database.query(sql)
    await database.query(sql)
  }
  assert.equal(await runtime(pixAttemptSchemaReady), true)
})
after(() => database.end())

async function order(currency = 'BRL', amount = '16.70', status = 'awaiting_payment'): Promise<PixOrderScope> {
  const tenantId = randomUUID(), locationId = randomUUID(), orderId = randomUUID()
  await database.query('INSERT INTO public.tenants(id) VALUES($1)', [tenantId])
  await database.query('INSERT INTO public.locations(id,tenant_id) VALUES($1,$2)', [locationId, tenantId])
  await database.query(`INSERT INTO public.orders(id,tenant_id,location_id,currency,status,total,subtotal,tip_cents,
    delivery_fee_cents,discount_cents,tax_cents,order_type) VALUES($1,$2,$3,$4,$5,$6,$6,0,0,0,0,'pickup')`,
  [orderId, tenantId, locationId, currency, status, amount])
  return { tenantId, locationId, orderId }
}

const reserve = (scope: PixOrderScope, replayed = false) => runtime(query => reservePixAttempt(query, scope, replayed))
const transition = (scope: PixOrderScope, step: PixAttemptStep) => runtime(query => transitionPixAttempt(query, scope, step))
const find = (scope: PixOrderScope) => runtime(query => readPixAttempt(query, scope))

async function readOrder(scope: PixOrderScope) {
  return (await database.query(`SELECT o.status,o.payment_confirmed_at,o.payment_intent_id,o.pos_pix_reserved,
    o.payment_confirmed_at=a.confirmed_at AS capture_matches
    FROM public.orders o LEFT JOIN public.pos_pix_attempts a ON a.order_id=o.id WHERE o.id=$1`, [scope.orderId])).rows[0]
}

function evidence(chargeId = `pxs_${randomUUID().replaceAll('-', '')}`) {
  return { kind: 'attach' as const, chargeId, payload: `XPROUT-PIX-TEST:${chargeId}`, expiresAt: new Date(Date.now() + 60000).toISOString() }
}

test('only a scoped awaiting BRL counter order can reserve its exact amount', async () => {
  const scope = await order('brl', '16.7')
  await assert.rejects(reserve(scope, true), { status: 409 })
  await assert.rejects(reserve({ ...scope, tenantId: randomUUID() }), { status: 404 })
  const actual = await Promise.all([reserve(scope), reserve(scope)])
  assert.deepEqual(actual[0], {
    orderId: scope.orderId, amountMinor: 1670, state: 'reserved', chargeId: null, payload: null, expiresAt: null, confirmedAt: null,
  })
  assert.deepEqual(actual[0], actual[1])
  assert.deepEqual(await reserve(scope, true), actual[0])
  assert.equal(await find({ ...scope, locationId: randomUUID() }), null)
  assert.deepEqual(await runtime(query => listPixAttempts(query, { ...scope, tenantId: randomUUID() }, scope.orderId)), [])
  assert.equal((await readOrder(scope)).status, 'awaiting_payment')

  for (const [currency, amount, status] of [['USD','16.70','awaiting_payment'], ['BRL','0','awaiting_payment'],
    ['BRL','16.701','awaiting_payment'], ['BRL','1000000','awaiting_payment'], ['BRL','16.70','pending']]) {
    await assert.rejects(reserve(await order(currency, amount, status)), { status: 409 })
  }
  const linked = await order()
  await runtime(query => query('UPDATE public.orders SET payment_intent_id=$2 WHERE id=$1', [linked.orderId, 'pi_online']))
  await assert.rejects(reserve(linked), { status: 409 })
})

test('actual loopback gateway recovers a lost response, captures once, and keeps expired orders out of the kitchen', async () => {
  const fixture = createPosPixFixture()
  fixture.server.listen(0, '127.0.0.1')
  await once(fixture.server, 'listening')
  try {
    const address = fixture.server.address()
    if (!address || typeof address === 'string') throw new Error('Missing Pix loopback fixture port')
    const gateway = createPixSandbox(address.port)
    const scope = await order()
    await reserve(scope)
    const store = { read: () => find(scope), transition: (step: PixAttemptStep) => transition(scope, step) }
    const act = (action: PixCheckoutCommand['action']) => advancePixCheckout({ orderId: scope.orderId, action }, store, gateway)

    fixture.dropNextCreateResponses(1)
    assert.deepEqual(await act('start'), { found: true, warning: 'provider_pending' })
    assert.equal((await find(scope))?.state, 'creating')
    assert.equal((await readOrder(scope)).status, 'awaiting_payment')
    assert.deepEqual(await act('start'), { found: true })
    const first = await find(scope)
    assert.equal(first?.state, 'pending')
    assert.ok(first.chargeId)
    assert.equal(first.payload, `XPROUT-PIX-TEST:${first.chargeId}`)
    assert.deepEqual(await act('start'), { found: true })
    assert.deepEqual(await find(scope), first)
    await assert.rejects(runtime(query => query("UPDATE public.orders SET status='preparing' WHERE id=$1", [scope.orderId])), { code: '23514' })

    const payment = fixture.simulate(scope.orderId, 'paid')
    await Promise.all([act('refresh'), act('refresh')])
    const paid = await find(scope)
    assert.equal(paid?.state, 'paid')
    assert.equal(paid?.confirmedAt, payment.paidAt)
    assert.equal(paid?.chargeId, first.chargeId)
    const captured = await readOrder(scope)
    assert.equal(captured.status, 'paid')
    assert.equal(captured.capture_matches, true)
    assert.equal(captured.payment_intent_id, null)
    await act('cancel')
    await act('refresh')
    assert.deepEqual(await readOrder(scope), captured)
    for (const status of ['preparing', 'ready', 'done']) {
      await runtime(query => query('UPDATE public.orders SET status=$2 WHERE id=$1', [scope.orderId, status]))
    }
    assert.equal((await readOrder(scope)).status, 'done')
    assert.deepEqual(await runtime(query => listPixAttempts(query, scope)), [])
    assert.deepEqual(await runtime(query => listPixAttempts(query, scope, scope.orderId)), [paid])

    const expiring = await order()
    await reserve(expiring)
    const expiringStore = { read: () => find(expiring), transition: (step: PixAttemptStep) => transition(expiring, step) }
    await advancePixCheckout({ orderId: expiring.orderId, action: 'start' }, expiringStore, gateway)
    fixture.simulate(expiring.orderId, 'expired')
    await advancePixCheckout({ orderId: expiring.orderId, action: 'refresh' }, expiringStore, gateway)
    assert.equal((await find(expiring))?.state, 'expired')
    assert.equal((await readOrder(expiring)).status, 'cancelled')
    assert.throws(() => fixture.simulate(expiring.orderId, 'paid'))
  } finally {
    const closed = once(fixture.server, 'close')
    fixture.server.close()
    fixture.server.closeAllConnections()
    await closed
  }
})

test('wrong or conflicting charge evidence cannot replace the reservation or advance the order', async () => {
  const scope = await order()
  await reserve(scope)
  await transition(scope, { kind: 'start' })
  const attach = evidence()
  await assert.rejects(transition(scope, { ...attach, payload: '000201' }), { status: 400 })
  const pending = await transition(scope, attach)
  assert.deepEqual(await transition(scope, attach), pending)
  await assert.rejects(transition(scope, evidence()), { status: 409 })
  await assert.rejects(transition(scope, { ...attach, expiresAt: new Date(Date.parse(attach.expiresAt) + 1000).toISOString() }), { status: 409 })
  await assert.rejects(transition(scope, { kind: 'paid', chargeId: evidence().chargeId, paidAt: new Date().toISOString() }), { status: 409 })
  await assert.rejects(transition(scope, { kind: 'paid', chargeId: attach.chargeId, paidAt: new Date(0).toISOString() }), { status: 400 })
  await assert.rejects(transition(scope, { kind: 'paid', chargeId: attach.chargeId, paidAt: new Date(Date.now() + 30000).toISOString() }), { status: 400 })
  const second = await order()
  await reserve(second)
  await transition(second, { kind: 'start' })
  await assert.rejects(transition(second, attach), { status: 409 })
  assert.equal((await find(second))?.state, 'creating')
  assert.equal((await readOrder(scope)).status, 'awaiting_payment')
})

test('expired and canceled sales stay closed, without releasing the kitchen or issuing another charge', async () => {
  for (const kind of ['expire', 'provider_cancel'] as const) {
    const scope = await order()
    await reserve(scope)
    const creating = await transition(scope, { kind: 'start' })
    assert.deepEqual(await transition(scope, { kind: 'cancel_reserved' }), creating)
    const attach = evidence()
    await transition(scope, attach)
    const closed = await transition(scope, { kind, chargeId: attach.chargeId })
    assert.equal(closed.state, kind === 'expire' ? 'expired' : 'canceled')
    assert.equal((await readOrder(scope)).status, 'cancelled')
    assert.deepEqual(await transition(scope, { kind: 'start' }), closed)
    assert.deepEqual(await transition(scope, { kind: 'paid', chargeId: attach.chargeId, paidAt: new Date().toISOString() }), closed)
    assert.equal((await readOrder(scope)).payment_confirmed_at, null)
  }
  const untouched = await order()
  await reserve(untouched)
  const closed = await transition(untouched, { kind: 'cancel_reserved' })
  assert.equal(closed.state, 'canceled')
  assert.equal(closed.chargeId, null)
  assert.equal((await readOrder(untouched)).status, 'cancelled')
})

test('a reservation blocks competing tenders, direct writes and unauthorized database roles', async () => {
  const scope = await order()
  await reserve(scope)
  for (const sql of [
    "UPDATE public.orders SET status='cancelled' WHERE id=$1",
    "UPDATE public.orders SET status='paid' WHERE id=$1",
    "UPDATE public.orders SET payment_intent_id='pi_guest' WHERE id=$1",
    'UPDATE public.orders SET total=9 WHERE id=$1',
    'UPDATE public.orders SET cash_collection_id=gen_random_uuid() WHERE id=$1',
    'UPDATE public.orders SET pos_table_check_id=gen_random_uuid() WHERE id=$1',
  ]) {
    await assert.rejects(runtime(query => query(sql, [scope.orderId])), { code: '23514' })
  }
  await assert.rejects(runtime(query => reserveTerminalAttempt(query, scope, { readerId: 'tmr_test', stripeLocationId: 'tml_test' }, false)), { status: 409 })
  await assert.rejects(runtime(query => query("UPDATE public.pos_pix_attempts SET state='creating' WHERE order_id=$1", [scope.orderId])), { code: '42501' })
  await assert.rejects(asRole('authenticated', query => readPixAttempt(query, scope)), { code: '42501' })
  await assert.rejects(asRole('authenticated', query => transitionPixAttempt(query, scope, { kind: 'start' })), { code: '42501' })
  await assert.rejects(database.query('UPDATE public.orders SET pos_pix_reserved=false WHERE id=$1', [scope.orderId]), { code: '23514' })
  await assert.rejects(database.query('DELETE FROM public.pos_pix_attempts WHERE order_id=$1', [scope.orderId]), { code: '23514' })

  const terminal = await order('USD')
  await runtime(query => reserveTerminalAttempt(query, terminal, { readerId: 'tmr_test', stripeLocationId: 'tml_test' }, false))
  await assert.rejects(reserve(terminal), { status: 409 })
  const online = await order()
  await runtime(query => query("UPDATE public.orders SET status='paid',payment_intent_id='pi_online' WHERE id=$1", [online.orderId]))
  assert.ok((await readOrder(online)).payment_confirmed_at)
})

test('an older online checkout snapshot cannot write through a committed Pix reservation', async () => {
  const scope = await order()
  const competitor = await database.connect()
  try {
    await competitor.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    await competitor.query('SET LOCAL ROLE xmartmenu_runtime')
    await competitor.query('SELECT id FROM public.orders WHERE id=$1', [scope.orderId])
    await reserve(scope)
    await assert.rejects(competitor.query("UPDATE public.orders SET payment_intent_id='pi_oldCheckout' WHERE id=$1", [scope.orderId]), { code: '40001' })
  } finally {
    await competitor.query('ROLLBACK')
    competitor.release()
  }
})
