import { headers } from 'next/headers'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { getIdentityServices } from '../auth/identity-services'
import { ownedSessionToken } from '../auth/owned-principal'
import { ownedAdminTransaction } from '../data/admin-menus-runtime'
import { claimPosOAuthAttempt, createPosOAuthAttempt, finishPosOAuthLocation, pendingPosOAuthGrant, releasePosOAuthLocation, storePosOAuthGrant, type PosSessionActor } from '../data/pos-oauth'
import { posActor } from './http'
import { openPosToken, posNonceHash, requirePosSandbox, sealPosToken, signPosOAuthState, verifyPosOAuthState } from './security'
import { exchangeSquareSandboxCode, listSquareSandboxLocations, squareSandboxAuthorizeUrl } from './square-oauth'
import { SquareSandboxAdapter } from './square'
import { PosError } from './types'

const grantSchema = z.object({ accessToken: z.string().min(1).max(4096), refreshToken: z.string().min(1).max(4096), merchantId: z.string().min(1).max(192), expiresAt: z.string().datetime() })
export type PosGrant = z.infer<typeof grantSchema>
export function readPosGrant(ciphertext: string, tenantId: string): PosGrant | string {
  const clear = openPosToken(ciphertext, tenantId, 'square')
  if (!clear.startsWith('{')) return clear // The explicit Sandbox token path used by platform developers.
  try { return grantSchema.parse(JSON.parse(clear)) } catch { throw new PosError(503, 'credentials_unavailable', 'Reconnect Square to continue') }
}
export async function posSessionActor(request?: Request, write = false): Promise<PosSessionActor> {
  requirePosSandbox()
  const actor = await posActor(request, write), current = await headers(), { config, store } = getIdentityServices()
  const token = ownedSessionToken(current.get('cookie'), new URL(config.origin).protocol === 'https:')
  if (!token) throw new PosError(401, 'session_required', 'Sign in again to connect your POS')
  const session = await store.session(token)
  if (!session || session.userId !== actor.actorId) throw new PosError(403, 'session_changed', 'Connect your POS from the current browser session')
  return { ...actor, sessionHash: createHash('sha256').update(token).digest('hex') }
}
function oauthConfig() {
  const applicationId = process.env.SQUARE_SANDBOX_APPLICATION_ID, applicationSecret = process.env.SQUARE_SANDBOX_APPLICATION_SECRET
  const base = process.env.POS_SANDBOX_PUBLIC_URL
  if (!applicationId || !applicationSecret || !base) throw new PosError(503, 'oauth_unconfigured', 'The platform administrator must configure the Square Sandbox application first')
  let url: URL
  try { url = new URL(base); if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error() } catch { throw new PosError(503, 'oauth_unconfigured', 'Square Sandbox callback configuration is unavailable') }
  return { applicationId, applicationSecret, redirectUri: `${url.origin}/api/admin/pos/square/callback`, settingsUrl: `${url.origin}/settings/pos` }
}
export async function startPosOAuth(request: Request) {
  const actor = await posSessionActor(request, true), config = oauthConfig(), state = signPosOAuthState(actor)
  const url = squareSandboxAuthorizeUrl(config.applicationId, config.redirectUri, state.encoded)
  await ownedAdminTransaction(true, query => createPosOAuthAttempt(query, actor, state.value))
  return { url }
}
export async function completePosOAuth(request: Request) {
  requirePosSandbox(); const config = oauthConfig(), params = new URL(request.url).searchParams
  const state = verifyPosOAuthState(params.get('state') ?? ''), actor = await posSessionActor()
  await ownedAdminTransaction(true, query => claimPosOAuthAttempt(query, actor, state))
  if (params.has('error')) return `${config.settingsUrl}?pos_result=access_denied`
  const code = params.get('code')
  if (!code || code.length > 4096) throw new PosError(400, 'missing_code', 'Square did not return an authorization code; start again')
  const grant = await exchangeSquareSandboxCode({ ...config, code })
  const current = await posSessionActor()
  if (current.actorId !== actor.actorId || current.tenantId !== actor.tenantId || current.sessionHash !== actor.sessionHash) throw new PosError(403, 'session_changed', 'Your sign-in changed; connect Square again')
  const nonceHash = posNonceHash(state.nonce), ciphertext = sealPosToken(JSON.stringify(grant), actor.tenantId, 'square')
  await ownedAdminTransaction(true, query => storePosOAuthGrant(query, current, nonceHash, ciphertext))
  return `${config.settingsUrl}?pos_setup=${nonceHash}`
}
export async function posOAuthLocations(actor: PosSessionActor, nonceHash: string) {
  const ciphertext = await ownedAdminTransaction(false, query => pendingPosOAuthGrant(query, actor, nonceHash)), grant = readPosGrant(ciphertext, actor.tenantId)
  if (typeof grant === 'string') throw new PosError(400, 'invalid_grant', 'Restart Square authorization')
  return (await listSquareSandboxLocations(grant.accessToken)).filter(location => location.merchantId === grant.merchantId)
}
export async function choosePosOAuthLocation(actor: PosSessionActor, nonceHash: string, locationId: string) {
  const ciphertext = await ownedAdminTransaction(true, query => pendingPosOAuthGrant(query, actor, nonceHash, true))
  try {
    const grant = readPosGrant(ciphertext, actor.tenantId)
    if (typeof grant === 'string') throw new PosError(400, 'invalid_grant', 'Restart Square authorization')
    const verified = await new SquareSandboxAdapter(grant.accessToken, locationId).verifyConnection()
    if (verified.merchantId !== grant.merchantId) throw new PosError(403, 'merchant_mismatch', 'This location belongs to a different Square seller')
    if (!['USD','CAD','GBP','EUR','AUD','BRL'].includes(verified.currency)) throw new PosError(422, 'unsupported_currency', 'This connector has not been validated for the location currency')
    const current = await posSessionActor()
    if (current.actorId !== actor.actorId || current.tenantId !== actor.tenantId || current.sessionHash !== actor.sessionHash) throw new PosError(403, 'session_changed', 'Your sign-in changed; connect Square again')
    await ownedAdminTransaction(true, query => finishPosOAuthLocation(query, current, nonceHash, { ...verified, ciphertext }))
  } catch (error) {
    await ownedAdminTransaction(true, query => releasePosOAuthLocation(query, actor, nonceHash)).catch(() => {})
    throw error
  }
}
