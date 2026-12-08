import { describe, expect, it, vi } from 'vitest'
import type { AdminMenuQuery } from '@/lib/data/admin-menus'
import { claimPosOAuthAttempt, createPosOAuthAttempt, finishPosOAuthLocation, pendingPosOAuthGrant, storePosOAuthGrant, type PosSessionActor } from '@/lib/data/pos-oauth'
import { posNonceHash, signPosOAuthState, verifyPosOAuthState, signCloverOAuthState, verifyCloverOAuthState } from '@/lib/pos/security'

const tenantId = 'f22bff67-bd50-4cee-9cf5-3d209c3abac7'
const actorId = 'd66eaa92-ae09-44aa-9f36-f9efaf0b1b1d'
const differentId = '2d475e11-e900-4421-9bea-3f03e3b27fdb'
const sessionHash = '0c'.repeat(32)
const actor: PosSessionActor = { actorId, tenantId, role: 'store-admin', sessionHash }
const identity = { actorId, tenantId, sessionHash }
const env = { POS_ENCRYPTION_KEY: 'ab'.repeat(32) } as unknown as NodeJS.ProcessEnv
const now = Date.UTC(2026, 10, 24, 11, 0, 0)
const stateLifetime = 10 * 60_000
const credentialCiphertext = 'encrypted-seller-grant-fixture'

type QueryOverride = (text: string, values: unknown[]) => Record<string, unknown>[] | undefined
function database(override: QueryOverride, providers = ['square']) {
  return vi.fn<AdminMenuQuery>(async (text, values = []) => {
    if (/from public\.profiles p\b/i.test(text)) {
      return { rows: values[0] === actorId ? [{ id: actorId, role: actor.role, tenant_id: tenantId, disabled_at: null, must_change_password: false }] : [] }
    }
    if (/to_regclass\(/i.test(text)) return { rows: [{ ready: true }] }
    if (/from public\.tenants\b/i.test(text)) return { rows: values[0] === tenantId ? [{ id: tenantId }] : [] }
    if (/from public\.pos_tenant_access\b/i.test(text)) return { rows: values[0] === tenantId ? [{ providers }] : [] }
    const rows = override(text, values)
    if (rows !== undefined) return { rows }
    throw new Error(`Unexpected fixture query: ${text}`)
  })
}

describe('signed Square OAuth state', () => {
  it('round-trips the actor, tenant and session with a fresh nonce', () => {
    const first = signPosOAuthState(identity, env, now)
    const second = signPosOAuthState(identity, env, now)

    expect(verifyPosOAuthState(first.encoded, env, now + 1)).toEqual({ ...identity, nonce: first.value.nonce, expiresAt: now + stateLifetime })
    expect(second.value.nonce).not.toBe(first.value.nonce)
    expect(posNonceHash(first.value.nonce)).toMatch(/^[a-f0-9]{64}$/)
    expect(posNonceHash(second.value.nonce)).not.toBe(posNonceHash(first.value.nonce))
    expect(() => signPosOAuthState({ ...identity, sessionHash: 'raw-session-cookie' }, env, now)).toThrow('Sign in again')
  })

  it('refuses tampered identity, signature, signing key and malformed state', () => {
    const signed = signPosOAuthState(identity, env, now)
    const [body, signature] = signed.encoded.split('.')
    const modifiedBody = Buffer.from(JSON.stringify({ ...signed.value, tenantId: differentId })).toString('base64url')
    const modifiedSignature = Buffer.from(signature, 'base64url')
    modifiedSignature[0] ^= 1
    for (const input of [`${modifiedBody}.${signature}`, `${body}.${modifiedSignature.toString('base64url')}`, `${signed.encoded}.extra`, '', 'x'.repeat(1025)]) {
      expect(() => verifyPosOAuthState(input, env, now)).toThrow('invalid or expired')
    }
    const differentKey = { POS_ENCRYPTION_KEY: 'cd'.repeat(32) } as unknown as NodeJS.ProcessEnv
    expect(() => verifyPosOAuthState(signed.encoded, differentKey, now)).toThrow('invalid or expired')
  })

  it('stops accepting a signed state at its expiry', () => {
    const signed = signPosOAuthState(identity, env, now)
    expect(verifyPosOAuthState(signed.encoded, env, now + stateLifetime - 1).nonce).toBe(signed.value.nonce)
    expect(() => verifyPosOAuthState(signed.encoded, env, now + stateLifetime)).toThrow('invalid or expired')
  })
})

describe('Clover OAuth state isolation', () => {
  it('keeps actor, tenant and session identifiers off the provider redirect', () => {
    const first = signCloverOAuthState(identity, env, now), second = signCloverOAuthState(identity, env, now)
    const clear = Buffer.from(first.encoded.split('.')[0], 'base64url').toString('utf8')
    expect(JSON.parse(clear)).toEqual({ provider: 'clover', nonce: first.value.nonce, expiresAt: now + stateLifetime })
    for (const privateId of Object.values(identity)) expect(clear).not.toContain(privateId)
    expect(first.value).toMatchObject({ ...identity, provider: 'clover' })
    expect(second.value.nonce).not.toBe(first.value.nonce)
  })
  it('separates provider signatures and refuses tampering or expiration', () => {
    const clover = signCloverOAuthState(identity, env, now), square = signPosOAuthState(identity, env, now)
    expect(verifyCloverOAuthState(clover.encoded, env, now)).toMatchObject({ provider: 'clover', nonce: clover.value.nonce })
    expect(() => verifyCloverOAuthState(square.encoded, env, now)).toThrow('invalid or expired')
    expect(() => verifyPosOAuthState(clover.encoded, env, now)).toThrow('invalid or expired')
    expect(() => verifyCloverOAuthState(clover.encoded, env, now + stateLifetime)).toThrow('invalid or expired')
    const [body, signature] = clover.encoded.split('.')
    expect(() => verifyCloverOAuthState(`${body.slice(0, -1)}A.${signature}`, env, now)).toThrow('invalid or expired')
    expect(() => verifyCloverOAuthState(clover.encoded, { POS_ENCRYPTION_KEY: 'cd'.repeat(32) } as unknown as NodeJS.ProcessEnv, now)).toThrow('invalid or expired')
  })
})

describe('Square OAuth state persistence', () => {
  it.each([
    ['tenant', { tenantId: differentId }],
    ['actor', { actorId: differentId }],
    ['browser session', { sessionHash: 'ee'.repeat(32) }],
  ] as const)('rejects a mismatched %s before any database access', async (_name, mismatch) => {
    const query = vi.fn<AdminMenuQuery>()
    const { value } = signPosOAuthState(identity, env, now)
    await expect(createPosOAuthAttempt(query, { ...actor, ...mismatch }, value)).rejects.toMatchObject({ status: 400, code: 'invalid_oauth_state' })
    await expect(claimPosOAuthAttempt(query, { ...actor, ...mismatch }, value)).rejects.toMatchObject({ status: 400, code: 'invalid_oauth_state' })
    expect(query).not.toHaveBeenCalled()
  })

  it('stores only the nonce digest and buckets attempts to the authorized restaurant', async () => {
    const { value } = signPosOAuthState(identity, env, now)
    const query = database((text, values) => {
      if (/count\(/i.test(text)) {
        expect(values).toEqual([tenantId])
        return [{ n: 0 }]
      }
      if (/^(update|insert into) public\.pos_oauth_attempts\b/i.test(text)) return []
      return undefined
    })
    await expect(createPosOAuthAttempt(query, actor, value)).resolves.toBeUndefined()
    const insert = query.mock.calls.find(([text]) => /^insert into public\.pos_oauth_attempts\b/i.test(text))
    expect(insert?.[1]).toEqual([posNonceHash(value.nonce), tenantId, actorId, sessionHash, new Date(value.expiresAt)])
    expect(JSON.stringify(query.mock.calls)).not.toContain(value.nonce)
  })

  it('does not consume an OAuth attempt if Square access has been withdrawn', async () => {
    const query = database(() => undefined, ['toast'])
    const { value } = signPosOAuthState(identity, env, now)
    await expect(claimPosOAuthAttempt(query, actor, value)).rejects.toMatchObject({ status: 403, code: 'provider_disabled' })
    expect(query.mock.calls.some(([text]) => /^update public\.pos_oauth_attempts\b/i.test(text))).toBe(false)
  })

  it('only allows one correctly scoped callback to claim the nonce', async () => {
    const { value } = signPosOAuthState(identity, env, now)
    const nonceHash = posNonceHash(value.nonce)
    let available = true
    const query = database((text, values) => {
      if (!/^update public\.pos_oauth_attempts\b/i.test(text)) return undefined
      expect(values).toEqual([nonceHash, tenantId, actorId, sessionHash])
      expect(text).toMatch(/\bstate\s*=\s*'new'/i)
      expect(text).toMatch(/\bexpires_at\s*>\s*now\(\)/i)
      expect(text).toMatch(/\breturning\s+nonce_hash/i)
      if (!available) return []
      available = false
      return [{ nonce_hash: nonceHash }]
    })

    const results = await Promise.allSettled([claimPosOAuthAttempt(query, actor, value), claimPosOAuthAttempt(query, actor, value)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 400, code: 'oauth_replayed' } })
  })

  it('requires the same OAuth attempt, tenant, actor and session when storing and claiming the grant', async () => {
    const { value } = signPosOAuthState(identity, env, now)
    const nonceHash = posNonceHash(value.nonce)
    let locationClaimed = false
    const query = database((text, values) => {
      if (!/^update public\.pos_oauth_attempts\b/i.test(text)) return undefined
      expect(values.slice(0, 4)).toEqual([nonceHash, tenantId, actorId, sessionHash])
      if (values.includes(credentialCiphertext)) return [{ nonce_hash: nonceHash }]
      expect(text).toMatch(/\bstate\s*=\s*'locations'/i)
      expect(text).toMatch(/\breturning\s+grant_ciphertext/i)
      if (locationClaimed) return []
      locationClaimed = true
      return [{ grant_ciphertext: credentialCiphertext }]
    })

    await expect(storePosOAuthGrant(query, actor, nonceHash, credentialCiphertext)).resolves.toBeUndefined()
    await expect(pendingPosOAuthGrant(query, actor, nonceHash, true)).resolves.toBe(credentialCiphertext)
    await expect(pendingPosOAuthGrant(query, actor, nonceHash, true)).rejects.toMatchObject({ status: 400, code: 'oauth_expired' })
  })

  it('does not create a connection if the location owner lost its selection claim', async () => {
    const { value } = signPosOAuthState(identity, env, now)
    const nonceHash = posNonceHash(value.nonce)
    const query = database((text, values) => {
      if (!/^update public\.pos_oauth_attempts\b/i.test(text)) return undefined
      expect(values).toEqual([nonceHash, tenantId, actorId, sessionHash])
      return []
    })
    await expect(finishPosOAuthLocation(query, actor, nonceHash, {
      merchantId: 'SQUARE-MERCHANT', locationId: 'SQUARE-LOCATION', name: 'Test Cafe', currency: 'USD', ciphertext: credentialCiphertext,
    })).rejects.toMatchObject({ status: 400, code: 'oauth_expired' })
    expect(query.mock.calls.some(([text]) => /^insert into public\.pos_connections\b/i.test(text))).toBe(false)
  })
})
