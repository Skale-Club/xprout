import { ownedAdminTransaction } from '../data/admin-menus-runtime'
import { adminMenusOwned } from '../data/admin-menus'
import { ownedAuthSelected } from '../auth/owned-principal'
import { claimPosJob, disconnectPos, enqueuePosOrder, mapPosProduct, posProductOptions, posJobProvider, posReconciliationFacts, completePosReconciliation, readPosConnection, readPosOverview, refreshPosJob, savePosConnection, setPosAccess, settlePosJob, sandboxPaymentFacts, recordPosSandboxPayment, submittedPosJob, pendingPosWork, refreshPosCredentials } from '../data/pos'
import { SquareSandboxAdapter } from './square'
import { ToastSandboxAdapter } from './toast'
import { CloverSandboxAdapter } from './clover'
import { SimphonySandboxAdapter } from './simphony'
import { ParSandboxAdapter } from './par'
import { openPosToken, requirePosSandbox, sealPosToken } from './security'
import { POS_SANDBOX_ORDER_PROVIDERS, POS_SINGLE_ATTEMPT_PROVIDERS, PosError, type PosActor, type PosProvider, type PosSandboxAdapter } from './types'
import { readPosGrant } from './oauth-runtime'
import { refreshSquareSandboxToken } from './square-oauth'
import { cloverAccessToken, cloverOAuthConfigured } from './clover-oauth-runtime'

function requireOwned() {
  if (!ownedAuthSelected() || !adminMenusOwned()) throw new PosError(503, 'native_authority_required', 'POS setup requires the native administrator environment')
}
export function sandboxAvailable() {
  return process.env.POS_SANDBOX_ENABLED === 'true' && process.env.NODE_ENV !== 'production'
}
const overview = async (actor: PosActor) => {
  requireOwned()
  const result = await ownedAdminTransaction(false, query => readPosOverview(query, actor, sandboxAvailable()))
  return { ...result, squareOAuthConfigured: !!process.env.SQUARE_SANDBOX_APPLICATION_ID && !!process.env.SQUARE_SANDBOX_APPLICATION_SECRET && !!process.env.POS_SANDBOX_PUBLIC_URL,
    cloverOAuthConfigured: cloverOAuthConfigured() }
}
export const readPos = overview
export async function changePosAccess(actor: PosActor, providers: PosProvider[]) {
  requireOwned(); requirePosSandbox(); await ownedAdminTransaction(true, query => setPosAccess(query, actor, providers)); return overview(actor)
}
function requireConnector(provider: PosProvider) {
  if (!POS_SANDBOX_ORDER_PROVIDERS.includes(provider)) throw new PosError(409, 'connector_pending', 'This provider is awaiting its connector and provider acceptance; follow the setup guide')
}
function createAdapter(provider: PosProvider, credential: string, locationId: string): PosSandboxAdapter {
  requireConnector(provider)
  if (provider === 'toast') return new ToastSandboxAdapter(credential, locationId)
  if (provider === 'square') return new SquareSandboxAdapter(credential, locationId)
  if (provider === 'clover') return new CloverSandboxAdapter(credential, locationId)
  if (provider === 'simphony') return new SimphonySandboxAdapter(credential, locationId)
  if (provider === 'par') return new ParSandboxAdapter(credential, locationId)
  throw new PosError(409, 'connector_pending', 'This provider does not have an executable adapter')
}
async function connectedAdapter(actor: PosActor, provider: PosProvider) {
  requireOwned(); requirePosSandbox(); requireConnector(provider)
  const connection = await ownedAdminTransaction(false, query => readPosConnection(query, actor, provider))
  return { connection, adapter: createAdapter(provider, await connectionCredential(actor, connection), connection.locationId) }
}
async function connectionCredential(actor: PosActor, connection: { provider: PosProvider; ciphertext: string; revision: number; merchantId: string }) {
  if (connection.provider === 'clover') return cloverAccessToken(actor, connection)
  return connection.provider === 'square' ? squareAccessToken(actor, connection) : openPosToken(connection.ciphertext, actor.tenantId, connection.provider)
}
async function squareAccessToken(actor: PosActor, connection: { ciphertext: string; revision: number; merchantId: string }) {
  const grant = readPosGrant(connection.ciphertext, actor.tenantId)
  if (typeof grant === 'string') return grant
  if (new Date(grant.expiresAt).getTime() > Date.now() + 60_000) return grant.accessToken
  const applicationId = process.env.SQUARE_SANDBOX_APPLICATION_ID, applicationSecret = process.env.SQUARE_SANDBOX_APPLICATION_SECRET
  if (!applicationId || !applicationSecret) throw new PosError(503, 'oauth_unconfigured', 'Reconnect Square after the platform application is configured')
  const refreshed = await refreshSquareSandboxToken({ applicationId, applicationSecret, refreshToken: grant.refreshToken })
  if (refreshed.merchantId !== connection.merchantId) throw new PosError(403, 'merchant_mismatch', 'Square authorization returned a different merchant')
  const ciphertext = sealPosToken(JSON.stringify(refreshed), actor.tenantId, 'square')
  await ownedAdminTransaction(true, query => refreshPosCredentials(query, actor, connection.revision, connection.ciphertext, ciphertext))
  return refreshed.accessToken
}
export async function connectPos(actor: PosActor, provider: PosProvider, accessToken: string, locationId: string) {
  requireOwned(); requirePosSandbox(); requireConnector(provider)
  // Permission check before decrypting, accepting credentials or reaching the provider.
  const before = await overview(actor)
  if (!before.allowedProviders.includes(provider)) throw new PosError(403, 'provider_disabled', 'Your administrator has not enabled this POS')
  const ciphertext = sealPosToken(accessToken, actor.tenantId, provider)
  const verified = await createAdapter(provider, accessToken, locationId).verifyConnection()
  if (!['USD','CAD','GBP','EUR','AUD','BRL'].includes(verified.currency)) throw new PosError(422, 'unsupported_currency', 'This connector has not been validated for the location currency')
  await ownedAdminTransaction(true, query => savePosConnection(query, actor, provider, { ...verified, ciphertext }))
  return overview(actor)
}
export async function stopPos(actor: PosActor, provider: PosProvider) {
  requireOwned(); requirePosSandbox(); await ownedAdminTransaction(true, query => disconnectPos(query, actor, provider)); return overview(actor)
}
export async function catalogPos(actor: PosActor, provider: PosProvider, cursor?: string) {
  const { adapter } = await connectedAdapter(actor, provider)
  return adapter.listCatalog(cursor)
}
export async function productOptionsPos(actor: PosActor, provider: PosProvider = 'square') {
  requireOwned(); return ownedAdminTransaction(false, query => posProductOptions(query, actor, provider))
}
export async function mapProductPos(actor: PosActor, provider: PosProvider, productId: string, variationId: string, cursor?: string) {
  const { adapter, connection } = await connectedAdapter(actor, provider)
  const catalog = await adapter.listCatalog(cursor), item = catalog.items.find(item => item.id === variationId)
  if (!item) throw new PosError(422, 'catalog_item_unavailable', 'Reload this catalog page and choose an available item')
  await ownedAdminTransaction(true, query => mapPosProduct(query, actor, provider, productId, item, connection.revision))
  return productOptionsPos(actor, provider)
}
export async function queueOrderPos(actor: PosActor, orderId: string, provider: PosProvider = 'square') {
  requireOwned(); requirePosSandbox()
  requireConnector(provider)
  await ownedAdminTransaction(true, query => enqueuePosOrder(query, actor, orderId, provider))
  return overview(actor)
}
export async function sendOrderPos(actor: PosActor, jobId: string) {
  requireOwned(); requirePosSandbox()
  const provider = await ownedAdminTransaction(false, query => posJobProvider(query, actor, jobId))
  requireConnector(provider)
  const claim = await ownedAdminTransaction(true, query => claimPosJob(query, actor, jobId, provider))
  if ('blocked' in claim) throw claim.error
  if ('submitted' in claim) return overview(actor)
  try {
    const adapter = createAdapter(provider, await connectionCredential(actor, claim.connection), claim.connection.locationId)
    const result = await adapter.createOrder(claim.payload)
    if ((claim.payload.totalMinor !== undefined && result.totalMinor !== claim.payload.totalMinor)
      || (claim.payload.currency !== undefined && result.currency !== claim.payload.currency)) {
      throw new PosError(409, 'provider_total_mismatch', 'The POS receipt does not match the frozen Xprout order total')
    }
    await ownedAdminTransaction(true, query => settlePosJob(query, actor.tenantId, jobId, claim.leaseToken, result))
  } catch (error) {
    const code = error instanceof PosError ? error.code : 'delivery_unavailable'
    await ownedAdminTransaction(true, query => settlePosJob(query, actor.tenantId, jobId, claim.leaseToken, { errorCode: code, ...(POS_SINGLE_ATTEMPT_PROVIDERS.includes(provider) && { blocked: true }) })).catch(() => {})
    throw error instanceof PosError ? error : new PosError(503, code, POS_SINGLE_ATTEMPT_PROVIDERS.includes(provider) ? 'POS delivery is uncertain; verify the existing remote order' : 'POS delivery is unavailable; retry with the same delivery')
  }
  return overview(actor)
}
export async function reconcileOrderPos(actor: PosActor, jobId: string, externalId: string) {
  requireOwned(); requirePosSandbox()
  const provider = await ownedAdminTransaction(false, query => posJobProvider(query, actor, jobId))
  if (!POS_SINGLE_ATTEMPT_PROVIDERS.includes(provider)) throw new PosError(409, 'reconciliation_unavailable', 'Use this action for an uncertain single-attempt delivery')
  const facts = await ownedAdminTransaction(false, query => posReconciliationFacts(query, actor, jobId, false, provider))
  const adapter = createAdapter(provider, await connectionCredential(actor, facts.connection), facts.connection.locationId)
  if (!adapter.reconcileOrder) throw new PosError(409, 'reconciliation_unavailable', 'This connector cannot verify an uncertain delivery')
  const result = await adapter.reconcileOrder(externalId, facts.payload)
  await ownedAdminTransaction(true, query => completePosReconciliation(query, actor, jobId, facts.connection.revision, result, provider))
  return overview(actor)
}
export async function payTestOrderPos(actor: PosActor, jobId: string) {
  requireOwned(); requirePosSandbox()
  const provider = await ownedAdminTransaction(false, query => posJobProvider(query, actor, jobId))
  const facts = await ownedAdminTransaction(false, query => sandboxPaymentFacts(query, actor, jobId, provider))
  const adapter = createAdapter(provider, await connectionCredential(actor, facts.connection), facts.connection.locationId)
  if (!adapter.recordSandboxPayment) throw new PosError(409, 'payment_not_supported', 'This connector has not passed the synthetic payment flow')
  // This records a synthetic EXTERNAL tender only in Square Sandbox. It neither
  // charges a card nor changes the Xprout order's payment evidence or status.
  const payment = await adapter.recordSandboxPayment(facts.externalId, facts.reference, jobId, facts.amountMinor, facts.currency)
  await ownedAdminTransaction(true, query => recordPosSandboxPayment(query, actor, jobId, facts.connection.revision, payment.externalId, provider))
  return statusOrderPos(actor, jobId)
}
export async function statusOrderPos(actor: PosActor, jobId: string) {
  requireOwned(); requirePosSandbox()
  const provider = await ownedAdminTransaction(false, query => posJobProvider(query, actor, jobId))
  const { adapter, connection } = await connectedAdapter(actor, provider)
  const job = await ownedAdminTransaction(false, query => submittedPosJob(query, actor, jobId, provider))
  const result = await adapter.getOrder(job.externalId, job.reference)
  await ownedAdminTransaction(true, query => refreshPosJob(query, actor, jobId, result, connection.revision, provider))
  return overview(actor)
}
/** Bounded post-commit delivery; the workbench retains explicit recovery controls. */
export async function flushPosSandbox(tenantId: string) {
  requireOwned(); requirePosSandbox()
  const work = await ownedAdminTransaction(false, query => pendingPosWork(query, tenantId))
  if (!work) return
  for (const jobId of work.jobs) { try { await sendOrderPos(work.actor, jobId) } catch { /* The durable row records delivery failure for the next recovery. */ } }
}
