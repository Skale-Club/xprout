import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  readPhone: vi.fn(),
  rate: vi.fn(),
  principal: vi.fn(),
  query: vi.fn(),
}))
vi.mock('@/lib/auth/verified-guest-phone', () => ({ getVerifiedChatGuest: state.readPhone }))
vi.mock('@/lib/auth/owned-principal-runtime', () => ({ getOwnedPrincipal: state.principal }))
vi.mock('@/lib/auth/identity-services', () => ({ getIdentityServices: () => ({ config: { origin: 'https://xprout.app' } }) }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: state.rate, getClientIp: () => '203.0.113.7' }))
vi.mock('@/lib/data/admin-menus-runtime', () => ({
  ownedAdminTransaction: (_write: boolean, fn: (query: typeof state.query) => Promise<unknown>) => fn(state.query),
}))
vi.mock('@/lib/admin/owned-tenant-administration-http', () => ({
  tenantAdminBody: (request: Request) => request.json(),
}))

import { operateContentReports, submitContentReport } from '@/lib/moderation/content-reports'

const reference = 'b5773fb5-b4ef-4a31-a0cb-44186d9adc29'
const actor = 'dc0d4529-3d07-417a-a75c-b5855427464d'
const cookie = '__Host-xm_identity=' + 'z'.repeat(43)

function post(payload: unknown, origin = 'https://xprout.app') {
  return new Request('https://xprout.app/api/public/content-reports', {
    method: 'POST', headers: { Host: 'xprout.app', Origin: origin, Cookie: cookie },
    body: JSON.stringify(payload),
  })
}

beforeEach(() => {
  vi.stubEnv('OWNED_AUTH_ENABLED', 'true')
  state.readPhone.mockReset().mockResolvedValue({ phone: null })
  state.rate.mockReset().mockResolvedValue({ ok: true })
  state.query.mockReset().mockResolvedValue({ rows: [{ ok: true }] })
  state.principal.mockReset().mockResolvedValue({ userId: actor, role: 'customer', mustChangePassword: false })
})
afterEach(() => vi.unstubAllEnvs())

it('accepts a restaurant report without requiring a guest account', async () => {
  const result = await submitContentReport(post({ kind: 'merchant', tenantSlug: 'an-example', reason: 'harmful' }))
  expect(result.status).toBe(202)
  expect(state.readPhone).not.toHaveBeenCalled()
  expect(state.query).toHaveBeenCalledWith('SELECT public.content_report_submit($1,$2,$3,$4,$5) AS ok', ['an-example','merchant',null,'harmful',null])
})

it('checks same origin, rate limit and payload before provider or DB calls', async () => {
  const data = { kind: 'assistant', tenantSlug: 'an-example', target: reference, reason: 'harmful' }
  expect((await submitContentReport(post(data, 'https://other.example'))).status).toBe(403)
  state.rate.mockResolvedValueOnce({ ok: false })
  expect((await submitContentReport(post(data))).status).toBe(429)
  expect((await submitContentReport(post({ ...data, content: 'Untrusted caller text' }))).status).toBe(400)
  expect(state.readPhone).not.toHaveBeenCalled()
  expect(state.query).not.toHaveBeenCalled()
})

it('derives assistant report phone proof from the browser instead of the client payload', async () => {
  const data = { kind: 'assistant', tenantSlug: 'an-example', target: reference, reason: 'misleading' }
  expect((await submitContentReport(post(data))).status).toBe(401)
  expect(state.query).not.toHaveBeenCalled()
  state.readPhone.mockResolvedValueOnce({ phone: '+12025550101' })
  expect((await submitContentReport(post(data))).status).toBe(202)
  expect(state.readPhone).toHaveBeenLastCalledWith('an-example')
  expect(state.query).toHaveBeenCalledWith('SELECT public.content_report_submit($1,$2,$3,$4,$5) AS ok',
    ['an-example','assistant',reference,'misleading','12025550101'])
})

it('denies private report queue and updates for an ordinary account', async () => {
  const read = new Request('https://xprout.app/api/superadmin/content-reports', { headers: { Host: 'xprout.app', Cookie: cookie } })
  expect((await operateContentReports(read)).status).toBe(403)
  expect((await operateContentReports(post({ id: reference, decision: 'dismissed' }))).status).toBe(403)
  expect(state.query).not.toHaveBeenCalled()
})
