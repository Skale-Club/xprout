/** Credentialed backend acceptance for the Aurora development fixture.
 * node --import tsx scripts/pos-square-sandbox-flow.mjs [--apply]
 */
import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import dotenv from 'dotenv'
import pg from 'pg'
import { DEVELOPMENT_SUPABASE_PROJECT, developmentDatabaseTarget } from './lib/database-target.mjs'
import { publicCa } from './ops/xprout-source-protocol.mjs'

const envFile = new URL('../.env.local', import.meta.url)
const orderKey = 'xprout-native-pos-sandbox-aurora-v1'
const orderEnv = 'SQUARE_SANDBOX_NATIVE_ORDER_ID'
const jobEnv = 'SQUARE_SANDBOX_NATIVE_JOB_ID'
const name = 'Xprout POS Sandbox'
const phone = '+15555550100'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const supportedCurrency = new Set(['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'BRL'])
const apply = process.argv.includes('--apply')
const result = {
  apply, stages: {}, productionReady: false,
  applicationBrowserAcceptance: 'not checked', kitchenPrinterAcceptance: 'not checked',
}
let stage = 'configuration'
let db
let PosError

class CheckError extends Error {
  constructor(code) { super(code); this.code = code }
}
function requireCheck(condition, code) {
  if (!condition) throw new CheckError(code)
}
const hash = value => createHash('sha256').update(value).digest('hex')
const exported = (module, key) => module[key] ?? module.default?.[key]
const one = (rows, code) => { requireCheck(rows.length === 1, code); return rows[0] }
function minor(value) {
  // PostgreSQL returns NUMERIC as a decimal string. Preserve exact cents.
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value))
  requireCheck(parts, 'invalid_minor_units')
  const amount = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'))
  requireCheck(Number.isSafeInteger(amount) && amount > 0, 'invalid_minor_units')
  return amount
}
function codeOf(error) {
  if (error instanceof CheckError || (PosError && error instanceof PosError)) return error.code
  return /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? error.code : 'prerequisite_or_transport_failed'
}

async function transaction(operation) {
  await db.query('BEGIN')
  try {
    await db.query("SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'")
    const value = await operation(db.query.bind(db))
    await db.query('COMMIT')
    return value
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {})
    throw error
  }
}

async function persistIds(ids) {
  const contents = await readFile(envFile, 'utf8')
  const local = dotenv.parse(contents)
  const lines = []
  for (const [key, value] of [[orderEnv, ids.orderId], [jobEnv, ids.jobId]]) {
    requireCheck(uuid.test(value) && (!local[key] || local[key] === value), 'local_fixture_conflict')
    if (!local[key]) lines.push(`${key}=${value}`)
  }
  if (lines.length) await appendFile(envFile, `${contents.endsWith('\n') ? '' : '\n'}${lines.join('\n')}\n`, 'utf8')
}

async function catalogFixture(adapter, env, product, verified) {
  const key = hash(`${orderKey}:${env.SQUARE_SANDBOX_APPLICATION_ID}:${verified.locationId}:${product.id}:${product.amountMinor}:${verified.currency}`)
  const itemName = `Xprout Native POS Sandbox ${key.slice(0, 12)}`
  const findItem = async () => {
    let cursor
    for (let page = 0; page < 8; page += 1) {
      const catalog = await adapter.listCatalog(cursor)
      const item = catalog.items.find(entry => entry.name === itemName)
      if (item) return item
      if (!catalog.cursor) break
      cursor = catalog.cursor
    }
    return null
  }
  let item = await findItem()
  if (!item) {
    const availability = { present_at_all_locations: false, present_at_location_ids: [verified.locationId] }
    const response = await fetch('https://connect.squareupsandbox.com/v2/catalog/object', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8_000),
      headers: { Authorization: `Bearer ${env.SQUARE_SANDBOX_ACCESS_TOKEN}`, 'Square-Version': '2026-11-18', 'Content-Type': 'application/json' },
      body: JSON.stringify({ idempotency_key: key, object: {
        type: 'ITEM', id: '#xprout-native-item', ...availability,
        item_data: { name: itemName, product_type: 'REGULAR', variations: [{
          type: 'ITEM_VARIATION', id: '#xprout-native-variation', ...availability,
          item_variation_data: { item_id: '#xprout-native-item', name: 'Regular', pricing_type: 'FIXED_PRICING',
            price_money: { amount: product.amountMinor, currency: verified.currency } },
        }] },
      } }),
    })
    void response.body?.cancel().catch(() => {})
    requireCheck(response.ok && !response.redirected, 'square_catalog_seed_rejected')
    for (let attempt = 0; attempt < 3 && !item; attempt += 1) item = await findItem()
  }
  requireCheck(item && item.priceMinor === product.amountMinor && item.currency === verified.currency, 'square_catalog_amount_mismatch')
  return item
}

async function lookupFixture(query, tenantId) {
  const { rows } = await query(`SELECT o.id AS order_id,o.total,o.currency,o.status,o.customer_id,o.customer_name,o.customer_phone,o.order_type,
    d.id AS job_id,d.connection_revision,d.payment_id
    FROM public.orders o LEFT JOIN public.pos_order_deliveries d
      ON d.tenant_id=o.tenant_id AND d.order_id=o.id AND d.provider='square'
    WHERE o.tenant_id=$1 AND o.idempotency_key=$2 LIMIT 2`, [tenantId, orderKey])
  if (!rows.length) return null
  const fixture = one(rows, 'fixture_identity_conflict')
  requireCheck(uuid.test(fixture.order_id) && uuid.test(fixture.job_id) && fixture.status === 'pending'
    && fixture.customer_id === null && fixture.customer_name === name && fixture.customer_phone === phone
    && fixture.order_type === 'pickup', 'fixture_identity_conflict')
  return fixture
}

async function main() {
  requireCheck(process.argv.slice(2).every(argument => argument === '--apply'), 'unsupported_argument')
  if (!apply) return

  const env = dotenv.parse(await readFile(envFile, 'utf8'))
  requireCheck(process.env.NODE_ENV !== 'production' && env.NODE_ENV !== 'production'
    && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' && env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'
    && env.POS_SANDBOX_ENABLED === 'true' && /^sandbox-[A-Za-z0-9_-]+$/.test(env.SQUARE_SANDBOX_APPLICATION_ID ?? '')
    && /^[0-9a-f]{64}$/i.test(env.POS_ENCRYPTION_KEY ?? '')
    && env.SQUARE_SANDBOX_ACCESS_TOKEN && env.SQUARE_SANDBOX_LOCATION_ID, 'sandbox_configuration_required')
  const target = developmentDatabaseTarget(env)
  requireCheck(target.ref === DEVELOPMENT_SUPABASE_PROJECT, 'development_target_mismatch')
  const connectionUrl = new URL(target.databaseUrl)
  requireCheck(!connectionUrl.hash && connectionUrl.password && ['5432', '6543', ''].includes(connectionUrl.port), 'development_target_mismatch')
  const ca = publicCa(await readFile(new URL('./ops/fixtures/supabase-prod-ca.crt', import.meta.url), 'utf8'))
  process.env.POS_ENCRYPTION_KEY = env.POS_ENCRYPTION_KEY
  process.env.POS_SANDBOX_ENABLED = env.POS_SANDBOX_ENABLED
  const [orders, data, security, square, types] = await Promise.all([
    import('../src/lib/data/orders.ts'), import('../src/lib/data/pos.ts'), import('../src/lib/pos/security.ts'),
    import('../src/lib/pos/square.ts'), import('../src/lib/pos/types.ts'),
  ])
  PosError = exported(types, 'PosError')
  const SquareSandboxAdapter = exported(square, 'SquareSandboxAdapter')
  const OwnedOrderRepository = exported(orders, 'OwnedOrderRepository')
  const pos = Object.fromEntries([
    'posSchemaReady', 'readPosOverview', 'setPosAccess', 'savePosConnection', 'readPosConnection', 'mapPosProduct',
    'enqueueSandboxOrder', 'claimPosJob', 'settlePosJob', 'sandboxPaymentFacts', 'recordPosSandboxPayment', 'submittedPosJob', 'refreshPosJob',
  ].map(key => [key, exported(data, key)]))
  const seal = exported(security, 'sealPosToken'), open = exported(security, 'openPosToken')

  stage = 'database_preflight'
  db = new pg.Client({ host: target.host, port: Number(connectionUrl.port || 5432), database: 'postgres',
    user: decodeURIComponent(connectionUrl.username), password: decodeURIComponent(connectionUrl.password),
    ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 8_000, query_timeout: 12_000,
    application_name: 'xprout-pos-sandbox-acceptance',
  })
  await db.connect()
  const query = db.query.bind(db)
  const tenant = one((await query(`SELECT t.id,s.currency FROM public.tenants t JOIN public.tenant_settings s ON s.tenant_id=t.id
    WHERE t.slug='aurora' AND t.is_active AND t.is_demo LIMIT 2`)).rows, 'aurora_demo_not_available')
  requireCheck(supportedCurrency.has(tenant.currency), 'unsupported_tenant_currency')
  const profile = one((await query(`SELECT p.id FROM public.profiles p JOIN public.app_accounts a ON a.id=p.id
    WHERE p.role='superadmin' AND NOT p.must_change_password AND a.disabled_at IS NULL ORDER BY p.id LIMIT 1`)).rows, 'active_dev_admin_not_available')
  const actor = { actorId: profile.id, tenantId: tenant.id, role: 'superadmin' }
  requireCheck(await pos.posSchemaReady(query), 'pos_schema_missing')
  try { await exported(orders, 'assertOrderRpcCompatibility')(query) }
  catch (error) { if (error.status === 503) throw new CheckError('dev_order_rpc_incompatible'); throw error }
  const existing = await lookupFixture(query, actor.tenantId)
  requireCheck((!env[orderEnv] || env[orderEnv] === existing?.order_id) && (!env[jobEnv] || env[jobEnv] === existing?.job_id), 'local_fixture_conflict')
  result.stages.developmentPrerequisitesVerified = true

  stage = 'sandbox_location'
  const adapter = new SquareSandboxAdapter(env.SQUARE_SANDBOX_ACCESS_TOKEN, env.SQUARE_SANDBOX_LOCATION_ID)
  const verified = await adapter.verifyConnection()
  requireCheck(verified.currency === tenant.currency, 'square_location_currency_mismatch')
  const matchesConnection = row => row.locationId === verified.locationId && row.merchantId === verified.merchantId
  const checkConnection = row => {
    requireCheck(matchesConnection(row) && open(row.ciphertext, actor.tenantId, 'square') === env.SQUARE_SANDBOX_ACCESS_TOKEN, 'existing_connection_mismatch')
  }
  let overview = await pos.readPosOverview(query, actor, true)
  requireCheck(overview.connections.every(row => row.provider === 'square' && matchesConnection(row)), 'existing_connection_mismatch')
  if (overview.connections.length) checkConnection(await pos.readPosConnection(query, actor, 'square'))
  result.stages.sandboxLocationVerified = true

  stage = 'catalog_mapping'
  let candidate, catalogItem
  if (!existing) {
    candidate = one((await query(`SELECT p.id,p.name,p.price FROM public.products p
      JOIN public.menus m ON m.id=p.menu_id AND m.tenant_id=p.tenant_id
      WHERE p.tenant_id=$1 AND p.is_available AND p.price>0 AND m.is_active AND m.is_private IS NOT TRUE
      AND COALESCE(m.price_multiplier,1)=1
      AND NOT EXISTS (SELECT 1 FROM public.product_option_groups g WHERE g.tenant_id=p.tenant_id AND g.product_id=p.id)
      AND NOT EXISTS (SELECT 1 FROM public.product_ingredients i WHERE i.tenant_id=p.tenant_id AND i.product_id=p.id)
      ORDER BY p.id LIMIT 1`, [actor.tenantId])).rows, 'simple_demo_product_not_available')
    candidate.amountMinor = minor(candidate.price)
    catalogItem = await catalogFixture(adapter, env, candidate, verified)
  }

  stage = 'order_and_outbox'
  const fixture = await transaction(async tx => {
    await tx('SELECT pg_advisory_xact_lock(hashtext($1))', [orderKey])
    const prior = await lookupFixture(tx, actor.tenantId)
    if (prior) return prior
    requireCheck(candidate && catalogItem, 'fixture_missing')
    overview = await pos.readPosOverview(tx, actor, true)
    requireCheck(overview.connections.every(row => row.provider === 'square' && matchesConnection(row)), 'existing_connection_mismatch')
    if (!overview.allowedProviders.includes('square')) await pos.setPosAccess(tx, actor, [...overview.allowedProviders, 'square'])
    if (!overview.connections.length) await pos.savePosConnection(tx, actor, 'square', {
      ...verified, ciphertext: seal(env.SQUARE_SANDBOX_ACCESS_TOKEN, actor.tenantId, 'square'),
    })
    const connection = await pos.readPosConnection(tx, actor, 'square', true)
    checkConnection(connection)
    const { rows: mappings } = await tx(`SELECT variation_id,catalog_version,price_minor,currency,connection_revision FROM public.pos_product_mappings
      WHERE tenant_id=$1 AND provider='square' AND product_id=$2`, [actor.tenantId, candidate.id])
    if (!mappings.length) await pos.mapPosProduct(tx, actor, 'square', candidate.id, catalogItem, connection.revision)
    else requireCheck(mappings.length === 1 && mappings[0].variation_id === catalogItem.id
      && Number(mappings[0].catalog_version) === catalogItem.version && Number(mappings[0].price_minor) === catalogItem.priceMinor
      && mappings[0].currency === catalogItem.currency && Number(mappings[0].connection_revision) === connection.revision, 'existing_mapping_mismatch')
    const price = (candidate.amountMinor / 100).toFixed(2)
    const items = [{ product_id: candidate.id, product_name: candidate.name, quantity: 1, unit_price: price,
      selected_options: null, ingredient_modifications: null, notes: null }]
    const order = { tenant_id: actor.tenantId, customer_id: null, customer_name: name, customer_phone: phone,
      order_type: 'pickup', status: 'pending', total: price, subtotal: price, currency: tenant.currency, delivery_fee_cents: 0,
      tip_cents: 0, idempotency_key: orderKey }
    const { data: created } = await new OwnedOrderRepository(tx, actor.tenantId).create({ ...order,
      request_fingerprint: hash(JSON.stringify({ order, items })),
    }, items, null)
    requireCheck(created && uuid.test(created.id) && minor(created.total) === candidate.amountMinor, 'native_order_mismatch')
    await pos.enqueueSandboxOrder(tx, actor.tenantId, created.id)
    const queued = await lookupFixture(tx, actor.tenantId)
    requireCheck(queued?.order_id === created.id, 'native_job_missing')
    return queued
  })
  const ids = { orderId: fixture.order_id, jobId: fixture.job_id }
  await transaction(async tx => {
    await tx('SELECT pg_advisory_xact_lock(hashtext($1))', [orderKey])
    await persistIds(ids)
  })
  const expectedAmount = minor(fixture.total)
  requireCheck(fixture.currency === tenant.currency, 'fixture_currency_mismatch')
  const mapped = one((await query(`SELECT i.quantity,i.unit_price,m.variation_id,m.catalog_version,m.price_minor,m.currency
    FROM public.order_items i JOIN public.orders o ON o.id=i.order_id AND o.tenant_id=$1
    JOIN public.pos_product_mappings m ON m.tenant_id=o.tenant_id AND m.provider='square' AND m.product_id=i.product_id AND m.connection_revision=$3
    WHERE i.order_id=$2 LIMIT 2`, [actor.tenantId, ids.orderId, fixture.connection_revision])).rows, 'native_mapping_missing')
  requireCheck(Number(mapped.quantity) === 1 && minor(mapped.unit_price) === expectedAmount
    && Number(mapped.price_minor) === expectedAmount && mapped.currency === fixture.currency,
  'native_mapping_amount_mismatch')
  result.stages.nativeOrderAndQueueVerified = true
  result.stages.nativeMappingVerified = true

  stage = 'square_order_submission'
  const claim = await transaction(tx => pos.claimPosJob(tx, actor, ids.jobId))
  if (claim.blocked) throw claim.error
  if (!claim.submitted) {
    try {
      checkConnection(claim.connection)
      const line = claim.payload.items[0]
      requireCheck(claim.payload.reference === ids.orderId && claim.payload.items.length === 1 && line.quantity === 1
        && line.variationId === mapped.variation_id && line.version === Number(mapped.catalog_version), 'frozen_mapping_mismatch')
      const external = await adapter.createOrder(claim.payload)
      requireCheck(external.totalMinor === expectedAmount && external.currency === fixture.currency
        && external.state === 'OPEN' && external.fulfillmentState === 'PROPOSED', 'square_order_mismatch')
      await transaction(tx => pos.settlePosJob(tx, actor.tenantId, ids.jobId, claim.leaseToken, external))
    } catch (error) {
      await transaction(tx => pos.settlePosJob(tx, actor.tenantId, ids.jobId, claim.leaseToken, { errorCode: codeOf(error) })).catch(() => {})
      throw error
    }
  }
  const submitted = await transaction(tx => pos.claimPosJob(tx, actor, ids.jobId))
  requireCheck(submitted.submitted && submitted.externalId, 'native_job_not_submitted')
  result.stages.squareOrderSubmitted = true
  result.stages.repeatClaimPreservedSubmission = true

  stage = 'synthetic_payment'
  const facts = await pos.sandboxPaymentFacts(query, actor, ids.jobId)
  checkConnection(facts.connection)
  requireCheck(facts.reference === ids.orderId && facts.externalId === submitted.externalId
    && facts.amountMinor === expectedAmount && facts.currency === fixture.currency, 'payment_facts_mismatch')
  const payment = await adapter.recordSandboxPayment(facts.externalId, facts.reference, ids.jobId, facts.amountMinor, facts.currency)
  requireCheck(payment.state === 'COMPLETED' && payment.externalId && (!fixture.payment_id || fixture.payment_id === payment.externalId), 'square_payment_mismatch')
  await transaction(tx => pos.recordPosSandboxPayment(tx, actor, ids.jobId, facts.connection.revision, payment.externalId))
  result.stages.syntheticPaymentRecorded = true

  stage = 'provider_readback'
  const reference = await pos.submittedPosJob(query, actor, ids.jobId)
  requireCheck(reference.reference === ids.orderId && reference.externalId === submitted.externalId, 'submitted_reference_mismatch')
  const readback = await adapter.getOrder(reference.externalId, reference.reference)
  requireCheck(readback.externalId === reference.externalId && readback.totalMinor === expectedAmount && readback.currency === fixture.currency
    && ['OPEN', 'COMPLETED'].includes(readback.state) && ['PROPOSED', 'RESERVED', 'PREPARED', 'COMPLETED'].includes(readback.fulfillmentState), 'square_readback_mismatch')
  await transaction(tx => pos.refreshPosJob(tx, actor, ids.jobId, readback, facts.connection.revision))
  const stored = one((await query(`SELECT d.payment_id,d.external_state,d.fulfillment_state FROM public.pos_order_deliveries d
    JOIN public.orders o ON o.id=d.order_id AND o.tenant_id=d.tenant_id
    WHERE d.tenant_id=$1 AND d.id=$2 AND d.order_id=$3 AND d.provider='square' AND d.state='submitted' AND o.status='pending'`,
  [actor.tenantId, ids.jobId, ids.orderId])).rows, 'native_readback_missing')
  requireCheck(stored.payment_id === payment.externalId && stored.external_state === readback.state
    && stored.fulfillment_state === readback.fulfillmentState, 'native_readback_mismatch')
  result.stages.providerReadbackPersisted = true
  result.stages.backendAcceptancePassed = true
}

try {
  await main()
} catch (error) {
  result.failedStage = stage
  result.errorCode = codeOf(error)
  process.exitCode = 1
} finally {
  await db?.end().catch(() => {})
}
console.log(JSON.stringify(result, null, 2))
