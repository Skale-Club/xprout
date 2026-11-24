import { ownedAdminTransaction } from '../data/admin-menus-runtime'
import { claimCloverOAuthAttempt, createCloverOAuthAttempt, failCloverOAuthAttempt, finishCloverOAuthAttempt, claimCloverCredentialRefresh, finishCloverCredentialRefresh } from '../data/pos-clover-oauth'
import { CloverSandboxAdapter } from './clover'
import { cloverSandboxAuthorizeUrl, cloverSandboxGrantSchema, exchangeCloverSandboxCode, refreshCloverSandboxToken, type CloverSandboxGrant } from './clover-oauth'
import { posSessionActor } from './oauth-runtime'
import { openPosToken, requirePosSandbox, sealPosToken, signCloverOAuthState, verifyCloverOAuthState } from './security'
import { PosError, type PosActor } from './types'

export function cloverOAuthConfig(env: Record<string, string | undefined> = process.env) {
  const applicationId = env.CLOVER_SANDBOX_APPLICATION_ID, applicationSecret = env.CLOVER_SANDBOX_APPLICATION_SECRET
  let base: URL
  try {
    base = new URL(env.CLOVER_SANDBOX_PUBLIC_URL ?? '')
    if (base.protocol !== 'https:' || base.pathname !== '/' || base.search || base.hash || base.username || base.password
      || !/^[A-Za-z0-9]{13}$/.test(applicationId ?? '') || !/^[\x21-\x7e]{1,2048}$/.test(applicationSecret ?? '')) throw new Error()
  } catch { throw new PosError(503, 'clover_oauth_unconfigured', 'The platform administrator must configure the Clover Sandbox application and HTTPS callback first') }
  return { applicationId: applicationId!, applicationSecret: applicationSecret!, redirectUri: `${base.origin}/api/admin/pos/clover/callback`, settingsUrl: `${base.origin}/settings/pos` }
}
export function cloverOAuthConfigured(env = process.env) {
  try { cloverOAuthConfig(env); return env.NODE_ENV !== 'production' } catch { return false }
}
export function readCloverGrant(ciphertext: string, tenantId: string): CloverSandboxGrant | string {
  const value = openPosToken(ciphertext, tenantId, 'clover')
  if (!value.startsWith('{')) return value // Explicit raw Sandbox-token path for authorized developers.
  try { return cloverSandboxGrantSchema.parse(JSON.parse(value)) }
  catch { throw new PosError(503, 'credentials_unavailable', 'Reconnect Clover Sandbox to continue') }
}
export async function cloverAccessToken(actor: PosActor, connection: { ciphertext: string; revision: number; merchantId: string }) {
  requirePosSandbox()
  const grant = readCloverGrant(connection.ciphertext, actor.tenantId)
  if (typeof grant === 'string') return grant
  if (grant.merchantId !== connection.merchantId) throw new PosError(403, 'merchant_mismatch', 'Clover authorization belongs to a different merchant')
  if (Date.parse(grant.expiresAt) > Date.now() + 60_000) return grant.accessToken
  const applicationId = process.env.CLOVER_SANDBOX_APPLICATION_ID
  if (!/^[A-Za-z0-9]{13}$/.test(applicationId ?? '') || Date.parse(grant.refreshExpiresAt) <= Date.now() + 60_000) throw new PosError(503, 'clover_reconnect_required', 'Reconnect Clover Sandbox to renew authorization')
  // Rotating refresh tokens are consumed once. An ambiguous outcome retains
  // the durable lease and requires reconnect, never a replay of the old token.
  const leaseToken = await ownedAdminTransaction(true, query => claimCloverCredentialRefresh(query, actor, connection.revision, connection.ciphertext))
  const refreshed = await refreshCloverSandboxToken({ applicationId: applicationId!, refreshToken: grant.refreshToken, merchantId: grant.merchantId })
  if (refreshed.merchantId !== connection.merchantId) throw new PosError(403, 'merchant_mismatch', 'Clover renewal returned a different merchant')
  const ciphertext = sealPosToken(JSON.stringify(refreshed), actor.tenantId, 'clover')
  await ownedAdminTransaction(true, query => finishCloverCredentialRefresh(query, actor, {
    revision: connection.revision, previousCiphertext: connection.ciphertext, leaseToken, merchantId: connection.merchantId, ciphertext,
  }))
  return refreshed.accessToken
}
export async function startCloverPosOAuth(request: Request) {
  const actor = await posSessionActor(request, true), config = cloverOAuthConfig()
  if (new URL(request.url).origin !== new URL(config.redirectUri).origin) throw new PosError(503, 'clover_callback_origin_mismatch', 'Open the configured HTTPS development site before connecting Clover')
  const state = signCloverOAuthState(actor)
  const url = cloverSandboxAuthorizeUrl(config.applicationId, config.redirectUri, state.encoded)
  await ownedAdminTransaction(true, query => createCloverOAuthAttempt(query, actor, state.value))
  return { url }
}
export async function completeCloverPosOAuth(request: Request) {
  requirePosSandbox()
  const config = cloverOAuthConfig(), currentUrl = new URL(request.url), params = currentUrl.searchParams
  if (currentUrl.origin !== new URL(config.redirectUri).origin) throw new PosError(400, 'invalid_callback', 'Clover returned to a different callback origin')
  for (const key of ['state', 'client_id', 'merchant_id', 'code', 'error']) {
    if (params.getAll(key).length > 1) throw new PosError(400, 'invalid_callback', 'Clover returned an ambiguous authorization callback')
  }
  if (params.has('error') && params.has('code')) throw new PosError(400, 'invalid_callback', 'Clover returned contradictory authorization results')
  const publicState = verifyCloverOAuthState(params.get('state') ?? ''), actor = await posSessionActor()
  const state = { ...actor, ...publicState }
  await ownedAdminTransaction(true, query => claimCloverOAuthAttempt(query, actor, state))
  try {
    if (params.has('error')) {
      await ownedAdminTransaction(true, query => failCloverOAuthAttempt(query, actor, state))
      return `${config.settingsUrl}?pos_provider=clover&pos_result=access_denied`
    }
    const merchantId = params.get('merchant_id') ?? '', code = params.get('code') ?? ''
    if (params.get('client_id') !== config.applicationId || !/^[A-Z0-9]{13}$/.test(merchantId)) throw new PosError(400, 'invalid_callback', 'Clover returned a different application or invalid merchant')
    const grant = await exchangeCloverSandboxCode({ ...config, merchantId, code })
    if (grant.merchantId !== merchantId) throw new PosError(403, 'merchant_mismatch', 'Clover authorization returned a different merchant')
    const verified = await new CloverSandboxAdapter(grant.accessToken, grant.merchantId).verifyConnection()
    if (verified.merchantId !== grant.merchantId || verified.locationId !== grant.merchantId) throw new PosError(403, 'merchant_mismatch', 'Clover verification returned a different merchant')
    const current = await posSessionActor()
    if (current.actorId !== actor.actorId || current.tenantId !== actor.tenantId || current.sessionHash !== actor.sessionHash) throw new PosError(403, 'session_changed', 'Your sign-in changed; connect Clover again')
    const ciphertext = sealPosToken(JSON.stringify(grant), actor.tenantId, 'clover')
    await ownedAdminTransaction(true, query => finishCloverOAuthAttempt(query, current, state, { ...verified, ciphertext }))
    return `${config.settingsUrl}?pos_provider=clover&pos_result=connected`
  } catch (error) {
    await ownedAdminTransaction(true, query => failCloverOAuthAttempt(query, actor, state)).catch(() => undefined)
    throw error
  }
}
