import { createClient } from '@/lib/supabase/server'
import { ownedAuthSelected } from '@/lib/auth/owned-principal'
import { getOwnedCustomer, resolveOwnedCustomerForSlug } from '@/lib/auth/owned-customer-runtime'
import { AdminMenuError } from '@/lib/data/admin-menus'

/**
 * The E.164 phone (+digits) of the guest signed in on this request, or null.
 * Only a phone confirmed by an SMS code ever appears here: the owned identity
 * keeps `phoneE164` for phone bindings only, and Supabase Auth sets `user.phone`
 * only after the OTP is verified. Read per request, never cached across guests.
 */
export async function getVerifiedGuestPhone(tenantId?: string): Promise<string | null> {
  let raw: string | null | undefined
  if (ownedAuthSelected()) raw = (await getOwnedCustomer(tenantId))?.phoneE164
  else {
    const client = await createClient()
    const { data: { user } } = await client.auth.getUser()
    raw = user?.phone
  }
  const digits = typeof raw === 'string' ? raw.replace(/\D/g, '') : ''
  return digits ? `+${digits}` : null
}

export async function getVerifiedChatGuest(slug: string): Promise<{ phone: string | null; reviewTenantId?: string }> {
  if (!ownedAuthSelected()) return { phone: await getVerifiedGuestPhone().catch(() => null) }
  const scope = await resolveOwnedCustomerForSlug(slug).catch(() => null)
  if (scope?.outOfScope) throw new AdminMenuError(403, 'Review access is limited to the sample restaurant.')
  return { phone: scope?.customer?.phoneE164 ?? null, reviewTenantId: scope?.customer?.reviewTenantId }
}
