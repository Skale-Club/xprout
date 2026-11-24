import type { AdminMenuQuery } from './admin-menus'
import { assertPosAllowed, savePosConnection } from './pos'
import { PosError, type PosActor } from '../pos/types'
import { posNonceHash, type PosOAuthState } from '../pos/security'

export type PosSessionActor = PosActor & { sessionHash: string }
function matches(actor: PosSessionActor, state: PosOAuthState) {
  if ((state.provider ?? 'square') !== 'square' || actor.actorId !== state.actorId || actor.tenantId !== state.tenantId || actor.sessionHash !== state.sessionHash) throw new PosError(400, 'invalid_oauth_state', 'Connect your POS from the same signed-in session')
}
export async function createPosOAuthAttempt(query: AdminMenuQuery, actor: PosSessionActor, state: PosOAuthState) {
  matches(actor, state); await assertPosAllowed(query, actor, 'square', true)
  const count = Number((await query(`SELECT count(*)::int AS n FROM public.pos_oauth_attempts WHERE tenant_id=$1 AND created_at>now()-interval '1 hour'`, [actor.tenantId])).rows[0]?.n ?? 0)
  if (count >= 20) throw new PosError(429, 'oauth_rate_limit', 'Too many connection attempts; try again later')
  await query(`UPDATE public.pos_oauth_attempts SET grant_ciphertext=NULL,state='failed' WHERE provider='square' AND tenant_id=$1 AND expires_at<=now() AND state NOT IN ('complete','failed')`, [actor.tenantId])
  await query(`INSERT INTO public.pos_oauth_attempts(nonce_hash,tenant_id,actor_id,session_hash,expires_at,provider) VALUES($1,$2,$3,$4,$5,'square')`, [posNonceHash(state.nonce), actor.tenantId, actor.actorId, actor.sessionHash, new Date(state.expiresAt)])
}
export async function claimPosOAuthAttempt(query: AdminMenuQuery, actor: PosSessionActor, state: PosOAuthState) {
  matches(actor, state); await assertPosAllowed(query, actor, 'square', true)
  const result = await query(`UPDATE public.pos_oauth_attempts SET state='exchanging' WHERE provider='square' AND nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND state='new' AND expires_at>now() RETURNING nonce_hash`, [posNonceHash(state.nonce), actor.tenantId, actor.actorId, actor.sessionHash])
  if (result.rows.length !== 1) throw new PosError(400, 'oauth_replayed', 'This connection attempt was already used or expired; start again')
}
export async function storePosOAuthGrant(query: AdminMenuQuery, actor: PosSessionActor, nonceHash: string, ciphertext: string) {
  await assertPosAllowed(query, actor, 'square', true)
  const result = await query(`UPDATE public.pos_oauth_attempts SET state='locations',grant_ciphertext=$5 WHERE provider='square' AND nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND state='exchanging' AND expires_at>now() RETURNING nonce_hash`, [nonceHash, actor.tenantId, actor.actorId, actor.sessionHash, ciphertext])
  if (result.rows.length !== 1) throw new PosError(400, 'oauth_expired', 'Connection setup expired; start again')
}
export async function pendingPosOAuthGrant(query: AdminMenuQuery, actor: PosSessionActor, nonceHash: string, claim = false) {
  if (!/^[a-f0-9]{64}$/.test(nonceHash)) throw new PosError(400, 'invalid_attempt', 'Invalid connection attempt')
  await assertPosAllowed(query, actor, 'square', claim)
  const parameters = [nonceHash, actor.tenantId, actor.actorId, actor.sessionHash]
  const result = claim ? await query(`UPDATE public.pos_oauth_attempts SET state='selecting' WHERE provider='square' AND nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND state='locations' AND expires_at>now() RETURNING grant_ciphertext`, parameters)
    : await query(`SELECT grant_ciphertext FROM public.pos_oauth_attempts WHERE provider='square' AND nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND state='locations' AND expires_at>now()`, parameters)
  if (result.rows.length !== 1 || typeof result.rows[0].grant_ciphertext !== 'string') throw new PosError(400, 'oauth_expired', 'Connection setup expired or is in progress; start again')
  return String(result.rows[0].grant_ciphertext)
}
export async function finishPosOAuthLocation(query: AdminMenuQuery, actor: PosSessionActor, nonceHash: string, connection: { merchantId: string; locationId: string; name: string; currency: string; ciphertext: string }) {
  await assertPosAllowed(query, actor, 'square', true)
  const result = await query(`UPDATE public.pos_oauth_attempts SET state='complete',grant_ciphertext=NULL WHERE provider='square' AND nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND state='selecting' AND expires_at>now() RETURNING nonce_hash`, [nonceHash, actor.tenantId, actor.actorId, actor.sessionHash])
  if (result.rows.length !== 1) throw new PosError(400, 'oauth_expired', 'Connection setup expired; start again')
  await savePosConnection(query, actor, 'square', connection)
}
export async function releasePosOAuthLocation(query: AdminMenuQuery, actor: PosSessionActor, nonceHash: string) {
  await query(`UPDATE public.pos_oauth_attempts SET state='locations' WHERE provider='square' AND nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND state='selecting' AND expires_at>now()`, [nonceHash, actor.tenantId, actor.actorId, actor.sessionHash])
}
