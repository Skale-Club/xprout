import {afterEach,beforeEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({db:vi.fn(),publish:vi.fn(),record:vi.fn(),mail:vi.fn()}))
vi.mock('@/lib/data/admin-menus-runtime',()=>({ownedAdminTransaction:state.db}))
vi.mock('@/lib/tenant-effects/publish-pending',()=>({publishPendingNativeTenantEffects:state.publish}))
vi.mock('@/lib/data/tenant-effects-outbox',()=>({enqueueNativeTenantEffect:state.record}))
vi.mock('@/lib/orders/order-emails',()=>({orderEmailMode:()=>({send:true}),sendOrderEmail:state.mail}))
import {enqueueXphereSync} from '@/lib/xphere/queue'
import {getOwnedPaymentIntent} from '@/lib/orders/owned-payment-intent'
import {notifyOrderEmail} from '@/lib/orders/order-email-data'
const tenant='1fdddd75-e42b-4281-9d11-489547415255'
beforeEach(()=>{vi.stubEnv('PLAY_REVIEW_TENANT_ID',tenant);vi.stubEnv('PLAY_REVIEW_AUTH_ENABLED','false');vi.stubEnv('OWNED_AUTH_ENABLED','true');vi.stubEnv('OWNED_TENANT_EFFECTS_ENABLED','true')})
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks()})
it('never queues CRM for the pinned synthetic restaurant even when reviewer sign-in is disabled',async()=>{
 await enqueueXphereSync(tenant,'manual')
 expect(state.db).not.toHaveBeenCalled();expect(state.record).not.toHaveBeenCalled();expect(state.publish).not.toHaveBeenCalled()
})
it('blocks physical card intent before database/provider access for the sample restaurant only',async()=>{
 const gateway={retrieve:vi.fn(),create:vi.fn(),cancel:vi.fn()},access={read:vi.fn(),write:vi.fn()}
 await expect(getOwnedPaymentIntent({tenantId:tenant,orderId:'sample',amountDollars:10},gateway,access)).rejects.toMatchObject({status:403})
 expect(access.read).not.toHaveBeenCalled();expect(access.write).not.toHaveBeenCalled();expect(gateway.create).not.toHaveBeenCalled()
 access.read.mockRejectedValue(new Error('ordinary order reached'))
 await expect(getOwnedPaymentIntent({tenantId:'8e5d1937-d217-4796-8d8e-8e51728696a8',orderId:'sample',amountDollars:10},gateway,access)).rejects.toThrow('ordinary order reached')
})
it('never sends or looks up order mail recipients for the synthetic restaurant',async()=>{
 await notifyOrderEmail(tenant,'sample','received')
 expect(state.mail).not.toHaveBeenCalled();expect(state.db).not.toHaveBeenCalled()
})
