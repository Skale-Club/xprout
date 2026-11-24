import { ownedAdminTransaction } from '../data/admin-menus-runtime'
import { adminMenusOwned } from '../data/admin-menus'
import { ownedAuthSelected } from '../auth/owned-principal'
import { claimPosJob, disconnectPos, enqueuePosOrder, mapPosProduct, posProductOptions, readPosConnection, readPosOverview, refreshPosJob, savePosConnection, setPosAccess, settlePosJob, sandboxPaymentFacts, recordPosSandboxPayment, submittedPosJob, pendingPosWork, refreshPosCredentials } from '../data/pos'
import { SquareSandboxAdapter } from './square'
import { requirePosSandbox, sealPosToken } from './security'
import { PosError, type PosActor, type PosProvider } from './types'
import { readPosGrant } from './oauth-runtime'
import { refreshSquareSandboxToken } from './square-oauth'

function requireOwned() {
  if (!ownedAuthSelected() || !adminMenusOwned()) throw new PosError(503, 'native_authority_required', 'POS setup requires the native administrator environment')
}
export function sandboxAvailable() {
  return process.env.POS_SANDBOX_ENABLED === 'true' && process.env.NODE_ENV !== 'production'
}
const overview = async (actor: PosActor) => {
  requireOwned()
  const result = await ownedAdminTransaction(false, query => readPosOverview(query, actor, sandboxAvailable()))
  return { ...result, squareOAuthConfigured: !!process.env.SQUARE_SANDBOX_APPLICATION_ID && !!process.env.SQUARE_SANDBOX_APPLICATION_SECRET && !!process.env.POS_SANDBOX_PUBLIC_URL }
}
export const readPos = overview
export async function changePosAccess(actor: PosActor, providers: PosProvider[]) {
  requireOwned(); requirePosSandbox(); await ownedAdminTransaction(true, query => setPosAccess(query, actor, providers)); return overview(actor)
}
function requireSquare(provider: PosProvider) {
  if (provider !== 'square') throw new PosError(409, 'connector_pending', 'This provider is awaiting its connector and provider acceptance; follow the setup guide')
}
async function square(actor: PosActor, provider: PosProvider) {
  requireOwned(); requirePosSandbox(); requireSquare(provider)
  const connection = await ownedAdminTransaction(false, query => readPosConnection(query, actor, provider))
  return { connection, adapter: new SquareSandboxAdapter(await squareAccessToken(actor, connection), connection.locationId) }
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
  requireOwned(); requirePosSandbox(); requireSquare(provider)
  // Permission check before decrypting, accepting credentials or reaching Square.
  const before = await overview(actor)
  if (!before.allowedProviders.includes(provider)) throw new PosError(403, 'provider_disabled', 'Your administrator has not enabled this POS')
  const ciphertext = sealPosToken(accessToken, actor.tenantId, provider)
  const verified = await new SquareSandboxAdapter(accessToken, locationId).verifyConnection()
  if (!['USD','CAD','GBP','EUR','AUD','BRL'].includes(verified.currency)) throw new PosError(422, 'unsupported_currency', 'This connector has not been validated for the location currency')
  await ownedAdminTransaction(true, query => savePosConnection(query, actor, provider, { ...verified, ciphertext }))
  return overview(actor)
}
export async function stopPos(actor: PosActor, provider: PosProvider) {
  requireOwned(); requirePosSandbox(); await ownedAdminTransaction(true, query => disconnectPos(query, actor, provider)); return overview(actor)
}
export async function catalogPos(actor: PosActor, provider: PosProvider, cursor?: string) {
  const { adapter } = await square(actor, provider)
  return adapter.listCatalog(cursor)
}
export async function productOptionsPos(actor: PosActor) {
  requireOwned(); return ownedAdminTransaction(false, query => posProductOptions(query, actor))
}
export async function mapProductPos(actor: PosActor, provider: PosProvider, productId: string, variationId: string, cursor?: string) {
  const { adapter, connection } = await square(actor, provider)
  const catalog = await adapter.listCatalog(cursor), item = catalog.items.find(item => item.id === variationId)
  if (!item) throw new PosError(422, 'catalog_item_unavailable', 'Reload this catalog page and choose an available item')
  await ownedAdminTransaction(true, query => mapPosProduct(query, actor, provider, productId, item, connection.revision))
  return productOptionsPos(actor)
}
export async function queueOrderPos(actor: PosActor, orderId: string) {
  requireOwned(); requirePosSandbox()
  await ownedAdminTransaction(true, query => enqueuePosOrder(query, actor, orderId))
  return overview(actor)
}
export async function sendOrderPos(actor: PosActor, jobId: string) {
  requireOwned(); requirePosSandbox()
  const claim = await ownedAdminTransaction(true, query => claimPosJob(query, actor, jobId))
  if ('blocked' in claim) throw claim.error
  if ('submitted' in claim) return overview(actor)
  try {
    const adapter = new SquareSandboxAdapter(await squareAccessToken(actor, claim.connection), claim.connection.locationId)
    const result = await adapter.createOrder(claim.payload)
    await ownedAdminTransaction(true, query => settlePosJob(query, actor.tenantId, jobId, claim.leaseToken, result))
  } catch (error) {
    const code = error instanceof PosError ? error.code : 'delivery_unavailable'
    await ownedAdminTransaction(true, query => settlePosJob(query, actor.tenantId, jobId, claim.leaseToken, { errorCode: code })).catch(() => {})
    throw error instanceof PosError ? error : new PosError(503, code, 'POS delivery is unavailable; retry with the same delivery')
  }
  return overview(actor)
}
export async function payTestOrderPos(actor: PosActor, jobId: string) {
  requireOwned(); requirePosSandbox()
  const facts = await ownedAdminTransaction(false, query => sandboxPaymentFacts(query, actor, jobId))
  const adapter = new SquareSandboxAdapter(await squareAccessToken(actor, facts.connection), facts.connection.locationId)
  // This records a synthetic EXTERNAL tender only in Square Sandbox. It neither
  // charges a card nor changes the Xprout order's payment evidence or status.
  const payment = await adapter.recordSandboxPayment(facts.externalId, facts.reference, jobId, facts.amountMinor, facts.currency)
  await ownedAdminTransaction(true, query => recordPosSandboxPayment(query, actor, jobId, facts.connection.revision, payment.externalId))
  return statusOrderPos(actor, jobId)
}
export async function statusOrderPos(actor: PosActor, jobId: string) {
  const { adapter, connection } = await square(actor, 'square')
  const job = await ownedAdminTransaction(false, query => submittedPosJob(query, actor, jobId))
  const result = await adapter.getOrder(job.externalId, job.reference)
  await ownedAdminTransaction(true, query => refreshPosJob(query, actor, jobId, result, connection.revision))
  return overview(actor)
}
/** Bounded post-commit delivery; the workbench retains explicit recovery controls. */
export async function flushPosSandbox(tenantId: string) {
  requireOwned(); requirePosSandbox()
  const work = await ownedAdminTransaction(false, query => pendingPosWork(query, tenantId))
  if (!work) return
  for (const jobId of work.jobs) { try { await sendOrderPos(work.actor, jobId) } catch { /* The durable row records delivery failure for the next recovery. */ } }
}
