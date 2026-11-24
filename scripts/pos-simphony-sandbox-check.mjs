/** Oracle STS Gen2 API acceptance against the operator-confirmed Cloud Lab.
 * node --import tsx scripts/pos-simphony-sandbox-check.mjs [--apply]
 */
import fs from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createLocalAcceptanceEnv } from './lib/pos-local-acceptance-env.mjs'

const envFile = fileURLToPath(new URL('../.env.local', import.meta.url))
const lockFile = fileURLToPath(new URL('../.env.simphony-sandbox-check.lock', import.meta.url))
const stateKey = 'SIMPHONY_SANDBOX_ACCEPTANCE_STATE'
const orderIdKey = 'SIMPHONY_SANDBOX_ACCEPTANCE_ORDER_ID'
const itemId = /^[1-9][0-9]{0,9}:(?:0|[1-9][0-9]{0,9}):(?:0|[1-9][0-9]{0,9})$/
const providerOrderId = /^[A-Za-z0-9_-]{1,192}$/
const locationPattern = /^[A-Za-z0-9_-]{1,64}:[1-9][0-9]{0,9}$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const args = process.argv.slice(2)
const apply = args.length === 1 && args[0] === '--apply'
const result = { environment: 'sandbox', mode: apply ? 'synthetic-write-test' : 'read-only', stages: {}, productionReady: false }
let stage = 'configuration'
let lockOwner
let local

function fail(code) {
  throw Object.assign(new Error('Simphony Sandbox acceptance check stopped.'), { code })
}

function readLocal() {
  const { content, env } = local.read()
  for (const key of [stateKey, orderIdKey]) {
    const count = [...content.matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=`, 'gm'))].length
    if (count > 1 || (count === 1 && env[key] === undefined)) fail('simphony_acceptance_state_invalid')
  }
  return { content, env }
}

function acquireLock() {
  try {
    const owner = randomUUID()
    const fd = fs.openSync(lockFile, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, owner)
      fs.fsyncSync(fd)
      lockOwner = owner
    } finally {
      fs.closeSync(fd)
    }
  } catch (error) {
    if (error.code === 'EEXIST') fail('simphony_acceptance_locked')
    throw error
  }
}

function parseState(raw, locationId, scopeHash) {
  if (raw === undefined) return null
  let state
  try {
    state = JSON.parse(raw)
  } catch {
    fail('simphony_acceptance_state_invalid')
  }
  const { payload } = state ?? {}
  const [line] = Array.isArray(payload?.items) ? payload.items : []
  if (state?.attempted !== true || state.locationId !== locationId || state.scopeHash !== scopeHash
    || typeof payload?.reference !== 'string' || !uuid.test(payload.reference)
    || payload.idempotencyKey !== `xprout-sandbox-${payload.reference}`
    || !['USD', 'CAD'].includes(payload.currency) || !Number.isSafeInteger(payload.totalMinor)
    || payload.totalMinor <= 0 || payload.totalMinor % 2 !== 0 || payload.items?.length !== 1
    || typeof line?.variationId !== 'string' || !itemId.test(line.variationId)
    || line.quantity !== 2 || !Number.isSafeInteger(line.version) || line.version <= 0
    || (state.externalId !== undefined && (typeof state.externalId !== 'string' || !providerOrderId.test(state.externalId)))) {
    fail('simphony_acceptance_state_invalid')
  }
  return state
}

function saveState(state, previous, locationId, token) {
  // Start from the current file so edits made while using the API are preserved.
  const { content, env } = readLocal()
  if (env[stateKey] !== previous || env[orderIdKey] !== undefined
    || env.SIMPHONY_SANDBOX_LOCATION_ID !== locationId || env.SIMPHONY_SANDBOX_CREDENTIAL_JSON !== token
    || env.NODE_ENV === 'production' || env.POS_SANDBOX_ENABLED !== 'true'
    || env.SIMPHONY_SANDBOX_ORIGIN !== process.env.SIMPHONY_SANDBOX_ORIGIN
    || env.SIMPHONY_SANDBOX_CONFIRMED !== 'true') fail('simphony_local_env_changed')

  const value = JSON.stringify(state)
  if (value.includes("'")) fail('simphony_acceptance_state_invalid')
  const line = `${stateKey}='${value}'`
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const assignment = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${stateKey}[ \\t]*=[^\\r\\n]*`, 'm')
  const next = previous === undefined
    ? content + (content && !content.endsWith('\n') ? newline : '') + line + newline
    : content.replace(assignment, () => line)
  local.replace(content, next)
  return value
}

async function findFixture(adapter, name, currency) {
  let cursor
  for (let page = 0; page < 5; page++) {
    const catalog = await adapter.listCatalog(cursor)
    const item = catalog.items.find(item => (!name || item.name === name) && item.currency === currency
      && item.priceMinor > 0 && Number.isSafeInteger(item.priceMinor * 2))
    if (item) return item
    if (!catalog.cursor) break
    cursor = catalog.cursor
  }
  return null
}

try {
  if ((args.length && !apply) || process.env.NODE_ENV === 'production') fail('simphony_acceptance_configuration')
  local = createLocalAcceptanceEnv(envFile)
  stage = 'lock'
  acquireLock()
  stage = 'configuration'
  const { env } = readLocal()
  const locationId = env.SIMPHONY_SANDBOX_LOCATION_ID
  const token = env.SIMPHONY_SANDBOX_CREDENTIAL_JSON
  if (env.NODE_ENV === 'production' || env.POS_SANDBOX_ENABLED !== 'true'
    || !locationId || !locationPattern.test(locationId) || !token) fail('simphony_acceptance_configuration')
  process.env.SIMPHONY_SANDBOX_ORIGIN = env.SIMPHONY_SANDBOX_ORIGIN ?? ''
  process.env.SIMPHONY_SANDBOX_CONFIRMED = env.SIMPHONY_SANDBOX_CONFIRMED ?? 'false'
  let config
  try { config = JSON.parse(token) } catch { fail('simphony_acceptance_configuration') }
  if (!config || typeof config !== 'object') fail('simphony_acceptance_configuration')
  const scope = { ...config }
  delete scope.idToken
  const scopeHash = createHash('sha256').update(JSON.stringify({ scope, origin: process.env.SIMPHONY_SANDBOX_ORIGIN })).digest('hex')
  const previous = env[stateKey]
  const state = parseState(previous, locationId, scopeHash)
  const explicitId = env[orderIdKey]
  if (explicitId !== undefined && (!state || !providerOrderId.test(explicitId) || (state.externalId && state.externalId !== explicitId))) {
    fail('simphony_acceptance_state_invalid')
  }
  const externalId = state?.externalId ?? explicitId
  if (state && !externalId) {
    stage = 'reconciliation'
    fail('simphony_manual_reconciliation_required')
  }
  const simphonyModule = await import('../src/lib/pos/simphony.ts')
  const SimphonySandboxAdapter = simphonyModule.SimphonySandboxAdapter ?? simphonyModule.default?.SimphonySandboxAdapter
  const adapter = new SimphonySandboxAdapter(token, locationId)

  if (state) {
    stage = 'reconciliation'
    await adapter.reconcileOrder(externalId, state.payload)
    result.stages.orderReadbackVerified = true
  } else {
    stage = 'location'
    const connection = await adapter.verifyConnection()
    result.stages.locationVerified = true
    stage = 'catalog'
    const item = await findFixture(adapter, env.SIMPHONY_SANDBOX_FIXTURE_NAME, connection.currency)
    result.stages.catalogReadable = true
    result.stages.fixtureAvailable = Boolean(item)
    if (apply) {
      if (!item) fail('simphony_sandbox_fixture_unavailable')
      const reference = randomUUID()
      const payload = {
        idempotencyKey: `xprout-sandbox-${reference}`,
        reference,
        totalMinor: item.priceMinor * 2,
        currency: item.currency,
        items: [{ variationId: item.id, version: item.version, quantity: 2 }],
      }
      const attempt = { attempted: true, locationId, scopeHash, payload }
      stage = 'persist_attempt'
      const persisted = saveState(attempt, undefined, locationId, token)
      result.stages.attemptPersisted = true
      stage = 'order'
      const order = await adapter.createOrder(payload)
      result.stages.orderReadbackVerified = true
      stage = 'persist_order'
      saveState({ ...attempt, externalId: order.externalId }, persisted, locationId, token)
      result.stages.orderIdPersisted = true
    }
  }
  result.apiAcceptance = result.stages.orderReadbackVerified ? 'passed' : 'read-only'
} catch (error) {
  result.apiAcceptance = 'failed'
  result.failedStage = stage
  result.errorCode = /^(?:simphony|local_env)_[a-z_]{1,50}$/.test(error?.code ?? '') ? error.code : 'simphony_acceptance_failed'
  process.exitCode = 1
} finally {
  if (lockOwner) {
    try {
      if (fs.readFileSync(lockFile, 'utf8') !== lockOwner) fail('simphony_acceptance_lock_changed')
      fs.unlinkSync(lockFile)
    } catch {
      result.apiAcceptance = 'failed'
      result.failedStage = 'lock'
      result.errorCode = 'simphony_acceptance_lock_release_failed'
      process.exitCode = 1
    }
  }
}
console.log(JSON.stringify(result, null, 2))
