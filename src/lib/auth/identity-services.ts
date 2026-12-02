import { sharedPoolForConfig } from '../data/shared-pool'
import { IdentityStore } from './identity-store'
import { identityRuntimeConfig } from './identity-runtime-config'
import { createGoogleAccountStatusReader } from './provider-account-status'
import { readGoogleRuntimeAdc } from './google-runtime-adc'
import { getGoogleX509AccessToken } from './google-x509-access-token'
import { createGoogleCustomerAccountReader } from './google-customer-account'
import { createGoogleAccountLookup } from './google-account-lookup'
import { readPlayReviewAuthConfig } from './play-review-config'

let services: ReturnType<typeof createServices> | undefined

function createServices() {
  if (process.env.GOOGLE_AUTH_ENABLED !== 'true') throw new Error('Identity provider is unavailable')
  const config = identityRuntimeConfig()
  // Shared by the existing identity pilot and the core principal/profile reads,
  // and — when the URLs match — by every other owned repository (shared-pool.ts).
  const pool = sharedPoolForConfig(config)
  const accessToken = async (signal: AbortSignal) => {
    const current = identityRuntimeConfig()
    if (current.web.projectId !== config.web.projectId || current.projectNumber !== config.projectNumber) throw new Error('Identity project changed')
    const credential = readGoogleRuntimeAdc({ application: 'xmartmenu', projectId: current.web.projectId,
      projectNumber: current.projectNumber, production: process.env.NODE_ENV === 'production' })
    return getGoogleX509AccessToken(credential, signal)
  }
  const lookup = createGoogleAccountStatusReader(accessToken)
  const metadata = createGoogleCustomerAccountReader(accessToken)
  // Development on a machine without the runtime workload certificate (DEV_GOOGLE_AUTH_ADC_ROOT unset), as
  // Xpot runs locally: the ID token's signature, audience, issuer and age are still verified upstream; only
  // the extra live account-status lookup is replaced by the verified token's own claims. Never in production.
  const tokenOnly = process.env.NODE_ENV !== 'production' && !process.env.DEV_GOOGLE_AUTH_ADC_ROOT
  const guestMetadata = async (identity: Parameters<typeof metadata>[0]) => {
    const review = readPlayReviewAuthConfig()
    if (!review?.guest || review.projectId !== identity.projectId || review.guest.subject !== identity.subject) throw new Error('Identity project mismatch')
    const details = await metadata(identity)
    if (details.phoneE164 !== review.guest.phone) throw new Error('Identity phone mismatch')
    return details
  }
  const status = async (identity: Parameters<typeof lookup>[0]) => {
    if (process.env.GOOGLE_AUTH_ENABLED !== 'true') throw new Error('Identity project mismatch')
    const primary = identityRuntimeConfig().web.projectId
    if (identity.projectId !== primary) {
      const review = readPlayReviewAuthConfig()
      if (!review || review.projectId !== identity.projectId) throw new Error('Identity project mismatch')
      if (identity.subject === review.guest?.subject) return guestMetadata(identity)
      if (review.subject !== identity.subject) throw new Error('Identity project mismatch')
      // The same read-only workload principal must be granted users.get in the isolated project.
      // The development token-only path for normal sign-in never applies here.
      return createGoogleAccountLookup((_identity, signal) => accessToken(signal), fetch, 8_000, review.email)(identity)
    }
    if (tokenOnly) return { disabled: false, validSince: 0 }
    return lookup(identity)
  }
  const customerAccount = async (identity: Parameters<typeof metadata>[0] & { phone?: string }) => {
    if (process.env.GOOGLE_AUTH_ENABLED !== 'true' || config.web.projectId !== identityRuntimeConfig().web.projectId) throw new Error('Identity project mismatch')
    if (identity.projectId !== config.web.projectId) return guestMetadata(identity)
    if (tokenOnly) return { disabled: false, validSince: 0, phoneE164: typeof identity.phone === 'string' ? identity.phone : null }
    return metadata(identity)
  }
  return { config, pool, customerAccount, store: new IdentityStore(pool, status,customerAccount) }
}

export function getIdentityServices() {
  if (process.env.GOOGLE_AUTH_ENABLED !== 'true') throw new Error('Identity provider is unavailable')
  services ??= createServices()
  return services
}
