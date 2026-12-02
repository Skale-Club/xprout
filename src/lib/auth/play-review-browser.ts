import { requireLoginAuthority } from './browser-login-authority'
import type { IdentityWebConfig } from './identity-browser'

async function checkedReviewConfig(path: string, init?: RequestInit): Promise<IdentityWebConfig> {
  await requireLoginAuthority('owned')
  const response = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new Error('Reviewer sign-in unavailable')
  const config: IdentityWebConfig = await response.json()
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.projectId) || !config.apiKey ||
    config.authDomain !== `${config.projectId}.firebaseapp.com`) throw new Error('Reviewer sign-in unavailable')
  return config
}

export async function fetchPlayReviewProof(email: string, password: string): Promise<string> {
  const config = await checkedReviewConfig('/api/identity/play-review-config')
  const [apps, sdk] = await Promise.all([import('firebase/app'), import('firebase/auth')])
  const app = apps.initializeApp(config, `xprout-play-review-${config.projectId}`)
  try {
    const auth = sdk.initializeAuth(app, { persistence: sdk.inMemoryPersistence })
    try {
      const result = await sdk.signInWithEmailAndPassword(auth, email, password)
      return await result.user.getIdToken()
    } finally {
      await sdk.signOut(auth).catch(() => {})
    }
  } finally {
    await apps.deleteApp(app).catch(() => {})
  }
}

export async function startPlayReviewGuestProof(phone: string) {
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('Enter the review phone number with its country code')
  const config = await checkedReviewConfig('/api/identity/play-review-guest-config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }),
  })
  const [apps, sdk] = await Promise.all([import('firebase/app'), import('firebase/auth')])
  const app = apps.initializeApp(config, 'xprout-play-review-guest-' + config.projectId)
  let auth
  try { auth = sdk.initializeAuth(app, { persistence: sdk.inMemoryPersistence }) }
  catch (error) { await apps.deleteApp(app).catch(() => {}); throw error }
  const node = document.createElement('div')
  document.body.appendChild(node)
  let disposed = false
  const close = async () => {
    if (disposed) return
    disposed = true
    await sdk.signOut(auth).catch(() => {})
    await apps.deleteApp(app).catch(() => {})
  }
  let captcha: InstanceType<typeof sdk.RecaptchaVerifier> | undefined
  try {
    captcha = new sdk.RecaptchaVerifier(auth, node, { size: 'invisible' })
    const confirmation = await sdk.signInWithPhoneNumber(auth, phone, captcha)
    return {
      confirm: async (code: string) => {
        const result = await confirmation.confirm(code)
        try { return await result.user.getIdToken() }
        finally { await close() }
      },
      cancel: close,
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    captcha?.clear()
    node.remove()
  }
}
