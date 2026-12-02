import { getOwnedPrincipal } from '../auth/owned-principal-runtime'
import { ownedSessionToken, OwnedAuthenticationUnavailable } from '../auth/owned-principal'
import { isPlayReviewUserId } from '../auth/play-review-config'
import { isPlayReviewTenantId } from './review-policy'

/** Check the native authority only for requests carrying a possible native session. */
export async function playReviewMutationTenant(request: Request): Promise<string | null> {
  if (!process.env.PLAY_REVIEW_AUTH_USER_ID && !process.env.PLAY_REVIEW_GUEST_AUTH_USER_ID) return null
  const cookie = request.headers.get('cookie')
  if (!ownedSessionToken(cookie, true) && !ownedSessionToken(cookie, false)) return null
  const principal = await getOwnedPrincipal()
  if (!principal || !isPlayReviewUserId(principal.userId)) return null
  if (!principal.tenantId || !isPlayReviewTenantId(principal.tenantId)) throw new OwnedAuthenticationUnavailable()
  return principal.tenantId
}

export async function allowsPlayReviewMutation(request: Request, tenantId: string): Promise<boolean> {
  const scope = await playReviewMutationTenant(request)
  return scope === null || tenantId.toLowerCase() === scope
}
