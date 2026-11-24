/** Clover Platform API acceptance against the fixed Sandbox origin.
 * node --import tsx scripts/pos-clover-sandbox-check.mjs [--apply]
 */
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const envFile = fileURLToPath(new URL('../.env.local', import.meta.url))
const lockFile = fileURLToPath(new URL('../.env.clover-sandbox-check.lock', import.meta.url))
const stateKey = 'CLOVER_SANDBOX_ACCEPTANCE_STATE'
const orderIdKey = 'CLOVER_SANDBOX_ACCEPTANCE_ORDER_ID'
const providerId = /^[A-Z0-9]{13}$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const args = process.argv.slice(2)
const apply = args.length === 1 && args[0] === '--apply'
const result = { environment: 'sandbox', mode: apply ? 'synthetic-write-test' : 'read-only', stages: {}, productionReady: false }
let stage = 'configuration'
let lockOwner

function fail(code) {
  throw Object.assign(new Error('Clover Sandbox acceptance check stopped.'), { code })
}

function readLocal() {
  if (!fs.lstatSync(envFile).isFile()) fail('clover_local_env_required')
  const content = fs.readFileSync(envFile, 'utf8')
  const env = dotenv.parse(content)
  for (const key of [stateKey, orderIdKey]) {
    const count = [...content.matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=`, 'gm'))].length
    if (count > 1 || (count === 1 && env[key] === undefined)) fail('clover_acceptance_state_invalid')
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
    if (error.code === 'EEXIST') fail('clover_acceptance_locked')
    throw error
  }
}

function parseState(raw, merchantId) {
  if (raw === undefined) return null
  let state
  try {
    state = JSON.parse(raw)
  } catch {
    fail('clover_acceptance_state_invalid')
  }
  const { payload } = state ?? {}
  const [line] = Array.isArray(payload?.items) ? payload.items : []
  if (state?.attempted !== true || state.merchantId !== merchantId
    || typeof payload?.reference !== 'string' || !uuid.test(payload.reference)
    || payload.idempotencyKey !== `xprout-sandbox-${payload.reference}`
    || !['USD', 'CAD'].includes(payload.currency) || !Number.isSafeInteger(payload.totalMinor)
    || payload.totalMinor <= 0 || payload.totalMinor % 2 !== 0 || payload.items?.length !== 1
    || typeof line?.variationId !== 'string' || !providerId.test(line.variationId)
    || line.quantity !== 2 || !Number.isSafeInteger(line.version) || line.version <= 0
    || (state.externalId !== undefined && (typeof state.externalId !== 'string' || !providerId.test(state.externalId)))) {
    fail('clover_acceptance_state_invalid')
  }
  return state
}

function saveState(state, previous, merchantId, token) {
  // Start from the current file so edits made while using the API are preserved.
  const { content, env } = readLocal()
  if (env[stateKey] !== previous || env[orderIdKey] !== undefined
    || env.CLOVER_SANDBOX_MERCHANT_ID !== merchantId || env.CLOVER_SANDBOX_ACCESS_TOKEN !== token
    || env.NODE_ENV === 'production' || env.POS_SANDBOX_ENABLED !== 'true') fail('clover_local_env_changed')

  const value = JSON.stringify(state)
  if (value.includes("'")) fail('clover_acceptance_state_invalid')
  const line = `${stateKey}='${value}'`
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const assignment = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${stateKey}[ \\t]*=[^\\r\\n]*`, 'm')
  const next = previous === undefined
    ? content + (content && !content.endsWith('\n') ? newline : '') + line + newline
    : content.replace(assignment, () => line)
  const temp = `${envFile}.clover-sandbox-check.${lockOwner}.tmp`
  const fd = fs.openSync(temp, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, next, 'utf8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    if (fs.readFileSync(envFile, 'utf8') !== content) fail('clover_local_env_changed')
    fs.renameSync(temp, envFile)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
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
  if ((args.length && !apply) || process.env.NODE_ENV === 'production') fail('clover_acceptance_configuration')
  stage = 'lock'
  acquireLock()
  stage = 'configuration'
  const { env } = readLocal()
  const merchantId = env.CLOVER_SANDBOX_MERCHANT_ID
  const token = env.CLOVER_SANDBOX_ACCESS_TOKEN
  if (env.NODE_ENV === 'production' || env.POS_SANDBOX_ENABLED !== 'true'
    || !merchantId || !providerId.test(merchantId) || !token) fail('clover_acceptance_configuration')
  const previous = env[stateKey]
  const state = parseState(previous, merchantId)
  const explicitId = env[orderIdKey]
  if (explicitId !== undefined && (!state || !providerId.test(explicitId) || (state.externalId && state.externalId !== explicitId))) {
    fail('clover_acceptance_state_invalid')
  }
  const externalId = state?.externalId ?? explicitId
  if (state && !externalId) {
    stage = 'reconciliation'
    fail('clover_manual_reconciliation_required')
  }
  const cloverModule = await import('../src/lib/pos/clover.ts')
  const CloverSandboxAdapter = cloverModule.CloverSandboxAdapter ?? cloverModule.default?.CloverSandboxAdapter
  const adapter = new CloverSandboxAdapter(token, merchantId)

  if (state) {
    stage = 'reconciliation'
    await adapter.reconcileOrder(externalId, state.payload)
    result.stages.orderReadbackVerified = true
  } else {
    stage = 'merchant'
    const connection = await adapter.verifyConnection()
    result.stages.merchantVerified = true
    stage = 'catalog'
    const item = await findFixture(adapter, env.CLOVER_SANDBOX_FIXTURE_NAME, connection.currency)
    result.stages.catalogReadable = true
    result.stages.fixtureAvailable = Boolean(item)
    if (apply) {
      if (!item) fail('clover_sandbox_fixture_unavailable')
      const reference = randomUUID()
      const payload = {
        idempotencyKey: `xprout-sandbox-${reference}`,
        reference,
        totalMinor: item.priceMinor * 2,
        currency: item.currency,
        items: [{ variationId: item.id, version: item.version, quantity: 2 }],
      }
      const attempt = { attempted: true, merchantId, payload }
      stage = 'persist_attempt'
      const persisted = saveState(attempt, undefined, merchantId, token)
      result.stages.attemptPersisted = true
      stage = 'order'
      const order = await adapter.createOrder(payload)
      result.stages.orderReadbackVerified = true
      stage = 'persist_order'
      saveState({ ...attempt, externalId: order.externalId }, persisted, merchantId, token)
      result.stages.orderIdPersisted = true
    }
  }
  result.apiAcceptance = result.stages.orderReadbackVerified ? 'passed' : 'read-only'
} catch (error) {
  result.apiAcceptance = 'failed'
  result.failedStage = stage
  result.errorCode = /^clover_[a-z_]{1,50}$/.test(error?.code ?? '') ? error.code : 'clover_acceptance_failed'
  process.exitCode = 1
} finally {
  if (lockOwner) {
    try {
      if (fs.readFileSync(lockFile, 'utf8') !== lockOwner) fail('clover_acceptance_lock_changed')
      fs.unlinkSync(lockFile)
    } catch {
      result.apiAcceptance = 'failed'
      result.failedStage = 'lock'
      result.errorCode = 'clover_acceptance_lock_release_failed'
      process.exitCode = 1
    }
  }
}
console.log(JSON.stringify(result, null, 2))
