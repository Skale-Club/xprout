import {expect,it} from 'vitest'
import {isConnectedOrderPayment,stripeEventModeMatches} from '@/lib/billing/stripe-event-scope'
it('keeps connected account intents outside platform order authority',()=>{
 expect(isConnectedOrderPayment({type:'payment_intent.succeeded',account:'acct_other'})).toBe(true)
 expect(isConnectedOrderPayment({type:'payment_intent.succeeded'})).toBe(false)
 expect(isConnectedOrderPayment({type:'account.updated',account:'acct_other'})).toBe(false)
})
it('requires the configured provider mode including a signed mode claim',()=>{
 expect(stripeEventModeMatches({livemode:true},'sk_live_fixture')).toBe(true)
 expect(stripeEventModeMatches({livemode:false},'sk_live_fixture')).toBe(false)
 expect(stripeEventModeMatches({},'sk_live_fixture')).toBe(false)
 expect(stripeEventModeMatches({livemode:false},'sk_test_fixture')).toBe(true)
})
