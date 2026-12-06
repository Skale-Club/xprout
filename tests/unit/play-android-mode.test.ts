import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { PLAY_COOKIE, isPlayRequest } from '@/lib/google-play/app-context'
import { planAiAccess, withoutBillableAi } from '@/lib/ai/billing-rules'

const mocks = vi.hoisted(() => ({ session: vi.fn(), site: vi.fn() }))
vi.mock('@/lib/supabase/middleware', () => ({ updateSession: mocks.session }))
vi.mock('@/lib/site/request-lookup', () => ({ lookupRequestSite: mocks.site }))
import { middleware } from '@/middleware'

const when = (path: string, headers?: HeadersInit) => new NextRequest(new URL(path, 'https://xprout.app'), { headers })
const active = { cookie: `${PLAY_COOKIE}=1` }

describe('Android commerce context', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.site.mockResolvedValue(null)
    mocks.session.mockImplementation((request: NextRequest) => NextResponse.next({ request }))
  })

  it('recognizes marked deep links and app referrers on exactly the canonical origin', () => {
    expect(isPlayRequest(when('/settings/chat?source=web&source=twa'))).toBe(true)
    expect(isPlayRequest(when('/settings/chat', { referer: 'android-app://com.xprout.app' }))).toBe(true)
    expect(isPlayRequest(when('/settings/chat', { referer: 'android-app://com.xprout.app.attacker' }))).toBe(false)
    expect(isPlayRequest(new Request('https://tenant.example/settings?source=twa', { headers: active }))).toBe(false)
  })

  it('uses the actual platform authority when Next supplies an internal proxy URL', async () => {
    const result = await middleware(new NextRequest('http://localhost:3000/pricing?source=twa', {
      headers: { host: 'xprout.app', 'x-forwarded-proto': 'https' },
    }))
    expect(result.headers.get('location')).toBe('https://xprout.app/dashboard')
    expect(result.headers.get('set-cookie')).toContain(PLAY_COOKIE + '=1')
    const impostor = new NextRequest('http://localhost:3000/pricing?source=twa', {
      headers: { host: 'restaurant.example', 'x-forwarded-host': 'xprout.app', 'x-forwarded-proto': 'https' },
    })
    expect(isPlayRequest(impostor)).toBe(false)
  })

  it('persists the marker on the very first request including an auth redirect', async () => {
    mocks.session.mockReturnValueOnce(NextResponse.redirect('https://xprout.app/auth/login'))
    const request = when('/dashboard?source=twa')
    const result = await middleware(request)
    expect(request.cookies.get(PLAY_COOKIE)?.value).toBe('1')
    expect(result.headers.get('location')).toBe('https://xprout.app/auth/login')
    const cookie = result.headers.get('set-cookie')?.toLowerCase()
    for (const field of ['__host-xprout-play=1', 'path=/', 'secure', 'httponly', 'samesite=lax']) {
      expect(cookie).toContain(field)
    }
    expect(result.headers.get('cache-control')).toContain('no-store')
  })

  it.each(['/pricing', '/3d-gallery', '/blog', '/demo', '/settings/subscription', '/auth/register', '/onboarding'])('redirects direct Android navigation to %s', async (path) => {
    const result = await middleware(when(path, active))
    const destination = path === '/auth/register' || path === '/onboarding' ? '/auth/login' : '/dashboard'
    expect(result.headers.get('location')).toBe('https://xprout.app' + destination)
    expect(mocks.session).not.toHaveBeenCalled()
  })

  const addressBar = { ...active, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }

  it.each([
    ['from the address bar', addressBar],
    ['through an installed service worker', active],
    ['from a link on the same site', { ...addressBar, 'sec-fetch-site': 'same-origin' }],
  ] as const)('opens the browser homepage %s despite a leftover Android cookie', async (_source, headers) => {
    mocks.site.mockResolvedValueOnce({
      brand: { id: '00000000-0000-4000-8000-000000000001' },
      tenant: null,
      indexable: true,
      pathname: '/',
      privatePage: false,
    })
    const result = await middleware(when('/', headers))
    expect(result.headers.get('location')).toBeNull()
    expect(result.headers.get('cache-control')).toBe('private, no-store')
    expect(result.headers.get('set-cookie')).toBeNull()
    expect(mocks.session).toHaveBeenCalledOnce()
  })

  it.each([
    ['/?source=twa', {}],
    ['/?source=twa', active],
    ['/', { ...active, referer: 'android-app://com.xprout.app' }],
  ] as const)('still sends explicit Android launches of %s to the dashboard', async (path, headers) => {
    const result = await middleware(when(path, headers))
    expect(result.headers.get('location')).toBe('https://xprout.app/dashboard')
    expect(mocks.session).not.toHaveBeenCalled()
  })

  it.each(['/', '/pricing', '/settings/subscription', '/auth/register'])('preserves ordinary web navigation to %s', async (path) => {
    const result = await middleware(when(path))
    expect(result.headers.get('location')).toBeNull()
    expect(result.headers.get('set-cookie')).toBeNull()
    expect(mocks.session).toHaveBeenCalledOnce()
  })

  it.each(['/checkout/order-1', '/api/orders', '/api/stripe/payment-intents', '/api/stripe/connect/oauth', '/restaurant/waiter'])('lets physical order traffic use %s in Android mode', async (path) => {
    const result = await middleware(when(path, active))
    expect(result.headers.get('location')).toBeNull()
    expect(mocks.session).toHaveBeenCalledOnce()
  })

  it('passes public DAL directly without tenancy or identity work', async () => {
    const result = await middleware(when('/.well-known/assetlinks.json'))
    expect(result.status).toBe(200)
    const unrelated = await middleware(when('https://tenant.example/.well-known/assetlinks.json'))
    expect(unrelated.status).toBe(404)
    expect(mocks.session).not.toHaveBeenCalled()
    expect(mocks.site).not.toHaveBeenCalled()
  })
})

describe('Android AI charges', () => {
  const inputs = { feature: 'chat' as const, tenantId: 'fixture', tenantKey: 'tenant-key-fixture',
    tenantMarkupPct: null, platformKey: 'platform-key-fixture', defaultMode: 'platform' as const, defaultMarkupPct: 20 }
  it('rejects billable primary and removes billable fallback without mutating the web plan', () => {
    expect(withoutBillableAi(planAiAccess({ ...inputs, tenantMode: 'platform' }))).toBeNull()
    const web = planAiAccess({ ...inputs, tenantMode: 'own_key' })
    expect(web?.fallback?.billable).toBe(true)
    expect(withoutBillableAi(web)).toMatchObject({ primary: { billable: false }, fallback: null })
    expect(web?.fallback?.billable).toBe(true)
  })
  it('keeps AI included in an existing plan, including complimentary platform access', () => {
    const plan = planAiAccess({ ...inputs, tenantMode: 'included' })
    expect(withoutBillableAi(plan)).toEqual(plan)
    expect(plan?.primary).toMatchObject({ keySource: 'platform', billable: false })
  })
})
