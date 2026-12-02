const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i

export const PLAY_REVIEW_TENANT_SLUG = 'xprout-play-review'

function matchesUserId(userId: string | null | undefined, pin: string | undefined) {
  const configured = pin?.trim()
  return Boolean(configured && UUID.test(configured) && userId?.toLowerCase() === configured.toLowerCase())
}

export function isPlayReviewGuestUserId(userId: string | null | undefined) {
  return matchesUserId(userId, process.env.PLAY_REVIEW_GUEST_AUTH_USER_ID)
}

export function isPlayReviewUserId(userId: string | null | undefined) {
  return matchesUserId(userId, process.env.PLAY_REVIEW_AUTH_USER_ID) || isPlayReviewGuestUserId(userId)
}

export function playReviewProjectPin() {
  const projectId = process.env.PLAY_REVIEW_AUTH_PROJECT_ID?.trim() ?? ''
  return PROJECT.test(projectId) && !['skaleclub', process.env.GOOGLE_AUTH_PROJECT_ID, process.env.DEV_GOOGLE_AUTH_PROJECT_ID].includes(projectId)
    ? projectId : null
}

export function isPlayReviewProjectId(projectId: string) {
  return projectId === playReviewProjectPin()
}

export function readPlayReviewAuthConfig(env: Record<string,string | undefined> = process.env) {
  if (env.PLAY_REVIEW_AUTH_ENABLED !== 'true' || env.OWNED_AUTH_ENABLED !== 'true' || env.GOOGLE_AUTH_ENABLED !== 'true' ||
    env.FIREBASE_AUTH_EMULATOR_HOST) return null
  const projectId = env.PLAY_REVIEW_AUTH_PROJECT_ID?.trim() ?? ''
  const projectNumber = env.PLAY_REVIEW_FIREBASE_PROJECT_NUMBER?.trim() ?? ''
  const apiKey = env.PLAY_REVIEW_FIREBASE_API_KEY?.trim() ?? ''
  const subject = env.PLAY_REVIEW_AUTH_SUBJECT?.trim() ?? ''
  const email = env.PLAY_REVIEW_AUTH_EMAIL?.trim().toLowerCase() ?? ''
  const userId = env.PLAY_REVIEW_AUTH_USER_ID?.trim().toLowerCase() ?? ''
  const tenantId = env.PLAY_REVIEW_TENANT_ID?.trim().toLowerCase() ?? ''
  if (!PROJECT.test(projectId) || ['skaleclub', env.GOOGLE_AUTH_PROJECT_ID, env.DEV_GOOGLE_AUTH_PROJECT_ID].includes(projectId) ||
    !/^[1-9]\d{5,19}$/.test(projectNumber) || ['937861185231', env.GOOGLE_AUTH_PROJECT_NUMBER, env.DEV_GOOGLE_AUTH_PROJECT_NUMBER].includes(projectNumber) ||
    !/^[A-Za-z0-9_-]{20,100}$/.test(apiKey) || [env.GOOGLE_AUTH_WEB_API_KEY, env.DEV_GOOGLE_AUTH_WEB_API_KEY].includes(apiKey) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(subject) || email.length > 254 || !EMAIL.test(email) ||
    !UUID.test(userId) || !UUID.test(tenantId)) return null
  const guestSubject = env.PLAY_REVIEW_GUEST_AUTH_SUBJECT?.trim() ?? ''
  const guestPhone = env.PLAY_REVIEW_GUEST_AUTH_PHONE?.trim() ?? ''
  const guestUserId = env.PLAY_REVIEW_GUEST_AUTH_USER_ID?.trim().toLowerCase() ?? ''
  const guest = /^[A-Za-z0-9_-]{1,128}$/.test(guestSubject) && guestSubject !== subject &&
    /^\+1[2-9]\d{2}55501\d{2}$/.test(guestPhone) && UUID.test(guestUserId) && guestUserId !== userId && guestUserId !== tenantId
    ? { subject: guestSubject, phone: guestPhone, userId: guestUserId } : null
  return { projectId, subject, email, userId, tenantId, projectNumber, guest, web: { projectId, apiKey, authDomain: `${projectId}.firebaseapp.com` } }
}

export type PlayReviewAuthConfig = NonNullable<ReturnType<typeof readPlayReviewAuthConfig>>
