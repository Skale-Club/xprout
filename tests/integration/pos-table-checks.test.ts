// Fresh disposable loopback PostgreSQL only. No credentials or app environment are loaded.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { orderTransaction } from '../../src/lib/data/orders-runtime'
import { readWaiterTableOrders } from '../../src/lib/data/owned-waiter'
import { OwnedOrderRepository, type OrderQuery } from '../../src/lib/data/orders'
import { checkItemSplitReady, quoteCheckItemSplit, readCheckItemReceipt, readCheckItemSplit, recordCheckItemSplit } from '../../src/lib/data/pos-check-item-split'
import type { CheckItemUnit } from '../../src/lib/orders/check-item-split'
import {
  closeTableCheck, listOpenTableChecks, lockTableCheckForOrder, openTableCheck, readTableCheck, readTableCheckBalance,
  readTableCheckForTable, tableCheckRefundSchemaReady, tableCheckSchemaReady, transferTableCheck, type TableCheckContext,
} from '../../src/lib/data/pos-table-checks'

const value = process.env.POS_CHECK_DISPOSABLE_DATABASE_URL
if (!value) throw Error('Explicit POS_CHECK_DISPOSABLE_DATABASE_URL required')
const target = new URL(value)
if (target.protocol !== 'postgresql:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
  || !target.port || target.port === '5432' || target.pathname !== '/xmartmenu'
  || target.username !== 'xmartmenu_owner' || target.search || target.hash) throw Error('Not a disposable POS database')
const database = new pg.Pool({ connectionString: value, max: 5, statement_timeout: 5000 })
const query: OrderQuery = (statement, parameters) => database.query(statement, parameters)
const transaction = <T>(work: (query: OrderQuery) => Promise<T>, write = true) => orderTransaction(database, write, async sql => {
  await sql('SET LOCAL ROLE xmartmenu_runtime')
  return work(sql)
})

async function rawWrite<T>(work: (query: OrderQuery) => Promise<T>) {
  const client = await database.connect()
  const sql: OrderQuery = (statement, parameters) => client.query(statement, parameters)
  try {
    await sql('BEGIN')
    await sql('SET LOCAL ROLE xmartmenu_runtime')
    const result = await work(sql)
    await sql('COMMIT')
    return result
  } catch (error) {
    await sql('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

let legacyOrder: string
before(async () => {
  const guard = (await query(`SELECT to_regclass('public.orders') IS NULL AS empty,
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('xmartmenu_runtime','anon','authenticated')) AS existing_roles`)).rows[0]
  if (!guard?.empty || guard.existing_roles) throw Error('POS fixture requires a fresh database')
  await query(`CREATE ROLE xmartmenu_runtime BYPASSRLS NOLOGIN;
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY,is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.locations(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.tenant_settings(tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),currency text);
    CREATE TABLE public.restaurant_tables(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),
      is_active boolean NOT NULL DEFAULT true,name text NOT NULL);
    CREATE TABLE public.orders(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),
      location_id uuid REFERENCES public.locations(id),table_id uuid REFERENCES public.restaurant_tables(id) ON DELETE SET NULL,
      currency text,status text,total numeric(12,2),payment_intent_id text,payment_confirmed_at timestamptz,idempotency_key text,table_name text);
    CREATE TABLE public.order_items(id uuid PRIMARY KEY,order_id uuid NOT NULL REFERENCES public.orders(id),
      product_name text NOT NULL,quantity integer NOT NULL,unit_price numeric(10,2) NOT NULL);
    GRANT SELECT ON public.tenants,public.locations,public.tenant_settings,public.restaurant_tables,public.orders TO xmartmenu_runtime;
    GRANT SELECT ON public.order_items TO xmartmenu_runtime;
    GRANT UPDATE (is_active) ON public.locations,public.restaurant_tables TO xmartmenu_runtime;
    GRANT UPDATE (status) ON public.orders TO xmartmenu_runtime;`)
  for (const file of ['20261204172100_table_locations.sql', '20261204173000_pos_cash_register.sql', '20261204173100_pos_cash_refunds.sql']) {
    await database.query(await readFile(new URL(`../../docs/owned-schema/${file}`, import.meta.url), 'utf8'))
  }
  const legacy = await restaurant()
  legacyOrder = randomUUID()
  await query("INSERT INTO public.orders (id,tenant_id,location_id,status,total,payment_intent_id) VALUES($1,$2,$3,'paid',20,'pi_fixture')",
    [legacyOrder, legacy.tenantId, legacy.locationId])
  const legacyDrawer = await drawer(legacy)
  await query(`INSERT INTO public.pos_cash_entries (id,drawer_id,tenant_id,location_id,kind,actor_id,amount_minor,idempotency_key,request_fingerprint,response)
    VALUES($1,$2,$3,$4,'open',$5,0,'fixture-open',repeat('a',64),'{}')`, [randomUUID(), legacyDrawer, legacy.tenantId, legacy.locationId, legacy.actorId])
  assert.equal(await transaction(tableCheckSchemaReady, false), false)
  const checks = await readFile(new URL('../../docs/owned-schema/20261204175000_pos_table_checks.sql', import.meta.url), 'utf8')
  await database.query(checks)
  await database.query(checks)
  const recovery = await readFile(new URL('../../docs/owned-schema/20261204175100_pos_table_check_invite_replay.sql', import.meta.url), 'utf8')
  await database.query(recovery)
  await database.query(recovery)
  assert.equal(await transaction(tableCheckSchemaReady, false), true)
  assert.equal(await transaction(tableCheckRefundSchemaReady, false), false)
  const partiallyPaid = await restaurant()
  const existingTable = await table(partiallyPaid)
  const existingCheck = await transaction(sql => openTableCheck(sql, partiallyPaid, existingTable, 'check-before-refund-migration'))
  await round(query, partiallyPaid, existingCheck.id, existingTable)
  await receipt(query, partiallyPaid, existingCheck.id, await drawer(partiallyPaid), 500)
  const refunds = await readFile(new URL('../../docs/owned-schema/20261204175200_pos_table_check_cash_refunds.sql', import.meta.url), 'utf8')
  await database.query(refunds)
  await database.query(refunds)
  assert.equal(await transaction(tableCheckRefundSchemaReady, false), true)
  const surviving = await transaction(sql => readTableCheckBalance(sql, { ...partiallyPaid, checkId: existingCheck.id }), false)
  assert.deepEqual([surviving?.paidMinor, surviving?.dueMinor], [500, 735])
  assert.equal(await transaction(checkItemSplitReady, false), false)
  const itemSplit = await readFile(new URL('../../docs/owned-schema/20261204180000_pos_check_item_split.sql', import.meta.url), 'utf8')
  await database.query(itemSplit)
  await database.query(itemSplit)
  assert.equal(await transaction(checkItemSplitReady, false), true)
  const existingSplit = await transaction(sql => readCheckItemSplit(sql, { ...partiallyPaid, checkId: existingCheck.id }), false)
  assert.deepEqual(existingSplit, { enabled: false, reason: 'unallocated', lines: [] })
})
after(() => database.end())

async function restaurant(currency = 'usd'): Promise<TableCheckContext> {
  const tenantId = randomUUID(), locationId = randomUUID(), actorId = randomUUID()
  await query('INSERT INTO public.tenants(id) VALUES($1)', [tenantId])
  await query('INSERT INTO public.locations(id,tenant_id) VALUES($1,$2)', [locationId, tenantId])
  await query('INSERT INTO public.tenant_settings VALUES($1,$2)', [tenantId, currency])
  return { tenantId, locationId, actorId, role: 'store-staff' }
}

async function table(context: TableCheckContext, name = 'Patio 4') {
  const id = randomUUID()
  await query('INSERT INTO public.restaurant_tables (id,tenant_id,location_id,name) VALUES($1,$2,$3,$4)', [id, context.tenantId, context.locationId, name])
  return id
}

async function drawer(context: TableCheckContext, currency = 'USD') {
  const id = randomUUID()
  await query(`INSERT INTO public.pos_cash_drawers (id,tenant_id,location_id,currency,opened_by,opening_minor,expected_minor)
    VALUES($1,$2,$3,$4,$5,0,0)`, [id, context.tenantId, context.locationId, currency, context.actorId])
  return id
}

async function round(sql: OrderQuery, context: TableCheckContext, checkId: string, tableId: string, total = '12.35', currency = 'USD', status = 'pending') {
  const id = randomUUID()
  await sql(`INSERT INTO public.orders (id,tenant_id,location_id,table_id,currency,status,total,idempotency_key,pos_table_check_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, context.tenantId, context.locationId, tableId, currency, status, total, id, checkId])
  return id
}

async function receipt(sql: OrderQuery, context: TableCheckContext, checkId: string, drawerId: string, amount: number, itemUnits?: CheckItemUnit[]) {
  const id = randomUUID()
  await sql(`INSERT INTO public.pos_cash_entries (id,drawer_id,tenant_id,location_id,kind,actor_id,table_check_id,amount_minor,
      received_minor,change_minor,idempotency_key,request_fingerprint,response)
    VALUES($1,$2,$3,$4,'check_collect',$5,$6,$7,$7,0,$8,repeat('a',64),$9::jsonb)`,
  [id, drawerId, context.tenantId, context.locationId, context.actorId, checkId, amount, id,
    JSON.stringify(itemUnits ? { entry: { itemUnits } } : {})])
  return id
}

async function orderItem(orderId: string, name: string, quantity: number, price: string) {
  const itemId = randomUUID()
  await query('INSERT INTO public.order_items VALUES($1,$2,$3,$4,$5)', [itemId, orderId, name, quantity, price])
  return itemId
}

test('item quotes apportion each order total exactly, including weighted rounding and zero-price units', async () => {
  const context = await restaurant()
  const tableId = await table(context)
  const { id: checkId } = await transaction(sql => openTableCheck(sql, context, tableId, 'split-unit-math'))
  const scope = { ...context, checkId }
  const orderId = await round(query, context, checkId, tableId, '12.34')
  const main = await orderItem(orderId, 'Rice and beans', 2, '4.00')
  const side = await orderItem(orderId, 'Fries', 1, '2.00')
  const complimentary = await round(query, context, checkId, tableId, '0.05')
  const zero = await orderItem(complimentary, 'Water', 2, '0.00')
  const coffee = await round(query, context, checkId, tableId, '0.01')
  const discounted = await orderItem(coffee, 'Coffee', 2, '1.00')
  const cancelled = await round(query, context, checkId, tableId, '100.00', 'USD', 'cancelled')
  await orderItem(cancelled, 'Cancelled', 1, '100.00')

  const split = await transaction(sql => readCheckItemSplit(sql, scope), false)
  assert.equal(split.enabled, true)
  assert.deepEqual(Object.fromEntries(split.lines.map(line => [line.itemId, line.units.map(unit => unit.amountMinor)])), {
    [main]: [494, 493], [side]: [247], [zero]: [3, 2], [discounted]: [1, 0],
  })
  assert.equal(split.lines.flatMap(line => line.units).reduce((sum, unit) => sum + unit.amountMinor, 0), 1240)
  const quote = await transaction(sql => quoteCheckItemSplit(sql, scope, [{ itemId: main.toUpperCase(), unit: 1 }, { itemId: zero, unit: 2 }]))
  assert.equal(quote.totalMinor, 496)
  await assert.rejects(transaction(sql => quoteCheckItemSplit(sql, scope, [{ itemId: main, unit: 3 }])), /unit is unavailable/)
  await assert.rejects(transaction(sql => quoteCheckItemSplit(sql, scope, [{ itemId: discounted, unit: 2 }])), /have no amount due/)
  assert.deepEqual(await transaction(sql => readCheckItemSplit(sql, { ...scope, tenantId: randomUUID() }), false),
    { enabled: false, reason: 'capacity', lines: [] })
})

test('item allocations reconcile at commit and refunds release the matching cash and units', async () => {
  const context = await restaurant()
  const tableId = await table(context)
  const { id: checkId } = await transaction(sql => openTableCheck(sql, context, tableId, 'split-unit-refund'))
  const scope = { ...context, checkId }
  const drawerId = await drawer(context)
  const orderId = await round(query, context, checkId, tableId, '3.00')
  const itemId = await orderItem(orderId, 'Tacos', 3, '1.00')
  const first = [{ itemId, unit: 1, amountMinor: 100 }]
  await assert.rejects(rawWrite(sql => receipt(sql, context, checkId, drawerId, 100, first)),
    /allocations must match the cash receipt/)
  const forged = [{ ...first[0], amountMinor: 90 }]
  await assert.rejects(rawWrite(async sql => {
    const entry = await receipt(sql, context, checkId, drawerId, 90, forged)
    return recordCheckItemSplit(sql, scope, entry, forged)
  }), /unavailable or incorrectly priced unit/)

  const itemReceipt = await transaction(async sql => {
    const entry = await receipt(sql, context, checkId, drawerId, 100, first)
    await recordCheckItemSplit(sql, scope, entry, first)
    return entry
  })
  await assert.rejects(transaction(sql => quoteCheckItemSplit(sql, scope, first)), /unit is already paid/)
  await assert.rejects(refundReceipt(query, context, checkId, drawerId, itemReceipt, 99), /full receipt amount/)
  const ordinary = await receipt(query, context, checkId, drawerId, 50)
  await assert.rejects(transaction(sql => quoteCheckItemSplit(sql, scope, [{ itemId, unit: 2 }])), /unallocated cash payments/)
  await refundReceipt(query, context, checkId, drawerId, ordinary, 20)
  assert.equal((await transaction(sql => readCheckItemSplit(sql, scope), false)).reason, 'unallocated')
  await refundReceipt(query, context, checkId, drawerId, ordinary, 30)
  assert.deepEqual((await transaction(sql => readCheckItemSplit(sql, scope), false)).lines[0]?.units.map(unit => unit.paid), [true, false, false])
  await refundReceipt(query, context, checkId, drawerId, itemReceipt, 100)
  assert.deepEqual((await transaction(sql => readCheckItemSplit(sql, scope), false)).lines[0]?.units.map(unit => unit.paid), [false, false, false])
  assert.deepEqual(await transaction(sql => readCheckItemReceipt(sql, scope, itemReceipt), false),
    [{ itemId, name: 'Tacos', quantity: 1, amountMinor: 100 }])
  assert.deepEqual(await transaction(sql => readCheckItemReceipt(sql, { ...scope, locationId: randomUUID() }, itemReceipt), false), [])
  assert.equal(await transaction(async sql => {
    const entry = await receipt(sql, context, checkId, drawerId, 100, first)
    await recordCheckItemSplit(sql, scope, entry, first)
    return (await readTableCheckBalance(sql, scope))?.dueMinor
  }), 200)
  const historical = await query('SELECT count(*)::integer AS entries FROM public.pos_cash_check_item_allocations WHERE order_item_id=$1', [itemId])
  assert.equal(historical.rows[0]?.entries, 2)
  await assert.rejects(query('DELETE FROM public.pos_cash_check_item_allocations WHERE order_item_id=$1', [itemId]), /append-only/)
})

test('SQL permits only one concurrent collection of a unit and leaves the other unit available', async () => {
  const context = await restaurant()
  const tableId = await table(context)
  const { id: checkId } = await transaction(sql => openTableCheck(sql, context, tableId, 'split-unit-concurrent'))
  const scope = { ...context, checkId }
  const drawerId = await drawer(context)
  const orderId = await round(query, context, checkId, tableId, '2.00')
  const itemId = await orderItem(orderId, 'Coffee', 2, '1.00')
  const units = [{ itemId, unit: 1, amountMinor: 100 }]
  const collect = () => rawWrite(async sql => {
    const entry = await receipt(sql, context, checkId, drawerId, 100, units)
    await recordCheckItemSplit(sql, scope, entry, units)
    return entry
  })
  const results = await Promise.allSettled([collect(), collect()])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const failure = results.find(result => result.status === 'rejected')
  assert.match(String(failure?.reason), /unavailable or incorrectly priced unit/)
  assert.deepEqual((await transaction(sql => readCheckItemSplit(sql, scope), false)).lines[0]?.units.map(unit => unit.paid), [true, false])
  assert.equal((await transaction(sql => readTableCheckBalance(sql, scope), false))?.dueMinor, 100)
})

test('item splitting capacity leaves the check balance available', async () => {
  const context = await restaurant()
  const tableId = await table(context)
  const { id: checkId } = await transaction(sql => openTableCheck(sql, context, tableId, 'split-unit-capacity'))
  const scope = { ...context, checkId }
  const orderId = await round(query, context, checkId, tableId, '5.00')
  await orderItem(orderId, 'Unlimited refills', 501, '1.00')
  assert.deepEqual(await transaction(sql => readCheckItemSplit(sql, scope), false), { enabled: false, reason: 'capacity', lines: [] })
  assert.equal((await transaction(sql => readTableCheckBalance(sql, scope), false))?.dueMinor, 500)
})

async function refundReceipt(sql: OrderQuery, context: TableCheckContext, checkId: string, drawerId: string, receiptId: string,
  amount: number, reason = 'Corrected payment') {
  const id = randomUUID()
  await sql(`INSERT INTO public.pos_cash_entries (id,drawer_id,tenant_id,location_id,kind,actor_id,table_check_id,amount_minor,
      reverses_entry_id,reason,idempotency_key,request_fingerprint,response)
    VALUES($1,$2,$3,$4,'check_refund',$5,$6,$7,$8,$9,$10,repeat('a',64),'{}')`,
  [id, drawerId, context.tenantId, context.locationId, context.actorId, checkId, amount, receiptId, reason, id])
  return id
}

test('legacy orders and cash entries remain valid with empty links', async () => {
  const order = (await query('SELECT pos_table_check_id,payment_intent_id FROM public.orders WHERE id=$1', [legacyOrder])).rows[0]
  assert.deepEqual(order, { pos_table_check_id: null, payment_intent_id: 'pi_fixture' })
  assert.equal((await query("SELECT table_check_id FROM public.pos_cash_entries WHERE idempotency_key='fixture-open'")).rows[0]?.table_check_id, null)
  assert.deepEqual((await query(`SELECT has_column_privilege('anon','public.pos_table_checks','token','SELECT') AS anon,
    has_column_privilege('authenticated','public.pos_table_checks','token','SELECT') AS authenticated,
    has_column_privilege('xmartmenu_runtime','public.pos_table_checks','token','UPDATE') AS runtime_mutation`)).rows[0],
  { anon: false, authenticated: false, runtime_mutation: false })
})

test('opening is scoped, concurrent, and idempotent across closure and reopening', async () => {
  const context = await restaurant()
  const foreign = await restaurant()
  const tableId = await table(context)
  const otherTable = await table(context)
  await assert.rejects(transaction(sql => openTableCheck(sql, foreign, tableId, 'wrong-tenant')), { status: 404 })
  await query('UPDATE public.restaurant_tables SET is_active=false WHERE id=$1', [otherTable])
  await assert.rejects(transaction(sql => openTableCheck(sql, context, otherTable, 'inactive-table')), { status: 404 })
  const results = await Promise.allSettled(['concurrent-open-1', 'concurrent-open-2'].map(key =>
    transaction(sql => openTableCheck(sql, context, tableId, key)).then(check => ({ check, key }))))
  const winner = results.find(result => result.status === 'fulfilled')
  assert.ok(winner)
  assert.equal(results.find(result => result.status === 'rejected')?.reason.status, 409)
  const { check, key } = winner.value
  assert.equal(check.currency, 'USD')
  assert.equal(check.dueMinor, 0)
  assert.equal('token' in check, false)
  assert.deepEqual(await transaction(sql => listOpenTableChecks(sql, context), false), [check])
  assert.deepEqual(await transaction(sql => listOpenTableChecks(sql, foreign), false), [])
  assert.equal(await transaction(sql => readTableCheck(sql, foreign, check.id), false), null)
  const info = await transaction(sql => readTableCheckForTable(sql, context, tableId), false)
  assert.match(info?.token ?? '', /^[A-Za-z0-9_-]{32}$/)
  assert.equal(info?.id, check.id)
  await assert.rejects(transaction(sql => openTableCheck(sql, { ...context, actorId: randomUUID() }, tableId, key)), { status: 409 })
  const closed = await transaction(sql => closeTableCheck(sql, context, check.id))
  assert.ok(closed.closedAt)
  assert.deepEqual(await transaction(sql => closeTableCheck(sql, context, check.id)), closed)
  const next = await transaction(sql => openTableCheck(sql, context, tableId, 'next-check'))
  assert.notEqual(next.id, check.id)
  assert.deepEqual(await transaction(sql => openTableCheck(sql, context, tableId, key)), closed)
  assert.equal((await transaction(sql => readTableCheckForTable(sql, context, tableId), false))?.id, next.id)
})

test('multiple rounds and immutable cash tenders preserve balance and scoped guest replays', async () => {
  const context = await restaurant()
  const foreign = await restaurant()
  const tableId = await table(context)
  const wrongTable = await table(context)
  const check = await transaction(sql => openTableCheck(sql, context, tableId, 'open-with-rounds'))
  const scope = { tenantId: context.tenantId, locationId: context.locationId, checkId: check.id }
  const invite = await transaction(sql => readTableCheck(sql, context, check.id), false)
  assert.ok(invite)
  const guest = { tenantId: context.tenantId, locationId: null, tableId, token: invite.token }
  await assert.rejects(transaction(sql => lockTableCheckForOrder(sql, { ...guest, tableId: wrongTable })), { status: 404 })
  await assert.rejects(transaction(sql => lockTableCheckForOrder(sql, { ...guest, tenantId: foreign.tenantId })), { status: 404 })
  assert.equal((await transaction(sql => lockTableCheckForOrder(sql, guest))).id, check.id)
  const first = await round(query, context, check.id, tableId)
  const cancelled = await round(query, context, check.id, tableId, '3.70')
  await query("UPDATE public.orders SET status='cancelled' WHERE id=$1", [cancelled])
  const forAnotherTable = round(query, context, check.id, wrongTable)
  await assert.rejects(forAnotherTable, { code: '23514' })
  await assert.rejects(round(query, context, check.id, tableId, '8.15', 'EUR'), { code: '23514' })
  assert.equal((await transaction(sql => readTableCheckBalance(sql, scope)))?.dueMinor, 1235)
  await assert.rejects(transaction(sql => closeTableCheck(sql, context, check.id)), { status: 409 })
  const drawerId = await drawer(context)
  const payment = await receipt(query, context, check.id, drawerId, 500)
  await assert.rejects(query('UPDATE public.pos_cash_entries SET amount_minor=400 WHERE id=$1', [payment]), /append-only/)
  await assert.rejects(query("UPDATE public.orders SET status='cancelled' WHERE id=$1", [first]), { code: '23514' })
  await assert.rejects(query("UPDATE public.orders SET payment_intent_id='pi_second' WHERE id=$1", [first]), { code: '23514' })
  await assert.rejects(query('UPDATE public.orders SET pos_table_check_id=NULL WHERE id=$1', [first]), { code: '23514' })
  await assert.rejects(query('UPDATE public.orders SET total=1 WHERE id=$1', [first]), { code: '23514' })
  const second = await round(query, context, check.id, tableId, '8.15')
  await assert.rejects(receipt(query, context, check.id, drawerId, 1551), { code: '23514' })
  await query('UPDATE public.pos_cash_drawers SET closed_at=statement_timestamp(),closed_by=$2,counted_minor=0,difference_minor=0 WHERE id=$1', [drawerId, context.actorId])
  const nextDrawer = await drawer(context)
  await receipt(query, context, check.id, nextDrawer, 1550)
  const closed = await transaction(sql => closeTableCheck(sql, context, check.id))
  assert.deepEqual([closed.totalMinor, closed.paidMinor, closed.dueMinor], [2050, 2050, 0])
  await assert.rejects(round(query, context, check.id, tableId), { code: '23514' })
  await assert.rejects(receipt(query, context, check.id, nextDrawer, 1), { code: '23514' })
  await assert.rejects(transaction(sql => lockTableCheckForOrder(sql, { ...guest, replayKey: randomUUID() })), { status: 409 })
  assert.ok((await transaction(sql => lockTableCheckForOrder(sql, { ...guest, replayKey: second }))).closedAt)
})

test('collectors and closure serialize on the check and use integer native cash units', async () => {
  const context = await restaurant('JPY')
  const tableId = await table(context)
  const check = await transaction(sql => openTableCheck(sql, context, tableId, 'open-yen-table'))
  await assert.rejects(round(query, context, check.id, tableId, '10.31', 'JPY'), { code: '23514' })
  await round(query, context, check.id, tableId, '250.00', 'JPY')
  const usd = await drawer(context)
  await assert.rejects(receipt(query, context, check.id, usd, 100), { code: '23514' })
  await query('UPDATE public.pos_cash_drawers SET currency=$2 WHERE id=$1', [usd, 'JPY'])
  const races = await Promise.allSettled([receipt(query, context, check.id, usd, 150), receipt(query, context, check.id, usd, 150)])
  assert.equal(races.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(races.find(result => result.status === 'rejected')?.reason.code, '23514')
  const writer = await database.connect()
  try {
    await writer.query('BEGIN')
    await receipt((statement, params) => writer.query(statement, params), context, check.id, usd, 100)
    const closing = transaction(sql => closeTableCheck(sql, context, check.id))
    await writer.query('COMMIT')
    const closed = await closing
    assert.deepEqual([closed.totalMinor, closed.paidMinor, closed.dueMinor], [250, 250, 0])
    assert.ok(closed.closedAt)
  } finally {
    await writer.query('ROLLBACK')
    writer.release()
  }
})

test('a transfer rotates the invite and preserves existing rounds, tenders and opening idempotency', async () => {
  const context = await restaurant()
  const source = await table(context, 'Source')
  const destination = await table(context, 'Destination')
  const busy = await table(context, 'Occupied')
  const outsideLocation = randomUUID()
  await query('INSERT INTO public.locations (id,tenant_id) VALUES($1,$2)', [outsideLocation, context.tenantId])
  const outside = await table({ ...context, locationId: outsideLocation })
  const check = await transaction(sql => openTableCheck(sql, context, source, 'open-source'))
  await transaction(sql => openTableCheck(sql, context, busy, 'open-busy-check'))
  const original = await transaction(sql => readTableCheck(sql, context, check.id), false)
  assert.ok(original)
  const first = await round(query, context, check.id, source)
  await query('UPDATE public.orders SET table_name=$2 WHERE id=$1', [first, 'Source'])
  const drawerId = await drawer(context)
  await receipt(query, context, check.id, drawerId, 500)

  await assert.rejects(query('UPDATE public.restaurant_tables SET location_id=$2 WHERE id=$1', [source, outsideLocation]), { code: '23514' })
  await assert.rejects(query('DELETE FROM public.restaurant_tables WHERE id=$1', [source]), { code: '23514' })
  await assert.rejects(transaction(sql => transferTableCheck(sql, context, check.id, source, outside)), { status: 404 })
  await assert.rejects(transaction(sql => transferTableCheck(sql, context, check.id, source, busy)), { status: 409 })
  const moved = await transaction(sql => transferTableCheck(sql, context, check.id, source, destination))
  assert.deepEqual([moved.id, moved.tableId, moved.tableName, moved.totalMinor, moved.paidMinor, moved.dueMinor],
    [check.id, destination, 'Destination', 1235, 500, 735])
  const invite = await transaction(sql => readTableCheck(sql, context, check.id), false)
  assert.ok(invite)
  assert.notEqual(invite.token, original.token)
  assert.deepEqual(await transaction(sql => transferTableCheck(sql, context, check.id, source, destination)), moved)
  assert.equal((await transaction(sql => readTableCheck(sql, context, check.id), false))?.token, invite.token)
  const guest = { tenantId: context.tenantId, locationId: null }
  for (const tableId of [source, destination]) {
    await assert.rejects(transaction(sql => lockTableCheckForOrder(sql, { ...guest, tableId, token: original.token })), { status: 404 })
  }
  const previousInvite = { tableId: source, locationId: context.locationId, token: original.token }
  const retry = (replayKey: string) => transaction(sql => new OwnedOrderRepository(sql, context.tenantId)
    .lockSharedCheck({ ...previousInvite, replayKey }))
  await assert.rejects(retry(randomUUID()), { status: 404 })
  assert.equal((await retry(first)).id, check.id)
  assert.equal((await transaction(sql => lockTableCheckForOrder(sql, { ...guest, tableId: destination, token: invite.token }))).id, check.id)
  assert.equal((await transaction(sql => openTableCheck(sql, context, source, 'open-source'))).id, check.id)
  assert.equal(await transaction(sql => readTableCheckForTable(sql, context, source), false), null)
  assert.equal((await query('SELECT table_id FROM public.orders WHERE id=$1', [first])).rows[0]?.table_id, source)
  const waiterOrders = await transaction(sql => readWaiterTableOrders(sql, context.tenantId), false)
  assert.equal(waiterOrders?.find(order => order.id === first)?.table_id, destination)
  await assert.rejects(round(query, context, check.id, source), { code: '23514' })
  await round(query, context, check.id, destination, '10.00')
  assert.equal((await transaction(sql => readTableCheck(sql, context, check.id), false))?.dueMinor, 1735)
  await query('DELETE FROM public.restaurant_tables WHERE id=$1', [source])
  assert.equal((await query('SELECT pos_table_check_id FROM public.orders WHERE id=$1', [first])).rows[0]?.pos_table_check_id, check.id)
  await receipt(query, context, check.id, drawerId, 1735)
  await transaction(sql => closeTableCheck(sql, context, check.id))
  await assert.rejects(transaction(sql => transferTableCheck(sql, context, check.id, destination, busy)), { status: 409 })
})

test('a transfer waits for a round already accepted at the source table', async () => {
  const context = await restaurant()
  const source = await table(context, 'Source')
  const destination = await table(context, 'Destination')
  const check = await transaction(sql => openTableCheck(sql, context, source, 'race-open-table'))
  const writer = await database.connect()
  try {
    const write: OrderQuery = (statement, parameters) => writer.query(statement, parameters)
    await write('BEGIN')
    await lockTableCheckForOrder(write, { ...context, tableId: source, checkId: check.id })
    let beginMove = () => {}
    const started = new Promise<void>(resolve => { beginMove = resolve })
    const moving = transaction(sql => transferTableCheck((statement, values) => {
      const result = sql(statement, values)
      if (statement.includes('move_pos_table_check')) beginMove()
      return result
    }, context, check.id, source, destination))
    await started
    const accepted = await round(write, context, check.id, source, '4.00')
    await write('COMMIT')
    const moved = await moving
    assert.deepEqual([moved.tableId, moved.totalMinor, moved.dueMinor], [destination, 400, 400])
    assert.equal((await query('SELECT table_id FROM public.orders WHERE id=$1', [accepted])).rows[0]?.table_id, source)
  } finally {
    await writer.query('ROLLBACK')
    writer.release()
  }
})

test('an open check can refund its original cash receipts in a later shift and cancel after net paid reaches zero', async () => {
  const context = await restaurant()
  const tableId = await table(context)
  const check = await transaction(sql => openTableCheck(sql, context, tableId, 'open-check-refunds'))
  const order = await round(query, context, check.id, tableId)
  const originalDrawer = await drawer(context)
  const firstSale = await receipt(query, context, check.id, originalDrawer, 700)
  const secondSale = await receipt(query, context, check.id, originalDrawer, 200)
  const otherTable = await table(context)
  const other = await transaction(sql => openTableCheck(sql, context, otherTable, 'other-check-refund'))
  await assert.rejects(refundReceipt(query, context, other.id, originalDrawer, firstSale, 100), { code: '23514' })

  await query(`UPDATE public.pos_cash_drawers SET closed_at=statement_timestamp(),closed_by=$2,counted_minor=0,difference_minor=0 WHERE id=$1`,
    [originalDrawer, context.actorId])
  await assert.rejects(refundReceipt(query, context, check.id, originalDrawer, firstSale, 100), { code: '23514' })
  const nextDrawer = await drawer(context, 'BRL')
  await assert.rejects(refundReceipt(query, context, check.id, nextDrawer, firstSale, 100), { code: '23514' })
  await query("UPDATE public.pos_cash_drawers SET currency='USD' WHERE id=$1", [nextDrawer])
  await assert.rejects(refundReceipt(query, context, check.id, nextDrawer, firstSale, 100, '  '), { code: '23514' })
  const partial = await transaction(sql => refundReceipt(sql, context, check.id, nextDrawer, firstSale, 400))
  const balance = await transaction(sql => readTableCheckBalance(sql, { ...context, checkId: check.id }), false)
  assert.deepEqual([balance?.totalMinor, balance?.paidMinor, balance?.dueMinor], [1235, 500, 735])
  await assert.rejects(query('UPDATE public.pos_cash_entries SET amount_minor=1 WHERE id=$1', [partial]), /append-only/)
  await assert.rejects(refundReceipt(query, context, check.id, nextDrawer, partial, 100), { code: '23514' })
  await assert.rejects(refundReceipt(query, context, check.id, nextDrawer, firstSale, 301), { code: '23514' })
  await assert.rejects(query("UPDATE public.orders SET status='cancelled' WHERE id=$1", [order]), { code: '23514' })
  await transaction(sql => refundReceipt(sql, context, check.id, nextDrawer, firstSale, 300))
  await transaction(sql => refundReceipt(sql, context, check.id, nextDrawer, secondSale, 200))
  await transaction(sql => sql("UPDATE public.orders SET status='cancelled' WHERE id=$1", [order]))
  const closed = await transaction(sql => closeTableCheck(sql, context, check.id))
  assert.deepEqual([closed.totalMinor, closed.paidMinor, closed.dueMinor], [0, 0, 0])
  await assert.rejects(refundReceipt(query, context, check.id, nextDrawer, firstSale, 1), /require an open check/)
})

test('competing payouts against the same check receipt cannot exceed the original amount', async () => {
  const context = await restaurant()
  const tableId = await table(context)
  const check = await transaction(sql => openTableCheck(sql, context, tableId, 'open-refund-races'))
  await round(query, context, check.id, tableId)
  const drawerId = await drawer(context)
  const sale = await receipt(query, context, check.id, drawerId, 500)
  const races = await Promise.allSettled([refundReceipt(query, context, check.id, drawerId, sale, 200),
    refundReceipt(query, context, check.id, drawerId, sale, 400)])
  assert.equal(races.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(races.find(result => result.status === 'rejected')?.reason.code, '23514')

  const stale = await database.connect()
  try {
    const staleQuery: OrderQuery = (statement, values) => stale.query(statement, values)
    await staleQuery('BEGIN ISOLATION LEVEL REPEATABLE READ')
    await staleQuery('SELECT 1 FROM public.pos_table_checks WHERE id=$1', [check.id])
    await refundReceipt(query, context, check.id, drawerId, sale, 100)
    await assert.rejects(refundReceipt(staleQuery, context, check.id, drawerId, sale, 1), { code: '40001' })
  } finally {
    await stale.query('ROLLBACK')
    stale.release()
  }
})
