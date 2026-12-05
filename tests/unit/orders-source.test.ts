import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderDataError } from '@/lib/data/orders'
import { OwnedAuthenticationUnavailable } from '@/lib/auth/owned-principal'

const mocks = vi.hoisted(() => ({ effective: vi.fn(), legacy: vi.fn(), cookie: vi.fn(), transaction: vi.fn(),
  capabilities: vi.fn(), stripe: vi.fn(), analytics: vi.fn(), rate: vi.fn(),customer:vi.fn() }))
vi.mock('@/lib/auth/owned-customer-runtime',()=>({getOwnedCustomer:mocks.customer}))
vi.mock('@/lib/get-effective-tenant', () => ({ getEffectiveTenant: mocks.effective }))
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.cookie, createServiceClient: mocks.legacy }))
vi.mock('@/lib/tenant-plan', () => ({ getTenantCapabilities: mocks.capabilities }))
vi.mock('@/lib/stripe', () => ({ isStripeEnabled: mocks.stripe }))
vi.mock('@/lib/analytics/server', () => ({ recordTrustedOrderAnalyticsEvent: mocks.analytics }))
vi.mock('@/lib/data/orders-runtime', () => ({ withOwnedOrders: mocks.transaction }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rate, getClientIp: () => '127.0.0.1' }))
vi.mock('@/lib/observability/with-api', () => ({ withApi: (_: string, handler: unknown) => handler }))
vi.mock('@/lib/observability/log', () => ({ log: { error: vi.fn() } }))

import { POST as POSTRoute, GET as GETRoute } from '@/app/api/orders/route'
import { PATCH } from '@/app/api/orders/[id]/route'
const tenantId = randomUUID(), productId = randomUUID(), menuId = randomUUID(), id = randomUUID(), foreign = randomUUID()
const settings = { orders_enabled: true, currency: null, country: 'US' }
const caps = { kds: true, waiterOrdering: true, guestOrdering: true, dineIn: true, tips: true, itemNotes: true, ingredientCustomization: true }
const result = <T>(data: T) => ({ data, error: null })
const repository = {
  tenantSettings: vi.fn(), capabilities: vi.fn(), stripeEnabled: vi.fn(), products: vi.fn(), optionGroups: vi.fn(),
  ingredients: vi.fn(), deliveryZones: vi.fn(), create: vi.fn(), list: vi.fn(), move: vi.fn(), recordAnalytics: vi.fn(), taxPromo: vi.fn(), deliveryRules: vi.fn(), checkoutFields: vi.fn(), contactReady: vi.fn(), recordContact: vi.fn(), recordTaxPromo: vi.fn(), scheduling: vi.fn(), recordScheduledFor: vi.fn(),
  table: vi.fn(), location: vi.fn(), lockSharedCheck: vi.fn(), attachSharedCheck: vi.fn(), attachTerminalAttempt: vi.fn(), attachPixAttempt: vi.fn(), staffNeedsSharedCheck: vi.fn(),
}
const input = { tenant_id: tenantId, customer_name: 'Guest', customer_phone: '5550100200', items: [{ product_id: productId, quantity: 2, unit_price: 0.01, product_name: 'Forged label' }] }
const request = (body: unknown, path = '/api/orders', method = 'POST') => new Request(`http://localhost${path}`, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json','Idempotency-Key': 'offline-checkout-key' } })
const POST = (body: unknown) => POSTRoute(request(body), undefined)
const GET = () => GETRoute(new Request('http://localhost/api/orders'), undefined)

beforeEach(() => {
  vi.stubEnv('OWNED_ORDER_DATA_ENABLED','true')
  vi.stubEnv('OWNED_PAYMENT_DATA_ENABLED','true')
  mocks.rate.mockResolvedValue({ ok: true }); mocks.effective.mockResolvedValue(null)
  mocks.cookie.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: null } }) } })
  mocks.legacy.mockImplementation(() => { throw Error('Legacy order data must not be used') })
  mocks.capabilities.mockImplementation(() => { throw Error('Legacy plan source must not be used') })
  mocks.stripe.mockImplementation(() => { throw Error('Legacy payment source must not be used') })
  mocks.transaction.mockImplementation(async (_tenant: string, _write: boolean, operation: (repo: unknown) => unknown) => operation(repository))
  repository.tenantSettings.mockResolvedValue(result({ id: tenantId, is_active: true, tenant_settings: settings }))
  repository.capabilities.mockResolvedValue(caps); repository.stripeEnabled.mockResolvedValue(false)
  repository.products.mockResolvedValue(result([{ id: productId, tenant_id: tenantId, name: 'Database dish', price: 10,
    is_available: true, menu_id: menuId, menus: { id: menuId, is_active: true, is_private: false, price_multiplier: 1.25 } }]))
  repository.optionGroups.mockResolvedValue(result([])); repository.ingredients.mockResolvedValue(result([]))
  repository.create.mockResolvedValue(result({ id, status: 'pending', total: 25, order_type: 'dine_in', replayed: false }))
  repository.list.mockResolvedValue(result([{ id, tenant_id: tenantId, total: 25, currency: null, order_items: [] }]))
  repository.move.mockResolvedValue({ id, status: 'preparing' })
  repository.deliveryRules.mockResolvedValue({ ready: false, zonesOnly: false, minByZone: {} })
  repository.checkoutFields.mockResolvedValue({ name: 'required', email: 'optional' })
  repository.contactReady.mockResolvedValue(false)
  repository.taxPromo.mockResolvedValue({ ready: false, taxBps: 0, promo: null })
  repository.scheduling.mockResolvedValue({ ready: false, enabled: false, hours: null, timeZone: null, prepMinutes: 0, maxNoticeMinutes: 0 })
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

describe('owned orders route source selection', () => {
  describe('staff Pix counter sale', () => {
    const locationId = randomUUID()
    const pixInput = { ...input, order_type: 'pickup', location_id: locationId, counter_pix: true }

    beforeEach(() => {
      vi.stubEnv('OWNED_AUTH_ENABLED', 'true')
      vi.stubEnv('POS_CASH_PILOTS', `${tenantId}:${locationId}`)
      vi.stubEnv('POS_PIX_SANDBOX_PORT', '4511')
      vi.stubEnv('POS_PIX_SANDBOX_PILOTS', `${tenantId}:${locationId}`)
      mocks.effective.mockResolvedValue({ tenantId, role: 'store-staff' })
      repository.tenantSettings.mockResolvedValue(result({ id: tenantId, tenant_settings: { ...settings, country: 'BR', currency: 'BRL' } }))
      repository.location.mockResolvedValue(result({ id: locationId }))
      repository.capabilities.mockResolvedValue({ ...caps, pickup: true })
      repository.create.mockResolvedValue(result({ id, status: 'awaiting_payment', total: 25, order_type: 'pickup', replayed: false }))
    })

    it('reserves the catalog-priced BRL order in the same transaction and avoids guest payment creation', async () => {
      const response = await POST(pixInput)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ id, status: 'awaiting_payment', total: 25, counter_pix: true, requires_payment: false })
      expect(repository.create.mock.calls[0][0]).toMatchObject({ customer_id: null, status: 'awaiting_payment', currency: 'BRL', total: 25 })
      expect(repository.attachPixAttempt).toHaveBeenCalledWith(id, locationId, false)
      expect(mocks.transaction).toHaveBeenCalledTimes(1)
      expect(repository.stripeEnabled).not.toHaveBeenCalled()
    })

    it('rejects guests, multiple tenders and countries outside the Pix pilot', async () => {
      expect((await POST({ ...pixInput, counter_terminal: true })).status).toBe(400)
      mocks.effective.mockResolvedValueOnce(null)
      expect((await POST(pixInput)).status).toBe(403)
      repository.tenantSettings.mockResolvedValueOnce(result({ id: tenantId, tenant_settings: { ...settings, country: 'US', currency: 'BRL' } }))
      expect((await POST(pixInput)).status).toBe(403)
      expect(repository.create).not.toHaveBeenCalled()
    })

    it('reuses the original Pix reservation on an exact order replay', async () => {
      repository.create.mockResolvedValue(result({ id, status: 'paid', total: 25, order_type: 'pickup', replayed: true }))
      expect((await POST(pixInput)).status).toBe(200)
      expect(repository.attachPixAttempt).toHaveBeenCalledWith(id, locationId, true)
    })
  })

  describe('staff Terminal counter sale', () => {
    const locationId = randomUUID()
    const terminalInput = { ...input, order_type: 'pickup', location_id: locationId, counter_terminal: true }

    beforeEach(() => {
      vi.stubEnv('OWNED_AUTH_ENABLED', 'true')
      vi.stubEnv('POS_CASH_PILOTS', `${tenantId}:${locationId}`)
      vi.stubEnv('POS_TERMINAL_SANDBOX_PORT', '4510')
      vi.stubEnv('POS_TERMINAL_SANDBOX_PILOTS', `${tenantId}:${locationId}:tml_rehearsal:tmr_rehearsal`)
      mocks.effective.mockResolvedValue({ tenantId, role: 'store-staff' })
      repository.tenantSettings.mockResolvedValue(result({ id: tenantId, tenant_settings: { ...settings, currency: 'USD' } }))
      repository.location.mockResolvedValue(result({ id: locationId }))
      repository.capabilities.mockResolvedValue({ ...caps, pickup: true })
      repository.create.mockResolvedValue(result({ id, status: 'awaiting_payment', total: 25, order_type: 'pickup', replayed: false }))
    })

    it('reserves a catalog-priced USD order in the same transaction and leaves it awaiting card payment', async () => {
      const response = await POST(terminalInput)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ id, status: 'awaiting_payment', total: 25, counter_terminal: true, requires_payment: false })
      expect(repository.create.mock.calls[0][0]).toMatchObject({ customer_id: null, status: 'awaiting_payment', currency: 'USD', total: 25 })
      expect(repository.attachTerminalAttempt).toHaveBeenCalledWith(id, locationId,
        expect.objectContaining({ readerId: 'tmr_rehearsal', stripeLocationId: 'tml_rehearsal' }), false)
      expect(mocks.transaction).toHaveBeenCalledTimes(1)
      expect(repository.stripeEnabled).not.toHaveBeenCalled()
    })

    it('rejects guest requests and locations outside the US/USD pilot before creating an order', async () => {
      mocks.effective.mockResolvedValueOnce(null)
      expect((await POST(terminalInput)).status).toBe(403)
      repository.tenantSettings.mockResolvedValueOnce(result({ id: tenantId, tenant_settings: { ...settings, country: 'BR', currency: 'BRL' } }))
      expect((await POST(terminalInput)).status).toBe(403)
      vi.stubEnv('OWNED_PAYMENT_DATA_ENABLED', 'false')
      expect((await POST(terminalInput)).status).toBe(403)
      expect(repository.create).not.toHaveBeenCalled()
      expect(repository.attachTerminalAttempt).not.toHaveBeenCalled()
    })

    it('uses the existing reservation when recovery replays the same staff sale', async () => {
      repository.create.mockResolvedValue(result({ id, status: 'paid', total: 25, order_type: 'pickup', replayed: true }))
      expect((await POST(terminalInput)).status).toBe(200)
      expect(repository.attachTerminalAttempt).toHaveBeenCalledWith(id, locationId, expect.any(Object), true)
    })
  })

  describe('shared table check checkout', () => {
    const tableId = randomUUID(), locationId = randomUUID(), checkId = randomUUID()
    const token = 'x'.repeat(32)
    const tableInput = { ...input, order_type: 'dine_in', table_id: tableId, location_id: locationId }

    beforeEach(() => {
      vi.stubEnv('OWNED_AUTH_ENABLED', 'true')
      vi.stubEnv('POS_CASH_PILOTS', `${tenantId}:${locationId}`)
      vi.stubEnv('POS_TABLE_CHECK_PILOTS', `${tenantId}:${locationId}`)
      repository.tenantSettings.mockResolvedValue(result({ id: tenantId, is_active: true, tenant_settings: { ...settings, currency: 'USD' } }))
      repository.table.mockResolvedValue(result({ id: tableId, name: 'Table 4', location_id: locationId }))
      repository.location.mockResolvedValue(result({ id: locationId }))
      repository.stripeEnabled.mockResolvedValue(true)
      repository.lockSharedCheck.mockResolvedValue({ id: checkId, currency: 'USD', locationId, closedAt: null })
    })

    it('adds a valid invited guest round to the check using the catalog and a single kitchen order', async () => {
      const response = await POST({ ...tableInput, table_check_token: token })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ id, total: 25, requires_payment: false, on_table_check: true })
      expect(repository.lockSharedCheck).toHaveBeenCalledWith({
        checkId: undefined, token, tableId, locationId, replayKey: 'offline-checkout-key',
      })
      expect(repository.create.mock.calls[0][0]).toMatchObject({ status: 'pending', table_id: tableId, total: 25 })
      expect(repository.attachSharedCheck).toHaveBeenCalledWith(id, checkId, false)
      expect(repository.stripeEnabled).not.toHaveBeenCalled()
    })

    it('denies a guest supplying a staff-only check reference or an expired invitation', async () => {
      const denied = await POST({ ...tableInput, table_check_id: checkId })
      expect(denied.status).toBe(409)
      expect(repository.lockSharedCheck).not.toHaveBeenCalled()
      repository.lockSharedCheck.mockRejectedValue(new OrderDataError(409, 'This table check is closed'))
      const closed = await POST({ ...tableInput, table_check_token: token })
      expect(closed.status).toBe(409)
      expect(await closed.json()).toMatchObject({ code: 'table_check_unavailable' })
      expect(repository.create).not.toHaveBeenCalled()
    })

    it('keeps plain guest checkout online and requires a current check for a waiter when the table already has one', async () => {
      const guest = await POST(tableInput)
      expect(await guest.json()).toMatchObject({ requires_payment: true })
      expect(repository.attachSharedCheck).not.toHaveBeenCalled()
      mocks.effective.mockResolvedValue({ tenantId, role: 'store-staff' })
      repository.staffNeedsSharedCheck.mockResolvedValue(true)
      const staleWaiter = await POST(tableInput)
      expect(staleWaiter.status).toBe(409)
      const attached = await POST({ ...tableInput, table_check_id: checkId })
      expect(attached.status).toBe(200)
      expect(repository.attachSharedCheck).toHaveBeenCalledWith(id, checkId, false)
    })
  })

  it('keeps native UUID order ownership while requiring current phone evidence for private menus',async()=>{
    vi.stubEnv('OWNED_AUTH_ENABLED','true');mocks.customer.mockResolvedValue({userId:foreign,phoneE164:null})
    expect((await POST(input)).status).toBe(200)
    expect(repository.create.mock.calls[0][0].customer_id).toBe(foreign);expect(repository.create.mock.calls[0][2]).toBe(foreign)
    repository.products.mockResolvedValue(result([{id:productId,tenant_id:tenantId,name:'Private',price:10,is_available:true,menu_id:menuId,menus:{id:menuId,is_active:true,is_private:true,price_multiplier:1.25}}]))
    expect((await POST(input)).status).toBe(403)
    mocks.customer.mockResolvedValue({userId:foreign,phoneE164:'+15551234567'})
    expect((await POST(input)).status).toBe(200)
    expect(mocks.cookie).not.toHaveBeenCalled();expect(mocks.legacy).not.toHaveBeenCalled()
  })
  it('does not downgrade unavailable native customer identity to anonymous checkout',async()=>{
    vi.stubEnv('OWNED_AUTH_ENABLED','true');mocks.customer.mockRejectedValue(new OwnedAuthenticationUnavailable())
    expect((await POST(input)).status).toBe(503);expect(repository.create).not.toHaveBeenCalled();expect(mocks.cookie).not.toHaveBeenCalled()
  })
  it('keeps catalog pricing and atomic payload construction on the owned source without legacy data factories', async () => {
    const response = await POST(input)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id, total: 25, requires_payment: false })
    const [order, items, customer] = repository.create.mock.calls[0]
    expect(order).toMatchObject({ tenant_id: tenantId, customer_id: null, total: 25, subtotal: 25, currency: null, idempotency_key: 'offline-checkout-key' })
    expect(order.request_fingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(items[0]).toMatchObject({ product_id: productId, product_name: 'Database dish', unit_price: 12.5, quantity: 2 })
    expect(customer).toBeNull()
    expect(mocks.legacy).not.toHaveBeenCalled(); expect(mocks.capabilities).not.toHaveBeenCalled(); expect(mocks.stripe).not.toHaveBeenCalled()
  })
  it('retains Stripe-required state and refuses unavailable/private items without an exact verified session', async () => {
    repository.stripeEnabled.mockResolvedValue(true)
    await POST(input)
    expect(repository.create.mock.calls[0][0].status).toBe('awaiting_payment')
    repository.products.mockResolvedValue(result([{ id: productId, name: 'Dish', price: 10, is_available: true, menus: { id: menuId, is_active: true, is_private: true } }]))
    expect((await POST(input)).status).toBe(403)
    expect(repository.create).toHaveBeenCalledTimes(1)
  })
  it('refuses Stripe-required owned orders until the matching payment store is enabled',async()=>{
    vi.stubEnv('OWNED_PAYMENT_DATA_ENABLED','false')
    repository.stripeEnabled.mockResolvedValue(true)
    expect((await POST(input)).status).toBe(503)
    expect(repository.create).not.toHaveBeenCalled();expect(mocks.legacy).not.toHaveBeenCalled()
  })
  it('asks for the name and email as the restaurant set them, and never stores a field it does not ask for', async () => {
    repository.capabilities.mockResolvedValue({ ...caps, guestOrdering: true })
    repository.checkoutFields.mockResolvedValue({ name: 'optional', email: 'required' })
    const noEmail = await POST({ ...input, customer_name: '' })
    expect(noEmail.status).toBe(400)
    expect(await noEmail.json()).toMatchObject({ code: 'email_required' })
    expect(repository.create).not.toHaveBeenCalled()
    expect((await POST({ ...input, customer_name: '', customer_email: 'ana@example.com' })).status).toBe(200)
    expect(repository.create.mock.calls[0][0].customer_name).toBe('')
    repository.checkoutFields.mockResolvedValue({ name: 'hidden', email: 'optional' })
    expect((await POST({ ...input, customer_name: 'Typed anyway' })).status).toBe(200)
    expect(repository.create.mock.calls[1][0].customer_name).toBe('')
    repository.checkoutFields.mockResolvedValue({ name: 'required', email: 'optional' })
    const noName = await POST({ ...input, customer_name: ' ' })
    expect(noName.status).toBe(400)
    expect(await noName.json()).toMatchObject({ code: 'name_required' })
  })
  it('refuses ambiguous overlapping delivery fees instead of depending on restore row ordering', async () => {
    repository.capabilities.mockResolvedValue({ ...caps,delivery: true })
    repository.deliveryZones.mockResolvedValue(result([{ id: randomUUID(),fee_cents:100,zipcode_prefixes:['017'] },{ id: randomUUID(),fee_cents:200,zipcode_prefixes:['01702'] }]))
    expect((await POST({ ...input,order_type:'delivery',delivery_street:'Fixture street',delivery_zipcode:'01702' })).status).toBe(503)
    expect(repository.create).not.toHaveBeenCalled()
  })
  it('blocks selected tied reset/add option pricing before the RPC, and accepts explicit distinct positions', async () => {
    const additive=randomUUID(),reset=randomUUID(),a=randomUUID(),b=randomUUID()
    const groups=[
      { id:additive,product_id:productId,name:'Extras',position:0,type:'multiple',product_options:[{ id:a,name:'Extra',base_price:null,price_modifier:2,is_available:true }] },
      { id:reset,product_id:productId,name:'Size',position:0,type:'single',product_options:[{ id:b,name:'Large',base_price:20,price_modifier:0,is_available:true }] },
    ]
    repository.optionGroups.mockResolvedValue(result(groups))
    const payload={ ...input,items:[{ ...input.items[0],editor_state:{ multiSelections:{ [additive]:[a] },singleSelections:{ [reset]:b } } }] }
    expect((await POST(payload)).status).toBe(503)
    expect(repository.create).not.toHaveBeenCalled()
    repository.optionGroups.mockResolvedValue(result([groups[0],{ ...groups[1],position:1 }]))
    expect((await POST(payload)).status).toBe(200)
    expect(repository.create.mock.calls[0][1][0].unit_price).toBe(25)
  })
  it('keeps authenticated tenant context for KDS and kitchen writes and never trusts a body tenant', async () => {
    mocks.effective.mockResolvedValue({ tenantId, role: 'store-staff' })
    expect((await GET()).status).toBe(200)
    expect(repository.list.mock.calls[0][0]).toEqual({ tenantId, role: 'store-staff' })
    expect((await PATCH(request({ status: 'preparing', tenant_id: foreign }, `/api/orders/${id}`, 'PATCH'), { params: Promise.resolve({ id }) })).status).toBe(200)
    expect(repository.move).toHaveBeenCalledWith({ tenantId, role: 'store-staff' },id,'preparing')
    expect(mocks.legacy).not.toHaveBeenCalled(); expect(mocks.analytics).not.toHaveBeenCalled()
  })
  it('preserves anonymous/customer denials and fails closed without a legacy fallback', async () => {
    expect((await GET()).status).toBe(401)
    mocks.effective.mockResolvedValue({ tenantId, role: 'customer' })
    expect((await GET()).status).toBe(403)
    mocks.effective.mockResolvedValue({ tenantId, role: 'store-admin' })
    mocks.transaction.mockRejectedValue(new OrderDataError(503,'Order service is unavailable'))
    expect((await GET()).status).toBe(503)
    expect(mocks.legacy).not.toHaveBeenCalled()
  })
})
