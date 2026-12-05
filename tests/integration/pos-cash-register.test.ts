// Fresh disposable loopback PostgreSQL only. No credentials or app environment are loaded.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { mutateCashRegister, readCashRegister, type CashRegisterContext, type CashRegisterOperation } from '../../src/lib/data/pos-cash-register'
import { orderTransaction } from '../../src/lib/data/orders-runtime'
import { closeTableCheck, openTableCheck, readTableCheckBalance } from '../../src/lib/data/pos-table-checks'
import { CASH_MAX_MINOR } from '../../src/lib/orders/cash-money'

const value = process.env.POS_CASH_DISPOSABLE_DATABASE_URL
if (!value) throw Error('Explicit POS_CASH_DISPOSABLE_DATABASE_URL required')
const target = new URL(value)
if (target.protocol !== 'postgresql:' || !['127.0.0.1','localhost'].includes(target.hostname)
  || !target.port || target.port === '5432' || target.pathname !== '/xmartmenu'
  || target.username !== 'xmartmenu_owner' || target.search || target.hash) throw Error('Not a disposable POS database')
const database = new pg.Pool({ connectionString: value, max: 5, statement_timeout: 5000 })

before(async () => {
  const guard = await database.query(`SELECT to_regclass('public.orders') IS NULL AS empty,
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('xmartmenu_runtime','anon','authenticated')) AS existing_roles`)
  if (!guard.rows[0]?.empty || guard.rows[0].existing_roles) throw Error('POS fixture requires a fresh database')
  await database.query(`CREATE ROLE xmartmenu_runtime BYPASSRLS NOLOGIN;
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY,is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.locations(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),is_active boolean NOT NULL DEFAULT true,UNIQUE(id,tenant_id));
    CREATE TABLE public.tenant_settings(tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),currency text);
    CREATE TABLE public.restaurant_tables(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),
      location_id uuid NOT NULL REFERENCES public.locations(id),name text NOT NULL,is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.orders(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),
      location_id uuid REFERENCES public.locations(id),currency text,status text,total numeric(12,2),payment_intent_id text,payment_confirmed_at timestamptz,table_id uuid);
    GRANT SELECT ON public.tenants,public.locations,public.tenant_settings,public.restaurant_tables,public.orders TO xmartmenu_runtime;
    GRANT UPDATE (is_active) ON public.locations TO xmartmenu_runtime;
    GRANT UPDATE (is_active) ON public.restaurant_tables TO xmartmenu_runtime;
    GRANT UPDATE (payment_intent_id) ON public.orders TO xmartmenu_runtime`)
  const migration = await readFile(new URL('../../docs/owned-schema/20261204173000_pos_cash_register.sql', import.meta.url), 'utf8')
  await database.query(migration)
  await database.query(migration)
  const refunds = await readFile(new URL('../../docs/owned-schema/20261204173100_pos_cash_refunds.sql', import.meta.url), 'utf8')
  await database.query(refunds)
  await database.query(refunds)
  const checks = await readFile(new URL('../../docs/owned-schema/20261204175000_pos_table_checks.sql', import.meta.url), 'utf8')
  await database.query(checks)
  await database.query(checks)
  const checkRefunds = await readFile(new URL('../../docs/owned-schema/20261204175200_pos_table_check_cash_refunds.sql', import.meta.url), 'utf8')
  await database.query(checkRefunds)
  await database.query(checkRefunds)
})
after(() => database.end())

const register = (currency = 'USD') => {
  const tenantId = randomUUID(), locationId = randomUUID(), actorId = randomUUID()
  const context = { tenantId, actorId, locationId, role: 'store-admin' as const }
  return database.query('INSERT INTO public.tenants(id) VALUES($1)', [tenantId]).then(async () => {
    await database.query('INSERT INTO public.locations(id,tenant_id) VALUES($1,$2)', [locationId,tenantId])
    await database.query('INSERT INTO public.tenant_settings VALUES($1,$2)', [tenantId,currency])
    return context
  })
}

const order = async (scope: CashRegisterContext, {
  currency = 'USD' as string | null, status = 'pending', total = '12.35', intent = null as string | null, stamp = null as Date | null,
} = {}) => {
  const id = randomUUID()
  await database.query(`INSERT INTO public.orders (id,tenant_id,location_id,currency,status,total,payment_intent_id,payment_confirmed_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id,scope.tenantId,scope.locationId,currency,status,total,intent,stamp])
  return id
}

function apply(context: CashRegisterContext, operation: CashRegisterOperation) {
  return orderTransaction(database, true, async query => {
    await query('SET LOCAL ROLE xmartmenu_runtime')
    return mutateCashRegister(query, context, operation)
  })
}
function read(context: CashRegisterContext) {
  return orderTransaction(database, false, async query => {
    await query('SET LOCAL ROLE xmartmenu_runtime')
    return readCashRegister(query, context)
  })
}

test('a shift preserves opening, movement, order cash and closing evidence with exact response recovery', async () => {
  const manager = await register()
  const staff = { ...manager, role: 'store-staff' as const, actorId: randomUUID() }
  const opening = { type: 'open', key: 'open-drawer-001', openingMinor: 5000 } as const
  assert.equal(await read(manager), null)
  const first = await apply(staff, opening)
  const drawerId = first.drawer.id
  const cashIn = { type: 'cash_in', key: 'add-cash-001', drawerId, amountMinor: 250, reason: 'Small change' } as const
  const cashOut = { type: 'cash_out', key: 'take-cash-001', drawerId, amountMinor: 300, reason: 'Bank drop' } as const
  assert.equal((await apply(staff, cashIn)).drawer.expectedMinor, 5250)
  await assert.rejects(apply(staff, cashOut), { status: 403 })
  assert.equal((await apply(manager, cashOut)).drawer.expectedMinor, 4950)
  const orderId = await order(manager, { status: 'ready' })
  const sale = { type: 'collect', key: 'collect-cash-001', drawerId, orderId, receivedMinor: 2000 } as const
  const collected = await apply(staff, sale)
  assert.equal(collected.entry.amountMinor, 1235)
  assert.equal(collected.entry.receivedMinor, 2000)
  assert.equal(collected.entry.changeMinor, 765)
  assert.equal(collected.drawer.expectedMinor, 6185)
  assert.deepEqual((await database.query('SELECT status,payment_intent_id,payment_confirmed_at,cash_collection_id FROM public.orders WHERE id=$1', [orderId])).rows[0],
    { status: 'ready', payment_intent_id: null, payment_confirmed_at: null, cash_collection_id: collected.entry.id })
  await assert.rejects(apply(staff, { ...sale, key: 'second-cash-key' }), { status: 409 })
  await assert.rejects(apply(staff, { ...sale, receivedMinor: 3000 }), { status: 409 })
  await assert.rejects(apply(staff, { type: 'close', key: 'end-of-shift', drawerId, countedMinor: 6185 }), { status: 403 })
  await assert.rejects(apply(manager, { type: 'close', key: 'end-of-shift', drawerId, countedMinor: 6175 }), { status: 400 })
  const closing = { type: 'close', key: 'end-of-shift', drawerId, countedMinor: 6175, reason: 'One dime short' } as const
  const closed = await apply(manager, closing)
  assert.equal(closed.drawer.countedMinor, 6175)
  assert.equal(closed.drawer.differenceMinor, -10)
  assert.equal(closed.drawer.closedBy, manager.actorId)
  assert.deepEqual(await read(manager), closed.drawer)
  const reopened = await apply(manager, { ...opening, key: 'open-drawer-002' })
  await assert.rejects(apply(manager, { ...cashIn, key: 'cash-in-stale' }), { status: 409 })
  assert.deepEqual(await apply(staff, sale), collected)
  assert.deepEqual(await apply(staff, opening), first)
  assert.deepEqual(await apply(manager, closing), closed)
  assert.deepEqual(await read(manager), reopened.drawer)
  await assert.rejects(database.query('UPDATE public.pos_cash_entries SET reason=$2 WHERE id=$1', [collected.entry.id,'Changed']), /append-only/)
  await assert.rejects(database.query('UPDATE public.orders SET cash_collection_id=NULL WHERE id=$1', [orderId]), /append-only/)
  await assert.rejects(database.query('UPDATE public.orders SET payment_intent_id=$2 WHERE id=$1', [orderId,'pi_after_cash']), { code: '23514' })
})

test('rejects stale or ineligible orders and isolates the tenant, location, amount, and drawer balance', async () => {
  const a = await register(), b = await register()
  const local = await apply(a, { type: 'open', key: 'open-local', openingMinor: 500 })
  const foreign = await order(b)
  const collect = { type: 'collect', key: 'collect-attempt', drawerId: local.drawer.id, receivedMinor: 2000 } as const
  const otherLocation = randomUUID()
  await database.query('INSERT INTO public.locations(id,tenant_id) VALUES($1,$2)', [otherLocation,a.tenantId])
  const otherOrder = await order({ ...a, locationId: otherLocation })
  for (const orderId of [foreign, otherOrder]) await assert.rejects(apply(a, { ...collect, orderId }), { status: 404 })
  for (const fixture of [{ currency: 'BRL' }, { currency: null }, { intent: 'pi_online' }, { stamp: new Date() },
    { status: 'paid' }, { status: 'cancelled' }, { status: 'payment_failed' }, { status: 'awaiting_payment' }, { status: 'done' }]) {
    await assert.rejects(apply(a, { ...collect, orderId: await order(a, fixture) }), { status: 409 })
  }
  await assert.rejects(apply(a, { ...collect, orderId: await order(a), receivedMinor: 1234 }), { status: 409 })
  await assert.rejects(apply(a, { ...collect, orderId: await order(a), receivedMinor: CASH_MAX_MINOR + 1 }), { status: 400 })
  await assert.rejects(apply(a, { type: 'cash_in', key: 'deposit-002', drawerId: local.drawer.id, amountMinor: CASH_MAX_MINOR, reason: 'Float' }), { status: 409 })
  await assert.rejects(apply(a, { type: 'cash_out', key: 'withdraw-002', drawerId: local.drawer.id, amountMinor: 501, reason: 'Bank drop' }), { status: 409 })
  await assert.rejects(read({ ...a, locationId: b.locationId }), { status: 404 })
  await database.query('UPDATE public.locations SET is_active=false WHERE id=$1', [a.locationId])
  await assert.rejects(apply(a, { type: 'open', key: 'inactive-location', openingMinor: 0 }), { status: 404 })
})

test('concurrent operators open one drawer and collect the same cash order once', async () => {
  const context = await register('JPY')
  const opening = ['concurrent-open-01','concurrent-open-02'].map(key => apply(context, { type: 'open', key, openingMinor: 100 }))
  const results = await Promise.allSettled(opening)
  const winner = results.find(result => result.status === 'fulfilled')
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected')?.reason.status, 409)
  assert.ok(winner)
  const drawerId = winner.value.drawer.id
  const fractional = await order(context, { total: '1.23', currency: 'JPY' })
  await assert.rejects(apply(context, { type: 'collect', key: 'fractional-yen', drawerId, orderId: fractional, receivedMinor: 2 }), { status: 409 })
  const orderId = await order(context, { total: '250.00', currency: 'JPY' })
  const sales = await Promise.allSettled(['same-cash-sale-01','same-cash-sale-02'].map(key =>
    apply(context, { type: 'collect', drawerId, orderId, receivedMinor: 300, key })))
  assert.equal(sales.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(sales.find(result => result.status === 'rejected')?.reason.status, 409)
  assert.equal((await read(context))?.expectedMinor, 350)
})

test('cash and a concurrent Stripe linkage cannot both claim the same order row', async () => {
  const context = await register()
  const { drawer } = await apply(context, { type: 'open', key: 'payment-race-open', openingMinor: 0 })
  const orderId = await order(context)
  const stripe = await database.connect()
  try {
    await stripe.query('BEGIN')
    await stripe.query('UPDATE public.orders SET payment_intent_id=$2 WHERE id=$1', [orderId, 'pi_race_winner'])
    const sale = apply(context, { type: 'collect', key: 'payment-race-cash', drawerId: drawer.id, orderId, receivedMinor: 1235 })
    await stripe.query('COMMIT')
    await assert.rejects(sale, { status: 409 })
    assert.equal((await read(context))?.expectedMinor, 0)
    assert.equal((await database.query('SELECT cash_collection_id FROM public.orders WHERE id=$1', [orderId])).rows[0].cash_collection_id, null)
  } finally {
    await stripe.query('ROLLBACK')
    stripe.release()
  }
})

test('a BRL cash sale can be partially and then fully refunded in the current shift without reopening a completed order', async () => {
  const manager = await register('BRL')
  const staff = { ...manager, role: 'store-staff' as const, actorId: randomUUID() }
  const { drawer } = await apply(staff, { type: 'open', key: 'open-brl-drawer', openingMinor: 1000 })
  const orderId = await order(manager, { currency: 'BRL', status: 'ready', total: '12.35' })
  const sale = await apply(staff, { type: 'collect', key: 'collect-brl-sale', drawerId: drawer.id, orderId, receivedMinor: 2000 })
  assert.equal(sale.entry.changeMinor, 765)
  await database.query("UPDATE public.orders SET status='done' WHERE id=$1", [orderId])
  const partial = { type: 'refund', key: 'refund-brl-partial', drawerId: drawer.id, orderId, amountMinor: 500, reason: 'Item devolvido' } as const
  await assert.rejects(apply(staff, partial), { status: 403 })
  await assert.rejects(apply(manager, { ...partial, reason: ' ' }), { status: 400 })
  const refunded = await apply(manager, partial)
  assert.equal(refunded.drawer.expectedMinor, 1735)
  assert.equal(refunded.entry.reversesEntryId, sale.entry.id)
  assert.equal(refunded.entry.actorId, manager.actorId)
  assert.equal(refunded.entry.reason, partial.reason)
  await apply(manager, { type: 'close', key: 'close-brl-drawer', drawerId: drawer.id, countedMinor: 1735 })
  const next = (await apply(manager, { type: 'open', key: 'reopen-brl-drawer', openingMinor: 1000 })).drawer
  await assert.rejects(apply(manager, { ...partial, key: 'stale-refund-drawer' }), { status: 409 })
  assert.deepEqual(await apply(manager, partial), refunded)
  const full = { ...partial, key: 'refund-brl-rest', drawerId: next.id, amountMinor: 735 }
  await assert.rejects(apply(manager, { ...full, amountMinor: 736 }), { status: 409 })
  assert.equal((await apply(manager, full)).drawer.expectedMinor, 265)
  await assert.rejects(apply(manager, { ...full, key: 'brl-refund-extra', amountMinor: 1 }), { status: 409 })
  const evidence = await database.query('SELECT status,cash_collection_id,cash_refunded_minor FROM public.orders WHERE id=$1', [orderId])
  assert.deepEqual(evidence.rows[0], { status: 'done', cash_collection_id: sale.entry.id, cash_refunded_minor: 1235 })
  await assert.rejects(database.query(`INSERT INTO public.pos_cash_entries
    (id,drawer_id,tenant_id,location_id,kind,actor_id,reason,order_id,reverses_entry_id,amount_minor,idempotency_key,request_fingerprint,response)
    VALUES ($1,$2,$3,$4,'refund',$5,'Duplicate payout',$6,$7,1,'direct-extra-refund',repeat('a',64),'{}')`,
  [randomUUID(),next.id,manager.tenantId,manager.locationId,manager.actorId,orderId,sale.entry.id]), { code: '23514' })
})

test('refunds enforce the original collection, location, and currency and serialize payments against the same balance', async () => {
  const manager = await register()
  const saleDrawer = (await apply(manager, { type: 'open', key: 'open-refund-source', openingMinor: 0 })).drawer
  const unsold = await order(manager, { intent: 'pi_online' })
  const orderId = await order(manager)
  await apply(manager, { type: 'collect', key: 'refund-source-sale', drawerId: saleDrawer.id, orderId, receivedMinor: 1235 })
  const payment = { type: 'refund', key: 'refund-first-race', drawerId: saleDrawer.id, orderId, amountMinor: 800, reason: 'Guest refund' } as const
  await assert.rejects(apply(manager, { ...payment, orderId: unsold }), { status: 409 })
  const other = await register()
  const otherDrawer = (await apply(other, { type: 'open', key: 'refund-other-tenant', openingMinor: 1000 })).drawer
  await assert.rejects(apply(other, { ...payment, drawerId: otherDrawer.id }), { status: 404 })
  const races = await Promise.allSettled([apply(manager, payment), apply(manager, { ...payment, key: 'refund-second-race' })])
  assert.equal(races.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(races.find(row => row.status === 'rejected')?.reason.status, 409)
  assert.equal((await read(manager))?.expectedMinor, 435)
  await apply(manager, { type: 'close', key: 'close-refund-source', drawerId: saleDrawer.id, countedMinor: 435 })
  const noFloat = (await apply(manager, { type: 'open', key: 'refund-no-current-float', openingMinor: 0 })).drawer
  await assert.rejects(apply(manager, { ...payment, key: 'refund-empty-float', drawerId: noFloat.id, amountMinor: 435 }), { status: 409 })
  await apply(manager, { type: 'close', key: 'close-empty-drawer', drawerId: noFloat.id, countedMinor: 0 })
  await database.query("UPDATE public.tenant_settings SET currency='BRL' WHERE tenant_id=$1", [manager.tenantId])
  const wrongCurrency = (await apply(manager, { type: 'open', key: 'refund-other-currency', openingMinor: 1000 })).drawer
  await assert.rejects(apply(manager, { ...payment, key: 'refund-currency-conflict', drawerId: wrongCurrency.id, amountMinor: 435 }), { status: 409 })
  assert.equal((await database.query('SELECT cash_refunded_minor FROM public.orders WHERE id=$1', [orderId])).rows[0].cash_refunded_minor, 800)
})

test('table check cash collections leave rounds untouched and preserve partial balances and receipts across shifts', async () => {
  const manager = await register('BRL')
  const staff = { ...manager, role: 'store-staff' as const, actorId: randomUUID() }
  const { drawer } = await apply(manager, { type: 'open', key: 'table-shift-open', openingMinor: 100 })
  const tableId = randomUUID()
  await database.query('INSERT INTO public.restaurant_tables (id, tenant_id, location_id, name) VALUES ($1,$2,$3,$4)',
    [tableId, manager.tenantId, manager.locationId, 'Mesa 7'])
  const check = await openTableCheck(database.query.bind(database), manager, tableId, 'table-check-open')
  const checkScope = { ...manager, checkId: check.id }
  const rounds = [randomUUID(), randomUUID()]
  await database.query(`INSERT INTO public.orders (id,tenant_id,location_id,currency,status,total,table_id,pos_table_check_id)
    VALUES ($1,$3,$4,'BRL','ready',12.35,$5,$6), ($2,$3,$4,'BRL','done',4,$5,$6)`,
  [...rounds, manager.tenantId, manager.locationId, tableId, check.id])
  const payment = { type: 'check_collect', key: 'table-cash-first', drawerId: drawer.id, checkId: check.id, amountMinor: 500, receivedMinor: 700 } as const
  const readCheck = () => readTableCheckBalance(database.query.bind(database), checkScope)

  await assert.rejects(apply(staff, { type: 'collect', key: 'round-cash-first', drawerId: drawer.id, orderId: rounds[0], receivedMinor: 1500 }), { status: 409 })
  await assert.rejects(apply(staff, { ...payment, receivedMinor: 450 }), { status: 409 })
  await assert.rejects(apply(staff, { ...payment, amountMinor: 2000, receivedMinor: 2000 }), { status: 409 })
  await assert.rejects(apply(staff, { ...payment, checkId: randomUUID() }), { status: 404 })
  await assert.rejects(apply(staff, { ...payment, itemUnits: [{ itemId: randomUUID(), unit: 1 }] }), { status: 503 })
  assert.equal((await read(manager))?.expectedMinor, 100)
  assert.equal((await readCheck())?.dueMinor, 1635)

  const first = await apply(staff, payment)
  assert.equal(first.drawer.expectedMinor, 600)
  assert.equal(first.entry.tableCheckId, check.id)
  assert.equal(first.entry.orderId, null)
  assert.equal(first.entry.amountMinor, 500)
  assert.equal(first.entry.changeMinor, 200)
  assert.equal(first.entry.remainingMinor, 1135)
  assert.equal(Object.hasOwn(first.entry, 'itemUnits'), false)
  const legacyFingerprint = createHash('sha256').update(JSON.stringify([staff.actorId, 'check_collect', drawer.id, check.id, 500, 700])).digest('hex')
  const storedFingerprint = (await database.query('SELECT request_fingerprint FROM public.pos_cash_entries WHERE id=$1', [first.entry.id])).rows[0].request_fingerprint
  assert.equal(storedFingerprint, legacyFingerprint)
  assert.equal((await readCheck())?.dueMinor, 1135)
  await assert.rejects(apply(staff, { ...payment, amountMinor: 501 }), { status: 409 })

  await apply(manager, { type: 'close', key: 'table-shift-close', drawerId: drawer.id, countedMinor: 600 })
  await database.query("UPDATE public.tenant_settings SET currency='USD' WHERE tenant_id=$1", [manager.tenantId])
  const usd = (await apply(manager, { type: 'open', key: 'table-shift-usd-open', openingMinor: 0 })).drawer
  await assert.rejects(apply(staff, { ...payment, key: 'table-mismatched-currency', drawerId: usd.id }), { status: 409 })
  await apply(manager, { type: 'close', key: 'table-shift-usd-close', drawerId: usd.id, countedMinor: 0 })
  await database.query("UPDATE public.tenant_settings SET currency='BRL' WHERE tenant_id=$1", [manager.tenantId])
  const next = (await apply(manager, { type: 'open', key: 'table-next-shift-open', openingMinor: 0 })).drawer
  await assert.rejects(apply(staff, { ...payment, key: 'table-stale-shift' }), { status: 409 })
  await assert.rejects(apply(staff, { ...payment, drawerId: next.id }), { status: 409 })
  const last = { ...payment, drawerId: next.id, amountMinor: 1135, receivedMinor: 1500 }
  const attempts = await Promise.allSettled(['table-final-attempt-a', 'table-final-attempt-b'].map(key => apply(staff, { ...last, key })))
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(attempts.find(result => result.status === 'rejected')?.reason.status, 409)
  assert.equal((await read(manager))?.expectedMinor, 1135)
  assert.equal((await readCheck())?.dueMinor, 0)
  assert.equal((await readCheck())?.closedAt, null)
  assert.deepEqual((await database.query(`SELECT status,cash_collection_id,payment_intent_id FROM public.orders
    WHERE pos_table_check_id=$1 ORDER BY status`, [check.id])).rows,
  [{ status: 'done', cash_collection_id: null, payment_intent_id: null }, { status: 'ready', cash_collection_id: null, payment_intent_id: null }])

  await orderTransaction(database, true, query => closeTableCheck(query, manager, check.id))
  await assert.rejects(apply(staff, { ...last, key: 'table-closed-attempt' }), { status: 409 })
  assert.deepEqual(await apply(staff, payment), first)
})

test('table cash refunds reopen the amount due on the same open check and retain the original receipt and drawer', async () => {
  const manager = await register('BRL')
  const staff = { ...manager, role: 'store-staff' as const, actorId: randomUUID() }
  const drawer = (await apply(manager, { type: 'open', key: 'table-refund-open-drawer', openingMinor: 0 })).drawer
  const open = async (name: string, key: string) => {
    const tableId = randomUUID()
    await database.query('INSERT INTO public.restaurant_tables (id,tenant_id,location_id,name) VALUES ($1,$2,$3,$4)',
      [tableId, manager.tenantId, manager.locationId, name])
    return openTableCheck(database.query.bind(database), manager, tableId, key)
  }
  const check = await open('Mesa 17', 'table-refund-open-check')
  const another = await open('Mesa 18', 'table-refund-other-check')
  await database.query(`INSERT INTO public.orders (id,tenant_id,location_id,currency,status,total,table_id,pos_table_check_id)
    VALUES ($1,$2,$3,'BRL','ready',12,$4,$5)`, [randomUUID(), manager.tenantId, manager.locationId, check.tableId, check.id])
  const scope = { ...manager, checkId: check.id }
  const readCheck = () => readTableCheckBalance(database.query.bind(database), scope)
  const collect = { type: 'check_collect', drawerId: drawer.id, checkId: check.id, amountMinor: 500, receivedMinor: 600, key: 'table-refund-collection' } as const
  const original = await apply(staff, collect)
  const refund = { type: 'check_refund', drawerId: drawer.id, checkId: check.id, receiptId: original.entry.id,
    amountMinor: 200, reason: 'Incorrect tender', key: 'table-partial-refund' } as const
  await assert.rejects(apply(staff, refund), { status: 403 })
  await assert.rejects(apply(manager, { ...refund, checkId: another.id }), { status: 404 })
  await assert.rejects(apply(manager, { ...refund, amountMinor: 501 }), { status: 409 })

  const partial = await apply(manager, refund)
  assert.equal(partial.entry.reversesEntryId, original.entry.id)
  assert.equal(partial.entry.tableCheckId, check.id)
  assert.equal(partial.entry.orderId, null)
  assert.equal(partial.entry.receivedMinor, null)
  assert.equal(partial.entry.changeMinor, null)
  assert.equal(partial.entry.amountMinor, 200)
  assert.equal(partial.entry.remainingMinor, 900)
  assert.equal(partial.drawer.expectedMinor, 300)
  assert.equal((await readCheck())?.paidMinor, 300)
  assert.equal((await readCheck())?.dueMinor, 900)
  assert.deepEqual(await apply(manager, refund), partial)
  await assert.rejects(apply(manager, { ...refund, reason: 'Different tender' }), { status: 409 })
  await assert.rejects(apply(manager, { ...refund, receiptId: partial.entry.id, key: 'refund-of-table-refund' }), { status: 404 })

  await apply(manager, { type: 'close', drawerId: drawer.id, countedMinor: 300, key: 'table-refund-close-drawer' })
  const next = (await apply(manager, { type: 'open', key: 'table-refund-next-drawer', openingMinor: 0 })).drawer
  const rest = { ...refund, drawerId: next.id, amountMinor: 300, key: 'table-refund-remaining' }
  await assert.rejects(apply(manager, { ...refund, drawerId: next.id }), { status: 409 })
  await assert.rejects(apply(manager, rest), { status: 409 })
  await apply(manager, { type: 'cash_in', drawerId: next.id, amountMinor: 500, reason: 'Change', key: 'table-refund-add-float' })
  const attempts = await Promise.allSettled([apply(manager, rest), apply(manager, { ...rest, key: 'table-refund-concurrent' })])
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(attempts.find(result => result.status === 'rejected')?.reason.status, 409)
  assert.equal((await readCheck())?.paidMinor, 0)
  assert.equal((await readCheck())?.dueMinor, 1200)
  assert.equal((await read(manager))?.expectedMinor, 200)

  const final = await apply(staff, { ...collect, drawerId: next.id, amountMinor: 1200, receivedMinor: 1250, key: 'table-refund-recollect' })
  await orderTransaction(database, true, query => closeTableCheck(query, manager, check.id))
  await assert.rejects(apply(manager, { ...rest, key: 'table-refund-closed-check', receiptId: final.entry.id }), { status: 409 })
  assert.deepEqual(await apply(manager, refund), partial)
})

test('cash collection rejects both counter reservations even if the order has a collectible kitchen status', async () => {
  // Isolate the register guard from the owned tender migrations' order-state triggers.
  await database.query(`ALTER TABLE public.orders
    ADD COLUMN pos_terminal_reserved boolean NOT NULL DEFAULT false,
    ADD COLUMN pos_pix_reserved boolean NOT NULL DEFAULT false`)
  const manager = await register()
  const drawer = (await apply(manager, { type: 'open', key: 'open-terminal-guard', openingMinor: 250 })).drawer
  const reserved = await order(manager, { status: 'ready' })
  const pix = await order(manager, { status: 'ready' })
  const cash = await order(manager, { status: 'ready' })
  await database.query('UPDATE public.orders SET pos_terminal_reserved=true WHERE id=$1', [reserved])
  await database.query('UPDATE public.orders SET pos_pix_reserved=true WHERE id=$1', [pix])
  const collection = { type: 'collect', key: 'guard-terminal-cash', drawerId: drawer.id, receivedMinor: 1500 } as const

  await assert.rejects(apply(manager, { ...collection, orderId: reserved }), { status: 409 })
  await assert.rejects(apply(manager, { ...collection, orderId: pix }), { status: 409 })
  assert.equal((await read(manager))?.expectedMinor, 250)
  assert.equal((await apply(manager, { ...collection, orderId: cash })).entry.amountMinor, 1235)
})
