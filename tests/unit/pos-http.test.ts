import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ effective: vi.fn(), context: vi.fn(), superadmin: vi.fn(), read: vi.fn(), connect: vi.fn(), catalog: vi.fn(), products: vi.fn(), queue: vi.fn(), reconcile: vi.fn(), access: vi.fn(), callback: vi.fn(), cloverStart: vi.fn(), cloverCallback: vi.fn() }))
vi.mock('@/lib/get-effective-tenant', () => ({ getEffectiveTenant: mocks.effective }))
vi.mock('@/lib/admin/chat-context', () => ({ adminChatContext: mocks.context }))
vi.mock('@/lib/superadmin-auth', () => ({ assertSuperadmin: mocks.superadmin }))
vi.mock('@/lib/pos/runtime', () => ({ readPos: mocks.read, connectPos: mocks.connect, catalogPos: mocks.catalog, productOptionsPos: mocks.products, queueOrderPos: mocks.queue, reconcileOrderPos: mocks.reconcile, changePosAccess: mocks.access }))
vi.mock('@/lib/pos/oauth-runtime', () => ({ completePosOAuth: mocks.callback }))
vi.mock('@/lib/pos/clover-oauth-runtime', () => ({ startCloverPosOAuth: mocks.cloverStart, completeCloverPosOAuth: mocks.cloverCallback }))
import { GET, POST } from '@/app/api/admin/pos/route'
import { PUT } from '@/app/api/superadmin/tenants/[id]/pos/route'
import { GET as callbackGET } from '@/app/api/admin/pos/square/callback/route'
import { POST as cloverAuthorizePOST } from '@/app/api/admin/pos/clover/authorize/route'
import { GET as cloverCallbackGET } from '@/app/api/admin/pos/clover/callback/route'

const tenantId = '11111111-1111-4111-8111-111111111111', actorId = '22222222-2222-4222-8222-222222222222'
const actor = { tenantId, actorId, role: 'store-admin' }
const url = 'https://xprout.test/api/admin/pos'
function request(body: unknown, origin = 'https://xprout.test') {
  return new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) })
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.effective.mockResolvedValue({ tenantId, role: 'store-admin', name: 'Test', slug: 'test' })
  mocks.context.mockResolvedValue(actor)
  mocks.read.mockResolvedValue({ allowedProviders: [], connections: [], jobs: [] })
})
describe('POS HTTP authority', () => {
  it('keeps Clover authorization and callback results private and redacts failures', async () => {
    mocks.cloverStart.mockResolvedValue({ url: 'https://sandbox.dev.clover.com/oauth/v2/authorize?state=opaque' })
    const started = await cloverAuthorizePOST(request({}))
    expect(started.status).toBe(200)
    expect(started.headers.get('cache-control')).toContain('no-store')
    mocks.cloverCallback.mockResolvedValue('https://xprout.test/settings/pos?pos_provider=clover&pos_result=connected')
    const callback = await cloverCallbackGET(new Request(`${url}/clover/callback?code=private-code`))
    expect(callback.status).toBe(303)
    expect(callback.headers.get('location')).toContain('/settings/pos')
    expect(callback.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await callback.text()).not.toContain('private-code')
    mocks.cloverCallback.mockRejectedValue(new Error('raw-secret-provider-error'))
    const failed = await cloverCallbackGET(new Request(`${url}/clover/callback?code=private-code`))
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('raw-secret')
    expect(failed.headers.get('referrer-policy')).toBe('no-referrer')
  })
  it('requires authentication before touching the repository', async () => {
    mocks.effective.mockResolvedValue(null)
    expect((await GET(new Request(url))).status).toBe(401)
    expect(mocks.read).not.toHaveBeenCalled()
  })
  it('refuses staff on both direct reads and writes', async () => {
    mocks.effective.mockResolvedValue({ tenantId, role: 'store-staff' })
    expect((await GET(new Request(url))).status).toBe(403)
    expect((await POST(request({ action: 'connect', provider: 'square', accessToken: 'sandbox-token', locationId: 'LOCATION' }))).status).toBe(403)
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.read).not.toHaveBeenCalled()
  })
  it('rejects cross-origin credential submission before accepting the actor', async () => {
    expect((await POST(request({ action: 'connect' }, 'https://foreign.test'))).status).toBe(403)
    expect(mocks.effective).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('derives tenant and actor from the session, never query parameters', async () => {
    const response = await GET(new Request(`${url}?tenantId=foreign&role=superadmin`))
    expect(response.status).toBe(200)
    expect(mocks.read).toHaveBeenCalledWith(actor)
    expect(response.headers.get('cache-control')).toContain('no-store')
  })
  it('rejects tenant, role and arbitrary host injection in credential bodies', async () => {
    const body = { action: 'connect', provider: 'square', accessToken: 'sandbox-token', locationId: 'LOCATION' }
    for (const extra of [{ tenantId: 'foreign' }, { role: 'superadmin' }, { host: 'https://attacker.test' }]) expect((await POST(request({ ...body, ...extra }))).status).toBe(400)
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('passes only validated connection inputs with the verified actor', async () => {
    mocks.connect.mockResolvedValue({ connections: [{ provider: 'square' }] })
    const response = await POST(request({ action: 'connect', provider: 'square', accessToken: 'sandbox-token', locationId: 'LOCATION' }))
    expect(response.status).toBe(200)
    expect(mocks.connect).toHaveBeenCalledWith(actor, 'square', 'sandbox-token', 'LOCATION')
    expect(await response.text()).not.toContain('sandbox-token')
  })
  it('bounds developer credential JSON without truncating issued Oracle tokens', async () => {
    mocks.connect.mockResolvedValue({ connections: [] })
    const config = JSON.stringify({ idToken: 'a'.repeat(6000) })
    expect((await POST(request({ action: 'connect', provider: 'simphony', accessToken: config, locationId: 'lab:1' }))).status).toBe(200)
    expect(mocks.connect).toHaveBeenCalledWith(actor, 'simphony', config, 'lab:1')
    mocks.connect.mockClear()
    expect((await POST(request({ action: 'connect', provider: 'simphony', accessToken: 'a'.repeat(8001), locationId: 'lab:1' }))).status).toBe(400)
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('rejects an unknown catalog provider before network work', async () => {
    expect((await GET(new Request(`${url}?view=catalog&provider=attacker`))).status).toBe(400)
    expect(mocks.catalog).not.toHaveBeenCalled()
  })
  it('does not reveal unexpected provider or database exception details', async () => {
    mocks.read.mockRejectedValue(new Error('secret raw provider response'))
    const response = await GET(new Request(url))
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('secret')
  })
  it('passes the selected provider to product mappings and order enqueueing', async () => {
    mocks.products.mockResolvedValue([])
    mocks.queue.mockResolvedValue({ jobs: [] })
    expect((await GET(new Request(`${url}?view=products&provider=toast`))).status).toBe(200)
    expect(mocks.products).toHaveBeenCalledWith(actor, 'toast')
    expect((await POST(request({ action: 'queue', provider: 'toast', orderId: tenantId }))).status).toBe(200)
    expect(mocks.queue).toHaveBeenCalledWith(actor, tenantId, 'toast')
  })
  it('rejects unknown providers before invoking product or queue services', async () => {
    expect((await GET(new Request(`${url}?view=products&provider=unknown`))).status).toBe(400)
    expect((await POST(request({ action: 'queue', provider: 'unknown', orderId: tenantId }))).status).toBe(400)
    expect(mocks.products).not.toHaveBeenCalled()
    expect(mocks.queue).not.toHaveBeenCalled()
  })
  it('requires independent platform authorization to grant providers', async () => {
    mocks.superadmin.mockResolvedValue(null)
    const response = await PUT(new Request('https://xprout.test/api/superadmin/tenants/x/pos', { method: 'PUT', headers: { Origin: 'https://xprout.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ providers: ['square'] }) }), { params: Promise.resolve({ id: tenantId }) })
    expect(response.status).toBe(403)
    expect(mocks.access).not.toHaveBeenCalled()
  })
  it('uses the explicitly selected tenant only after verifying the superadmin', async () => {
    mocks.superadmin.mockResolvedValue({ mode: 'owned', principal: { userId: actorId } })
    mocks.access.mockResolvedValue({ allowedProviders: ['square'] })
    const response = await PUT(new Request('https://xprout.test/api/superadmin/tenants/x/pos', { method: 'PUT', headers: { Origin: 'https://xprout.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ providers: ['square'] }) }), { params: Promise.resolve({ id: tenantId }) })
    expect(response.status).toBe(200)
    expect(mocks.access).toHaveBeenCalledWith({ tenantId, actorId, role: 'superadmin' }, ['square'])
  })
  it('rejects excluded-market providers for customer connections and superadmin grants before mutation', async () => {
    mocks.superadmin.mockResolvedValue({ mode: 'owned', principal: { userId: actorId } })
    const customer = await POST(request({ action: 'connect', provider: 'saipos', accessToken: 'fixture-token', locationId: 'fixture-store' }))
    expect(customer.status).toBe(400)
    expect(mocks.connect).not.toHaveBeenCalled()
    const admin = await PUT(new Request(`https://xprout.test/api/superadmin/tenants/${tenantId}/pos`, {
      method: 'PUT', headers: { Origin: 'https://xprout.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ providers: ['square', 'saipos'] }),
    }), { params: Promise.resolve({ id: tenantId }) })
    expect(admin.status).toBe(400)
    expect(mocks.access).not.toHaveBeenCalled()
  })
  it('reconciles only a validated job and remote ID using the signed-in tenant', async () => {
    mocks.reconcile.mockResolvedValue({ jobs: [] })
    const body = { action: 'reconcile', jobId: tenantId, externalId: 'CLOVERORDER01' }
    expect((await POST(request(body))).status).toBe(200)
    expect(mocks.reconcile).toHaveBeenCalledWith(actor, tenantId, 'CLOVERORDER01')
    mocks.reconcile.mockClear()
    expect((await POST(request({ ...body, tenantId: 'foreign' }))).status).toBe(400)
    expect((await POST(request({ ...body, externalId: 'x'.repeat(193) }))).status).toBe(400)
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })
  it('redirects OAuth to a clean settings URL without leaking the incoming code as a referrer', async () => {
    mocks.callback.mockResolvedValue('https://xprout.test/settings/pos?pos_setup=attempt')
    const response = await callbackGET(new Request(`${url}/square/callback?code=secret-code&state=state`))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).not.toContain('secret-code')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('cache-control')).toContain('no-store')
  })
})
