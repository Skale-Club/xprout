import { randomUUID } from 'node:crypto'
import { posNonceHash, type PosOAuthState } from '../pos/security'
import { PosError, type PosActor } from '../pos/types'
import type { AdminMenuQuery } from './admin-menus'
import { assertPosAllowed, savePosConnection } from './pos'
import type { PosSessionActor } from './pos-oauth'

const stateLifetimeMs = 10 * 60 * 1000
const merchantId = /^[A-Z0-9]{13}$/
const leaseId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
type CloverConnection = Parameters<typeof savePosConnection>[3]

function expired() {
  return new PosError(400, 'oauth_expired', 'Clover connection setup expired; start again')
}

function replayed() {
  return new PosError(400, 'oauth_replayed', 'This Clover connection attempt was already used or expired; start again')
}

function credentialChanged() {
  return new PosError(409, 'clover_credential_changed', 'The Clover connection changed; reload its status')
}

function stateValues(actor: PosSessionActor, state: PosOAuthState, allowExpired = false) {
  const now = Date.now()
  if (state.provider !== 'clover' || state.tenantId !== actor.tenantId || state.actorId !== actor.actorId
    || state.sessionHash !== actor.sessionHash || !/^[a-f0-9]{64}$/.test(state.sessionHash)
    || !/^[A-Za-z0-9_-]{32}$/.test(state.nonce) || !Number.isSafeInteger(state.expiresAt)
    || state.expiresAt <= 0 || state.expiresAt > now + stateLifetimeMs) {
    throw new PosError(400, 'invalid_oauth_state', 'Connect Clover from the same signed-in session')
  }
  if (!allowExpired && state.expiresAt <= now) throw expired()
  return [posNonceHash(state.nonce), actor.tenantId, actor.actorId, actor.sessionHash, new Date(state.expiresAt)]
}

/** Call inside the owned admin transaction that locks provider access. */
export async function createCloverOAuthAttempt(query: AdminMenuQuery, actor: PosSessionActor, state: PosOAuthState) {
  const values = stateValues(actor, state)
  await assertPosAllowed(query, actor, 'clover', true)
  // Share the tenant budget with Square. Authorization holds the tenant's
  // access row lock so simultaneous starts cannot each consume the last slot.
  const count = (await query(`SELECT count(*)::int AS n FROM public.pos_oauth_attempts
    WHERE tenant_id=$1 AND created_at>now()-interval '1 hour'`, [actor.tenantId])).rows[0]?.n
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new PosError(503, 'oauth_unavailable', 'Clover connection setup is unavailable')
  }
  if (count >= 20) throw new PosError(429, 'oauth_rate_limit', 'Too many connection attempts; try again later')
  await query(`UPDATE public.pos_oauth_attempts SET state='failed',grant_ciphertext=NULL
    WHERE tenant_id=$1 AND provider='clover' AND expires_at<=now() AND state IN ('new','exchanging')`, [actor.tenantId])
  const result = await query(`INSERT INTO public.pos_oauth_attempts(nonce_hash,tenant_id,actor_id,session_hash,expires_at,provider)
    SELECT $1::text,$2::uuid,$3::uuid,$4::text,$5::timestamptz,'clover' WHERE $5::timestamptz>now()
    ON CONFLICT(nonce_hash) DO NOTHING RETURNING nonce_hash`, values)
  if (result.rows.length !== 1) throw replayed()
}

export async function claimCloverOAuthAttempt(query: AdminMenuQuery, actor: PosSessionActor, state: PosOAuthState) {
  const values = stateValues(actor, state)
  await assertPosAllowed(query, actor, 'clover', true)
  const result = await query(`UPDATE public.pos_oauth_attempts SET state='exchanging'
    WHERE nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND expires_at=$5
      AND provider='clover' AND state='new' AND expires_at>now() RETURNING nonce_hash`, values)
  if (result.rows.length !== 1) throw replayed()
}

/** Keep this transition and savePosConnection in the caller's transaction. */
export async function finishCloverOAuthAttempt(query: AdminMenuQuery, actor: PosSessionActor, state: PosOAuthState, connection: CloverConnection) {
  const values = stateValues(actor, state)
  if (!merchantId.test(connection.merchantId) || connection.locationId !== connection.merchantId
    || !['USD', 'CAD'].includes(connection.currency)) {
    throw new PosError(422, 'clover_merchant_unverified', 'Choose a verified Clover Sandbox merchant')
  }
  await assertPosAllowed(query, actor, 'clover', true)
  const result = await query(`UPDATE public.pos_oauth_attempts SET state='complete',grant_ciphertext=NULL
    WHERE nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND expires_at=$5
      AND provider='clover' AND state='exchanging' AND expires_at>now() RETURNING nonce_hash`, values)
  if (result.rows.length !== 1) throw expired()
  await savePosConnection(query, actor, 'clover', connection)
}

export async function failCloverOAuthAttempt(query: AdminMenuQuery, actor: PosSessionActor, state: PosOAuthState) {
  const values = stateValues(actor, state, true)
  await assertPosAllowed(query, actor, 'clover', true)
  await query(`UPDATE public.pos_oauth_attempts SET state='failed',grant_ciphertext=NULL
    WHERE nonce_hash=$1 AND tenant_id=$2 AND actor_id=$3 AND session_hash=$4 AND expires_at=$5
      AND provider='clover' AND state='exchanging'`, values)
}

/** Commit this claim before using the provider's single-use refresh token. */
export async function claimCloverCredentialRefresh(query: AdminMenuQuery, actor: PosActor, revision: number, oldCiphertext: string) {
  await assertPosAllowed(query, actor, 'clover', true)
  const row = (await query(`SELECT revision,token_ciphertext,credential_refresh_lease_token,credential_refresh_lease_until,
    credential_refresh_lease_until>now() AS refresh_in_progress
    FROM public.pos_connections WHERE tenant_id=$1 AND provider='clover' AND active AND environment='sandbox' FOR UPDATE`, [actor.tenantId])).rows[0]
  if (!row || row.revision !== revision || row.token_ciphertext !== oldCiphertext) throw credentialChanged()
  if (row.credential_refresh_lease_token !== null || row.credential_refresh_lease_until !== null) {
    if (row.refresh_in_progress === true) throw new PosError(409, 'clover_refresh_busy', 'Clover authorization is already being renewed')
    // An expired lease still witnesses an attempted refresh. The provider
    // may have consumed the old token even if Xprout never saw a response.
    throw new PosError(409, 'clover_refresh_uncertain', 'Reconnect Clover after an uncertain authorization renewal')
  }
  const leaseToken = randomUUID()
  const result = await query(`UPDATE public.pos_connections SET credential_refresh_lease_token=$4,
    credential_refresh_lease_until=now()+interval '1 minute',updated_at=now()
    WHERE tenant_id=$1 AND provider='clover' AND active AND environment='sandbox' AND revision=$2 AND token_ciphertext=$3
      AND credential_refresh_lease_token IS NULL AND credential_refresh_lease_until IS NULL RETURNING credential_refresh_lease_token`,
  [actor.tenantId, revision, oldCiphertext, leaseToken])
  if (result.rows.length !== 1 || result.rows[0].credential_refresh_lease_token !== leaseToken) throw credentialChanged()
  return leaseToken
}

export async function finishCloverCredentialRefresh(query: AdminMenuQuery, actor: PosActor, result: {
  revision: number; previousCiphertext: string; leaseToken: string; merchantId: string; ciphertext: string
}) {
  if (!leaseId.test(result.leaseToken) || !merchantId.test(result.merchantId) || result.previousCiphertext === result.ciphertext) {
    throw credentialChanged()
  }
  await assertPosAllowed(query, actor, 'clover', true)
  const updated = await query(`UPDATE public.pos_connections SET token_ciphertext=$6,credential_refresh_lease_token=NULL,
    credential_refresh_lease_until=NULL,updated_at=now()
    WHERE tenant_id=$1 AND provider='clover' AND active AND environment='sandbox' AND revision=$2
      AND token_ciphertext=$3 AND credential_refresh_lease_token=$4 AND merchant_id=$5
      AND credential_refresh_lease_until>now() RETURNING revision`,
  [actor.tenantId, result.revision, result.previousCiphertext, result.leaseToken, result.merchantId, result.ciphertext])
  if (updated.rows.length !== 1 || updated.rows[0].revision !== result.revision) throw credentialChanged()
}
