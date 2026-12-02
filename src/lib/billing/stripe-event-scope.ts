/** Platform destination charges have no connected-account event envelope. */
export function isConnectedOrderPayment(event:{type:string;account?:string|null}):boolean {
  return event.type.startsWith('payment_intent.') && !!event.account
}
export function stripeEventModeMatches(event:{livemode?:boolean},key:string|undefined):boolean {
  const match=/^[sr]k_(live|test)_/.exec(key??'')
  return !match || event.livemode===(match[1]==='live')
}
