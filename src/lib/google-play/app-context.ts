import release from '../../../android/release.config.json'

export const PLAY_PACKAGE = release.packageId
export const PLAY_ORIGIN = release.siteOrigin
export const PLAY_COOKIE = '__Host-xprout-play'
export const PLAY_COOKIE_MAX_AGE = 30 * 24 * 60 * 60

export function hasPlayCookie(cookie: string | null): boolean {
  return cookie?.split(';').some((field) => field.trim() === `${PLAY_COOKIE}=1`) ?? false
}

export function isPlayReferrer(value: string | null): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'android-app:' && url.hostname === PLAY_PACKAGE &&
      !url.username && !url.password && !url.port
  } catch {
    return false
  }
}

export function isPlayOrigin(request: Pick<Request, 'url' | 'headers'>): boolean {
  const url = new URL(request.url)
  const host = (request.headers.get('host') ?? url.host).toLowerCase()
  const scheme = request.headers.get('x-forwarded-proto')?.split(',')[0].trim() ?? url.protocol.slice(0, -1)
  const canonical = new URL(PLAY_ORIGIN).host
  return scheme === 'https' && (host === canonical || host === canonical + ':443')
}

export function isPlayRequest(request: Pick<Request, 'url' | 'headers'>): boolean {
  if (!isPlayOrigin(request)) return false
  const url = new URL(request.url)
  return hasPlayCookie(request.headers.get('cookie')) || hasPlayEntrySignal(url, request.headers)
}

function hasPlayEntrySignal(url: URL, headers: Headers): boolean {
  return url.searchParams.getAll('source').includes('twa') || isPlayReferrer(headers.get('referer'))
}

export function playPageRedirect(request: Pick<Request, 'url' | 'headers'>): '/dashboard' | '/auth/login' | null {
  const url = new URL(request.url)
  const path = url.pathname
  if (path === '/') {
    // Chrome can share the Play cookie with regular browser tabs. An address-bar
    // navigation still opens the website unless the Android launcher marked it.
    const directBrowserNavigation = request.headers.get('sec-fetch-site') === 'none'
      && request.headers.get('sec-fetch-mode') === 'navigate'
      && request.headers.get('sec-fetch-dest') === 'document'
    return directBrowserNavigation && !hasPlayEntrySignal(url, request.headers) ? null : '/dashboard'
  }
  if (/^\/(?:pricing|blog|3d-gallery|demo|settings\/subscription)(?:\/|$)/.test(path)) return '/dashboard'
  if (/^\/(?:auth\/register|onboarding)(?:\/|$)/.test(path)) return '/auth/login'
  return null
}

export function blockedDigitalPurchase(mode: 'android' | 'review' = 'android'): Response {
  const unavailable = mode === 'review'
    ? { error: 'Billing changes are unavailable for this review account.', code: 'play_review_billing_unavailable' }
    : { error: 'Digital purchases are unavailable in the Android app.', code: 'play_purchase_unavailable' }
  return Response.json(unavailable, {
    status: 403,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}

export function buildPlayAssetLinks() {
  const certificates = [...new Set([...release.certificateRoles.upload, ...release.certificateRoles.playAppSigning])]
    .map((fingerprint: string) => fingerprint.trim().toUpperCase())
    .filter((fingerprint) => /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint))
  return certificates.length ? [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: PLAY_PACKAGE, sha256_cert_fingerprints: [...new Set(certificates)] },
  }] : []
}
