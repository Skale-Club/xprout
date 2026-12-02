import { headers } from 'next/headers'
import { hasPlayCookie, isPlayReferrer } from './app-context'

export async function isPlayMode(): Promise<boolean> {
  // AI access is also used by background workers outside a browser request.
  try {
    const request = await headers()
    return hasPlayCookie(request.get('cookie')) || isPlayReferrer(request.get('referer'))
  } catch {
    return false
  }
}
