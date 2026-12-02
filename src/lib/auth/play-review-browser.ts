import { requireLoginAuthority } from './browser-login-authority'
import type { IdentityWebConfig } from './identity-browser'

export async function fetchPlayReviewProof(email: string, password: string): Promise<string> {
  await requireLoginAuthority('owned')
  const response = await fetch('/api/identity/play-review-config', {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Reviewer sign-in unavailable')
  const config: IdentityWebConfig = await response.json()
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.projectId) || !config.apiKey ||
    config.authDomain !== `${config.projectId}.firebaseapp.com`) throw new Error('Reviewer sign-in unavailable')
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
