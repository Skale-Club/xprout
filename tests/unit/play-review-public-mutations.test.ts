import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPublicWaiterCall } from '@/lib/data/public-waiter-calls'

const state = vi.hoisted(() => ({
  principal: vi.fn(),
  tenant: vi.fn(),
  storeContact: vi.fn(),
  sendContact: vi.fn(),
  scan: vi.fn(),
  analytics: vi.fn(),
  waiter: vi.fn(),
  source: vi.fn(),
}))
vi.mock('@/lib/auth/owned-principal-runtime', () => ({ getOwnedPrincipal: state.principal }))
vi.mock('@/lib/menu/public-menu-data', () => ({ getTenantBySlug: state.tenant }))
vi.mock('@/lib/data/tenant-pages-runtime', () => ({ storeOwnedSubmission: state.storeContact, tenantPagesAvailable: () => true }))
vi.mock('@/lib/pages/contact-form', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/pages/contact-form')>(), sendContactEmail: state.sendContact,
}))
vi.mock('@/lib/data/public-scans-runtime', () => ({ recordOwnedPublicScan: state.scan }))
vi.mock('@/lib/data/public-analytics-runtime', () => ({ ingestOwnedPublicAnalytics: state.analytics }))
vi.mock('@/lib/data/public-waiter-calls-runtime', () => ({ createOwnedPublicWaiterCall: state.waiter }))
vi.mock('@/lib/supabase/server', () => ({ createServiceClient: state.source }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => ({ ok: true }), getClientIp: () => '127.0.0.1' }))
vi.mock('@/lib/observability/with-api', () => ({ withApi: (_: string, handler: unknown) => handler }))
vi.mock('@/lib/observability/log', () => ({ log: { error: vi.fn(), info: vi.fn() } }))
vi.mock('next/navigation', async importOriginal => ({
  ...await importOriginal<typeof import('next/navigation')>(), useRouter: () => ({}),
}))

import { POST as contact } from '@/app/api/pages/contact/route'
import { POST as scan } from '@/app/api/public/scan/route'
import { POST as analytics } from '@/app/api/public/analytics/route'
import { POST as waiter } from '@/app/api/public/waiter-call/[slug]/route'
import LegacyLogin from '@/app/auth/login/LegacyLogin'
import IdentityPilot from '@/app/identity/IdentityPilot'

const reviewUser = 'd536d393-0275-4c10-a5d3-efaf19bc2797'
const reviewTenant = 'efd2168b-03d1-48bf-8bce-6d9133245a32'
const otherTenant = 'dee2b95c-5177-4f68-83d0-0fedcad331d2'
const sampleTable = '67735af2-7451-4103-9b64-c24f1333b2c9'
const contactBody = { slug: 'restaurant', page: 'contact', name: 'Sample Guest', email: 'sample@example.test', message: 'Sample message' }
const reviewCookie = '__Host-xm_identity=' + 't'.repeat(43)

function request(body: object, cookie: string | null = reviewCookie) {
  return new Request('https://identity.example.test/api/public/test', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  })
}
function batch(tenantId: string) {
  return { session: { id: 'a5e36554-b50a-48df-b4c6-a83cb6ed147b', tenant_id: tenantId, menu_id: sampleTable },
    events: [{ client_event_id: '9a4e8de5-ae93-4148-9cab-9aed59f0b353', event_name: 'menu_session_started', occurred_at: new Date().toISOString() }] }
}
beforeEach(() => {
  vi.stubEnv('PLAY_REVIEW_AUTH_USER_ID', reviewUser)
  vi.stubEnv('PLAY_REVIEW_TENANT_ID', reviewTenant)
  vi.stubEnv('OWNED_ADMIN_MENUS_ENABLED', 'true')
  state.principal.mockResolvedValue({ userId: reviewUser, tenantId: reviewTenant })
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

it('blocks a valid reviewer before sending or storing a contact in another tenant', async () => {
  state.tenant.mockResolvedValue({ id: otherTenant, slug: 'restaurant', name: 'Restaurant' })
  expect((await contact(request(contactBody), undefined)).status).toBe(403)
  expect(state.principal).toHaveBeenCalledOnce()
  expect(state.storeContact).not.toHaveBeenCalled()
  expect(state.sendContact).not.toHaveBeenCalled()
})

it('keeps contact delivery off for the sample restaurant even without a session', async () => {
  state.tenant.mockResolvedValue({ id: reviewTenant, slug: 'restaurant', name: 'Sample Restaurant' })
  expect((await contact(request(contactBody, null), undefined)).status).toBe(403)
  expect(state.principal).not.toHaveBeenCalled()
  expect(state.storeContact).not.toHaveBeenCalled()
  expect(state.sendContact).not.toHaveBeenCalled()
})

it('leaves ordinary anonymous contact delivery on its existing path without an identity read', async () => {
  state.tenant.mockResolvedValue({ id: otherTenant, slug: 'restaurant', name: 'Restaurant' })
  state.storeContact.mockResolvedValue({ notifyEmail: 'restaurant@example.test', pageTitle: 'Contact' })
  expect((await contact(request(contactBody, null), undefined)).status).toBe(200)
  expect(state.principal).not.toHaveBeenCalled()
  expect(state.storeContact).toHaveBeenCalledOnce()
  expect(state.sendContact).toHaveBeenCalledOnce()
})

it('denies foreign scan and analytics writes and allows the same writes in the sample tenant', async () => {
  expect((await scan(request({ tenant_id: otherTenant }))).status).toBe(403)
  expect((await analytics(request(batch(otherTenant)), undefined)).status).toBe(403)
  expect(state.scan).not.toHaveBeenCalled()
  expect(state.analytics).not.toHaveBeenCalled()
  expect(state.source).not.toHaveBeenCalled()
  state.scan.mockResolvedValue({ ok: true })
  state.analytics.mockResolvedValue({ ok: true, received: 1 })
  expect((await scan(request({ tenant_id: reviewTenant }))).status).toBe(200)
  expect((await analytics(request(batch(reviewTenant)), undefined)).status).toBe(200)
  expect(state.scan).toHaveBeenCalledWith(reviewTenant)
  expect(state.analytics).toHaveBeenCalledOnce()
})

it('confines the separate valid guest identity to the same pinned sample tenant', async () => {
  const guestUser = '131fe8b9-d21c-4fda-bc91-99b771d8fe4a'
  vi.stubEnv('PLAY_REVIEW_GUEST_AUTH_USER_ID', guestUser)
  state.principal.mockResolvedValue({ userId: guestUser, tenantId: reviewTenant })
  state.scan.mockResolvedValue({ ok: true })
  expect((await scan(request({ tenant_id: otherTenant }))).status).toBe(403)
  expect(state.scan).not.toHaveBeenCalled()
  expect((await scan(request({ tenant_id: reviewTenant }))).status).toBe(200)
  expect(state.scan).toHaveBeenCalledWith(reviewTenant)
})

it('never trusts cookie identity and lets anonymous or ordinary native shoppers record scans', async () => {
  state.scan.mockResolvedValue({ ok: true })
  expect((await scan(request({ tenant_id: otherTenant }, '__Host-xm_identity=' + reviewUser))).status).toBe(200)
  expect(state.principal).not.toHaveBeenCalled()
  state.principal.mockResolvedValue(null)
  expect((await scan(request({ tenant_id: otherTenant }))).status).toBe(200)
  state.principal.mockResolvedValue({ userId: otherTenant, tenantId: otherTenant })
  expect((await scan(request({ tenant_id: otherTenant }))).status).toBe(200)
  expect(state.principal).toHaveBeenCalledTimes(2)
})

it('passes the validated reviewer tenant to the locked waiter lookup and denies before table access', async () => {
  const query = vi.fn(async () => ({ rows: [{ id: otherTenant }] }))
  state.waiter.mockImplementation((slug, table, reason, scope) => createPublicWaiterCall(query, slug, table, reason, undefined, scope))
  const result = await waiter(request({ table_id: sampleTable, reason: 'bill' }), { params: Promise.resolve({ slug: 'restaurant' }) })
  expect(result.status).toBe(403)
  expect(state.waiter).toHaveBeenCalledWith('restaurant', sampleTable, 'bill', reviewTenant)
  expect(query).toHaveBeenCalledOnce()
  expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR SHARE'), ['restaurant'])
  expect(state.source).not.toHaveBeenCalled()
})

it('suppresses Android signup prompts while keeping browser signup available', () => {
  const browserLogin = renderToStaticMarkup(createElement(LegacyLogin))
  const androidLogin = renderToStaticMarkup(createElement(LegacyLogin, { playMode: true }))
  expect(browserLogin).toContain('/auth/register')
  expect(androidLogin).not.toContain('/auth/register')
  const config = { apiKey: 'public-fixture-key', projectId: 'skaleclub', authDomain: 'skaleclub.firebaseapp.com' }
  const render = (playMode: boolean, embedded: boolean) => renderToStaticMarkup(createElement(IdentityPilot,
    { config, playMode, embedded, continueToApp: true }))
  expect(render(false, true)).toContain('Sign in or create your account.')
  expect(render(true, true)).not.toContain('Sign in or create your account.')
})

it.each([false, true])('shows a concise standalone sign-in in Play mode %s', (playMode) => {
  const config = { apiKey: 'public-fixture-key', projectId: 'skaleclub', authDomain: 'skaleclub.firebaseapp.com' }
  const login = renderToStaticMarkup(createElement(IdentityPilot, { config, playMode, continueToApp: true }))

  expect(login).toMatch(/<h1[^>]*>Sign in<\/h1>/)
  expect(login).toContain('Send verification code')
  expect(login).toContain('Continue with Google')
  expect(login).toContain('Terms of Service')
  expect(login).not.toContain('Verify your number by SMS')
  expect(login).not.toContain('Have an account with e-mail and password?')
  expect(login).not.toContain('/auth/play-review')
  expect(login).not.toContain('contact support for reviewed recovery')
})
