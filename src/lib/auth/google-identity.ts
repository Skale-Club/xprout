import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'), {
  timeoutDuration: 5_000,
  cooldownDuration: 30_000,
})

export interface VerifiedGoogleIdentity {
  projectId: string
  subject: string
  provider: 'phone' | 'google.com'
  googleSubject?: string
  phone?: string
  email?: string
  authenticatedAt: number
}

type VerifyOptions = { keys?: JWTVerifyGetKey; now?: Date; recent?: boolean }

async function verifiedFirebaseClaims(token: string, projectId: string, options: VerifyOptions) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) || token.length > 16_384) throw new Error('Invalid identity configuration or token')
  const now = options.now ?? new Date()
  const { payload } = await jwtVerify(token, options.keys ?? googleKeys, {
    algorithms: ['RS256'], audience: projectId, issuer: `https://securetoken.google.com/${projectId}`,
    requiredClaims: ['sub', 'iat', 'exp', 'auth_time'], maxTokenAge: '65m', currentDate: now,
  })
  const seconds = Math.floor(now.getTime() / 1000)
  const firebase = payload.firebase as { sign_in_provider?: unknown; tenant?: unknown; identities?: Record<string, unknown> } | undefined
  if (!payload.sub || payload.sub.length > 128 || firebase?.tenant !== undefined) throw new Error('Unsupported identity provider')
  const authenticatedAt = payload.auth_time
  if (typeof payload.iat !== 'number' || payload.iat > seconds || typeof authenticatedAt !== 'number' ||
    !Number.isSafeInteger(authenticatedAt) || authenticatedAt <= 0 || authenticatedAt > payload.iat ||
    (options.recent && seconds - authenticatedAt > 300)) throw new Error('Recent authentication required')
  return { payload, subject: payload.sub, firebase, authenticatedAt }
}

/** Only Firebase/Identity Platform ID tokens; never a Google OAuth access token. */
export async function verifyGoogleIdentity(
  token: string,
  projectId: string,
  options: VerifyOptions = {},
): Promise<VerifiedGoogleIdentity> {
  const { payload, subject, firebase, authenticatedAt } = await verifiedFirebaseClaims(token, projectId, options)
  const provider = firebase?.sign_in_provider
  if (provider !== 'phone' && provider !== 'google.com') throw new Error('Unsupported identity provider')
  const phone = typeof payload.phone_number === 'string' && /^\+[1-9]\d{7,14}$/.test(payload.phone_number) ? payload.phone_number : undefined
  if (provider === 'phone' && !phone) throw new Error('Verified phone required')
  const subjects = firebase?.identities?.['google.com']
  const googleSubject = Array.isArray(subjects) && subjects.length === 1 && typeof subjects[0] === 'string' && subjects[0].length <= 255 ? subjects[0] : undefined
  return {
    projectId, subject, provider, authenticatedAt,
    phone, googleSubject,
    email: payload.email_verified === true && typeof payload.email === 'string' ? payload.email : undefined,
  }
}

export type VerifiedPlayReviewIdentity = {
  projectId: string
  subject: string
  provider: 'password'
  email: string
  authenticatedAt: number
}

export type VerifiedPlayReviewGuestIdentity = Pick<VerifiedGoogleIdentity, 'projectId' | 'subject' | 'authenticatedAt'> & {
  provider: 'phone'
  phone: string
}

export async function verifyPlayReviewGuestIdentity(
  token: string,
  pins: Pick<VerifiedPlayReviewGuestIdentity, 'projectId' | 'subject' | 'phone'>,
  options: Omit<VerifyOptions, 'recent'> = {},
): Promise<VerifiedPlayReviewGuestIdentity> {
  const { payload, subject, firebase, authenticatedAt } = await verifiedFirebaseClaims(token, pins.projectId, { ...options, recent: true })
  if (payload.aud !== pins.projectId || subject !== pins.subject ||
    firebase?.sign_in_provider !== 'phone' || payload.phone_number !== pins.phone) throw new Error('Guest reviewer sign-in could not be confirmed')
  return { projectId: pins.projectId, subject, provider: 'phone', phone: pins.phone, authenticatedAt }
}

export async function verifyPlayReviewIdentity(
  token: string,
  pins: Pick<VerifiedPlayReviewIdentity, 'projectId' | 'subject' | 'email'>,
  options: Omit<VerifyOptions, 'recent'> = {},
): Promise<VerifiedPlayReviewIdentity> {
  const { payload, subject, firebase, authenticatedAt } = await verifiedFirebaseClaims(token, pins.projectId, { ...options, recent: true })
  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : ''
  if (payload.aud !== pins.projectId || subject !== pins.subject || firebase?.sign_in_provider !== 'password' ||
    payload.email_verified !== true || email !== pins.email) throw new Error('Reviewer sign-in could not be confirmed')
  return { projectId: pins.projectId, subject, provider: 'password', email, authenticatedAt }
}
