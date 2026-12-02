import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFixture, provision, readOptions } from './provision-play-reviewer.mjs'

const tenantId = 'e79a4afa-bd7b-4ed4-8667-ff71001386e0'
const userId = 'bee46395-78e7-4c4f-9538-782589a4bd01'
const identity = ['--project', 'xprout-play-review-fixture', '--subject', 'fictional-provider-user']
const args = ['--tenant-id', tenantId, '--user-id', userId, ...identity]

test('planning requires dedicated independent pins and never accesses the database', async () => {
  const forbidden = { query: () => assert.fail('Planning must be offline') }
  const receipt = await provision(forbidden, readOptions(args))
  assert.equal(receipt.status, 'planned')
  assert.equal(receipt.tenantId, tenantId)
  assert.equal(receipt.userId, userId)
  assert.equal(receipt.chatEnabled, false)
  assert.equal(receipt.orders, 3)
  assert.doesNotMatch(JSON.stringify(receipt), /fictional-provider-user/)
  for (const input of [
    args.slice(0, -2),
    [...args, '--inspect', '--apply'],
    [...args, '--tenant-id', tenantId],
    args.map(arg => arg === identity[1] ? 'skaleclub' : arg),
    args.map(arg => arg === userId ? tenantId : arg),
  ]) assert.throws(() => readOptions(input))
})

test('a guest binding has separate immutable pins and only public identifiers in the plan', async () => {
  const guestUserId = 'bd3bca1c-f206-4ec7-be25-027c1697534d'
  assert.throws(() => readOptions([...args, '--guest-user-id', guestUserId]))
  assert.throws(() => readOptions([...args, '--guest-user-id', userId, '--guest-subject', 'sample-guest-uid']))
  assert.throws(() => readOptions([...args, '--guest-user-id', guestUserId, '--guest-subject', identity[3]]))
  const options = readOptions([...args, '--guest-user-id', guestUserId, '--guest-subject', 'sample-guest-uid'])
  const receipt = await provision(undefined, options)
  assert.equal(receipt.guestUserId, guestUserId)
  assert.doesNotMatch(JSON.stringify(receipt), /sample-guest-uid/)
})

test('fixtures are deterministic, named as samples, and scoped to their generated table and menu IDs', () => {
  const fixture = createFixture(tenantId)
  assert.deepEqual(fixture, createFixture(tenantId))
  assert.notEqual(fixture.menuId, createFixture(userId).menuId)
  assert.deepEqual(fixture.orders.map(order => order.status), ['pending', 'preparing', 'done'])
  assert.ok(fixture.orders.every(order => fixture.tables.includes(order.table) && fixture.products.includes(order.product)))
  assert.equal(new Set(fixture.orders.flatMap(order => [order.id, order.itemId])).size, 6)
  const fixtureIds = [fixture.menuId, fixture.staffId, ...fixture.categories.map(category => category.id),
    ...fixture.products.map(product => product.id), ...fixture.tables.map(table => table.id),
    ...fixture.orders.flatMap(order => [order.id, order.itemId])]
  assert.ok(fixtureIds.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)))
})

test('inspect starts a read-only transaction and rolls back before reading a mismatched connection', async () => {
  const queries = []
  const badConnection = { query: async sql => {
    queries.push(sql)
    return { rows: [{ database: 'postgres', role: 'xmartmenu_owner' }] }
  } }
  await assert.rejects(provision(badConnection, readOptions([...args, '--inspect'])), /Explicit owned xmartmenu owner connection required/)
  assert.equal(queries[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  assert.equal(queries.at(-1), 'ROLLBACK')
  assert.ok(queries.every(sql => !/INSERT|UPDATE|DELETE/.test(sql)))
})
