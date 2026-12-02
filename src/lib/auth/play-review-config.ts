const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i

export const PLAY_REVIEW_TENANT_SLUG = 'xprout-play-review'

export function isPlayReviewUserId(userId: string | null | undefined) {
  const configured = process.env.PLAY_REVIEW_AUTH_USER_ID?.trim()
  return Boolean(configured && UUID.test(configured) && userId?.toLowerCase() === configured.toLowerCase())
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
  return { projectId, subject, email, userId, tenantId, projectNumber, web: { projectId, apiKey, authDomain: `${projectId}.firebaseapp.com` } }
}

export type PlayReviewAuthConfig = NonNullable<ReturnType<typeof readPlayReviewAuthConfig>>
