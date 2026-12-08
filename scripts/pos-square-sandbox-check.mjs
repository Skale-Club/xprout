/** Credentialed API acceptance against Square Sandbox only; never charges a card.
 * node --import tsx scripts/pos-square-sandbox-check.mjs [--apply]
 * --apply creates a named synthetic catalog fixture/order and records an EXTERNAL
 * test payment. Persisted keys make subsequent runs replay the same operations.
 */
import fs from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import dotenv from 'dotenv'

const squareModule = await import('../src/lib/pos/square.ts')
const oauthModule = await import('../src/lib/pos/square-oauth.ts')
const SquareSandboxAdapter = squareModule.SquareSandboxAdapter ?? squareModule.default?.SquareSandboxAdapter
const listLocations = oauthModule.listSquareSandboxLocations ?? oauthModule.default?.listSquareSandboxLocations
const filename = '.env.local'
let local = fs.readFileSync(filename, 'utf8')
const env = { ...dotenv.parse(local), ...process.env }
const apply = process.argv.includes('--apply')
const result = { environment: 'sandbox', mode: apply ? 'synthetic-write-test' : 'read-only', stages: {}, productionReady: false }
let stage = 'configuration'
function save(name, value) {
  local = fs.readFileSync(filename, 'utf8')
  const pattern = new RegExp('^' + name + '=.*$', 'm'), line = name + '=' + value
  local = pattern.test(local) ? local.replace(pattern, () => line) : local.trimEnd() + '\n' + line + '\n'
  fs.writeFileSync(filename, local)
  env[name] = value
}
async function seedCatalog(currency) {
  const response = await fetch('https://connect.squareupsandbox.com/v2/catalog/object', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + env.SQUARE_SANDBOX_ACCESS_TOKEN, 'Square-Version': '2026-11-18', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      idempotency_key: createHash('sha256').update(env.SQUARE_SANDBOX_APPLICATION_ID + ':xprout-acceptance-catalog:v1').digest('hex'),
      object: { type: 'ITEM', id: '#xprout-acceptance-coffee', present_at_all_locations: true, item_data: {
        name: 'Xprout Sandbox Acceptance Coffee', product_type: 'REGULAR',
        variations: [{ type: 'ITEM_VARIATION', id: '#xprout-acceptance-coffee-regular', present_at_all_locations: true,
          item_variation_data: { item_id: '#xprout-acceptance-coffee', name: 'Regular', pricing_type: 'FIXED_PRICING', price_money: { amount: 500, currency } } }],
      } },
    }),
  })
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Object.assign(new Error('Sandbox fixture was rejected'), { code: 'seed_http_' + response.status }) }
  await response.body?.cancel().catch(() => {})
}
async function findFixture(adapter) {
  let cursor
  for (let page = 0; page < 5; page++) {
    const catalog = await adapter.listCatalog(cursor)
    const item = catalog.items.find(item => item.name === 'Xprout Sandbox Acceptance Coffee')
    if (item) return item
    if (!catalog.cursor) break
    cursor = catalog.cursor
  }
  return null
}
try {
  assert.notEqual(env.NODE_ENV, 'production')
  assert.equal(env.POS_SANDBOX_ENABLED, 'true')
  assert.ok(env.SQUARE_SANDBOX_APPLICATION_ID?.startsWith('sandbox-'))
  assert.ok(env.SQUARE_SANDBOX_ACCESS_TOKEN)
  stage = 'location'
  const locations = await listLocations(env.SQUARE_SANDBOX_ACCESS_TOKEN)
  const location = locations.find(location => location.id === env.SQUARE_SANDBOX_LOCATION_ID) ?? (locations.length === 1 ? locations[0] : undefined)
  assert.ok(location, 'Choose a Sandbox location first')
  const adapter = new SquareSandboxAdapter(env.SQUARE_SANDBOX_ACCESS_TOKEN, location.id)
  const connection = await adapter.verifyConnection()
  assert.equal(connection.merchantId, location.merchantId)
  result.stages.locationVerified = true
  stage = 'catalog'
  let item = await findFixture(adapter)
  if (!item && apply) { await seedCatalog(location.currency); item = await findFixture(adapter) }
  if (!apply) {
    result.stages.catalogReadable = true
    result.stages.syntheticFixtureAvailable = !!item
  } else {
    assert.ok(item, 'The synthetic fixed-price catalog item is unavailable')
    assert.equal(item.currency, location.currency)
    assert.equal(item.priceMinor, 500)
    result.stages.catalogVerified = true
    const reference = env.SQUARE_SANDBOX_ACCEPTANCE_REFERENCE || randomUUID()
    if (!env.SQUARE_SANDBOX_ACCEPTANCE_REFERENCE) save('SQUARE_SANDBOX_ACCEPTANCE_REFERENCE', reference)
    const input = { idempotencyKey: 'xprout-sandbox-' + reference, reference, items: [{ variationId: item.id, version: item.version, quantity: 1 }] }
    stage = 'order'
    const order = await adapter.createOrder(input)
    save('SQUARE_SANDBOX_ACCEPTANCE_ORDER_ID', order.externalId)
    result.stages.orderAccepted = true
    const replay = await adapter.createOrder(input)
    assert.equal(replay.externalId, order.externalId)
    result.stages.duplicateOrderPrevented = true
    stage = 'synthetic_payment'
    const payment = await adapter.recordSandboxPayment(order.externalId, reference, reference, 500, item.currency)
    assert.equal(payment.state, 'COMPLETED')
    result.stages.syntheticPaymentCompleted = true
    const paymentReplay = await adapter.recordSandboxPayment(order.externalId, reference, reference, 500, item.currency)
    assert.equal(paymentReplay.externalId, payment.externalId)
    result.stages.duplicatePaymentPrevented = true
    stage = 'status'
    const readback = await adapter.getOrder(order.externalId, reference)
    assert.equal(readback.totalMinor, 500)
    assert.equal(readback.currency, item.currency)
    result.stages.orderReadbackVerified = true
    result.externalState = readback.state
    result.fulfillmentState = readback.fulfillmentState
    result.realCardCharged = false
  }
  result.apiAcceptance = apply ? 'passed' : 'not checked (read-only)'
  result.applicationBrowserAcceptance = 'not checked'
  result.kitchenPrinterAcceptance = 'not checked'
} catch (error) {
  result.apiAcceptance = 'failed'
  result.failedStage = stage
  result.errorCode = typeof error.code === 'string' ? error.code : 'assertion_or_transport_failed'
  process.exitCode = 1
}
console.log(JSON.stringify(result, null, 2))
