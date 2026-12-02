import {afterEach,beforeEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({tenant:vi.fn(),play:vi.fn(),provider:vi.fn()}))
vi.mock('@/lib/get-effective-tenant',()=>({getEffectiveTenant:state.tenant}))
vi.mock('@/lib/google-play/request-context',()=>({isPlayMode:state.play}))
vi.mock('@/lib/observability/with-api',()=>({withApi:(_name:string,handler:unknown)=>handler}))
import {POST} from '@/app/api/admin/chat-addon/test-connection/route'
const tenant='1fdddd75-e42b-4281-9d11-489547415255'
beforeEach(()=>{vi.stubGlobal('fetch',state.provider);state.play.mockResolvedValue(false);state.tenant.mockResolvedValue({tenantId:tenant,role:'store-admin'});vi.stubEnv('PLAY_REVIEW_TENANT_ID',tenant)})
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetAllMocks()})
const request=()=>new Request('https://xprout.app/api/admin/chat-addon/test-connection',{method:'POST',body:JSON.stringify({api_key:'candidate',model:'candidate-model'})})
it('refuses review tenant probes before provider calls',async()=>{expect((await POST(request(),undefined)).status).toBe(403);expect(state.provider).not.toHaveBeenCalled()})
it('refuses Android probes for ordinary tenants before provider calls',async()=>{state.tenant.mockResolvedValue({tenantId:'a08e31df-98a7-4907-940f-aaf96b378cdc',role:'store-admin'});state.play.mockResolvedValue(true);expect((await POST(request(),undefined)).status).toBe(403);expect(state.provider).not.toHaveBeenCalled()})
it('preserves the existing ordinary web probe',async()=>{state.tenant.mockResolvedValue({tenantId:'a08e31df-98a7-4907-940f-aaf96b378cdc',role:'store-admin'});state.provider.mockResolvedValue(new Response('{}',{status:200}));expect((await POST(request(),undefined)).status).toBe(200);expect(state.provider).toHaveBeenCalledOnce()})
