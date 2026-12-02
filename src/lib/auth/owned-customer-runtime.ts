import { cache } from 'react'
import { headers } from 'next/headers'
import { getIdentityServices } from './identity-services'
import { getOwnedPrincipal } from './owned-principal-runtime'
import { OwnedAuthenticationUnavailable, ownedAuthSelected, ownedSessionToken } from './owned-principal'
import { readOwnedCustomer } from './owned-customer'
import { isPlayReviewGuestUserId } from './play-review-config'

export const getOwnedCustomer = cache(async (targetTenantId?: string) => {
  if (!ownedAuthSelected()) return null
  try {
    const principal = await getOwnedPrincipal()
    if (!principal) return null
    const { config,pool,customerAccount } = getIdentityServices(), current = await headers()
    const token = ownedSessionToken(current.get('cookie'),new URL(config.origin).protocol === 'https:')
    return readOwnedCustomer(principal,token,(text,values) => pool.query(text,values),customerAccount,targetTenantId)
  } catch { throw new OwnedAuthenticationUnavailable() }
})

export async function getOwnedCustomerForSlug(slug: string) {
  const principal = await getOwnedPrincipal()
  if (!principal || !isPlayReviewGuestUserId(principal.userId)) return getOwnedCustomer()
  if (principal.tenant?.slug !== slug || !principal.tenantId) return null
  // Callers also compare the resolved restaurant UUID before performing effects.
  return getOwnedCustomer(principal.tenantId)
}
