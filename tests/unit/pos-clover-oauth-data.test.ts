import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminMenuQuery } from '@/lib/data/admin-menus'
import {
  claimCloverCredentialRefresh, claimCloverOAuthAttempt, createCloverOAuthAttempt,
  failCloverOAuthAttempt, finishCloverCredentialRefresh, finishCloverOAuthAttempt,
} from '@/lib/data/pos-clover-oauth'
import type { PosSessionActor } from '@/lib/data/pos-oauth'
import { posNonceHash, type PosOAuthState } from '@/lib/pos/security'

const tenantId = 'f22bff67-bd50-4cee-9cf5-3d209c3abac7'
const anotherTenant = '2d475e11-e900-4421-9bea-3f03e3b27fdb'
const actorId = 'd66eaa92-ae09-44aa-9f36-f9efaf0b1b1d'
const sessionHash = 'a'.repeat(64)
const actor: PosSessionActor = { tenantId, actorId, sessionHash, role: 'store-admin' }
const clock = Date.UTC(2026, 10, 24)
const state: PosOAuthState = { provider: 'clover', tenantId, actorId, sessionHash, nonce: 'x'.repeat(32), expiresAt: clock + 600_000 }
const nonceHash = posNonceHash(state.nonce)
const currentCiphertext = 'c'.repeat(80)
const rotatedCiphertext = 'd'.repeat(80)
const merchantId = 'MERCHANT00001'
const otherMerchant = 'MERCHANT00002'
const verified = { merchantId, locationId: merchantId, name: 'Test cafe', currency: 'USD', ciphertext: rotatedCiphertext }

type Attempt = { provider: 'square' | 'clover'; phase: 'new' | 'exchanging' | 'complete' | 'failed'; deadline: number; hash: string }
type Connection = {
  revision: number; token_ciphertext: string; merchant_id: string; provider: 'square' | 'clover'; active: boolean;
  credential_refresh_lease_token: string | null; credential_refresh_lease_until: Date | null
}
function database(options: {
  hourlyAttempts?: number; attempt?: Attempt; connection?: Partial<Connection>; providers?: string[]; otherActive?: boolean;
} = {}) {
  let attempt = options.attempt ? { ...options.attempt } : null
  const connection: Connection = {
    revision: 3, token_ciphertext: currentCiphertext, merchant_id: merchantId, provider: 'clover', active: true,
    credential_refresh_lease_token: null, credential_refresh_lease_until: null,
    ...options.connection,
  }
  const query = vi.fn<AdminMenuQuery>(async (text, values = []) => {
    const sql = text.replace(/\s+/g, ' ').trim()
    if (/FROM public\.profiles p\b/i.test(sql)) return { rows: values[0] === actorId ? [{
      id: actorId, role: 'store-admin', tenant_id: tenantId, disabled_at: null, must_change_password: false,
    }] : [] }
    if (/to_regclass\(/i.test(sql)) return { rows: [{ ready: true }] }
    if (/FROM public\.tenants\b/i.test(sql)) return { rows: values[0] === tenantId ? [{ id: tenantId }] : [] }
    if (/FROM public\.pos_tenant_access\b/i.test(sql)) return { rows: values[0] === tenantId ? [{
      providers: options.providers ?? ['square', 'clover'],
    }] : [] }
    if (sql.includes('SELECT count(*)::int AS n')) return { rows: [{ n: options.hourlyAttempts ?? 0 }] }
    if (sql.startsWith('INSERT INTO public.pos_oauth_attempts')) {
      if (attempt?.hash === values[0] || +(values[4] as Date) <= Date.now()) return { rows: [] }
      attempt = { provider: 'clover', phase: 'new', deadline: +(values[4] as Date), hash: String(values[0]) }
      return { rows: [{ nonce_hash: attempt.hash }] }
    }
    if (sql.startsWith('UPDATE public.pos_oauth_attempts')) {
      if (!attempt || attempt.provider !== 'clover') return { rows: [] }
      if (sql.includes("state IN ('new','exchanging')")) {
        if (values[0] === tenantId && attempt.deadline <= Date.now() && ['new', 'exchanging'].includes(attempt.phase)) attempt.phase = 'failed'
        return { rows: [] }
      }
      if (values[0] !== attempt.hash || values[1] !== tenantId || values[2] !== actorId
        || values[3] !== sessionHash || +(values[4] as Date) !== attempt.deadline) return { rows: [] }
      if (sql.includes('expires_at>now()') && attempt.deadline <= Date.now()) return { rows: [] }
      if (sql.includes("SET state='exchanging'") && attempt.phase === 'new') attempt.phase = 'exchanging'
      else if (sql.includes("SET state='complete'") && attempt.phase === 'exchanging') attempt.phase = 'complete'
      else if (sql.includes("SET state='failed'") && attempt.phase === 'exchanging') attempt.phase = 'failed'
      else return { rows: [] }
      return { rows: [{ nonce_hash: attempt.hash }] }
    }
    if (sql.startsWith('SELECT provider FROM public.pos_connections')) {
      return { rows: options.otherActive ? [{ provider: 'square' }] : [] }
    }
    if (sql.startsWith('INSERT INTO public.pos_connections')) return { rows: [] }
    const matchingConnection = connection.active && connection.provider === 'clover' && values[0] === tenantId
    if (sql.startsWith('SELECT revision,token_ciphertext,credential_refresh_lease_token')) {
      return { rows: matchingConnection ? [{
        ...connection, refresh_in_progress: (connection.credential_refresh_lease_until?.getTime() ?? 0) > Date.now(),
      }] : [] }
    }
    if (sql.startsWith('UPDATE public.pos_connections')) {
      if (!matchingConnection || values[1] !== connection.revision || values[2] !== connection.token_ciphertext) return { rows: [] }
      if (sql.includes('SET credential_refresh_lease_token=$4')) {
        if (connection.credential_refresh_lease_token !== null || connection.credential_refresh_lease_until !== null) return { rows: [] }
        connection.credential_refresh_lease_token = String(values[3])
        connection.credential_refresh_lease_until = new Date(Date.now() + 60_000)
        return { rows: [{ credential_refresh_lease_token: connection.credential_refresh_lease_token }] }
      }
      if (values[3] !== connection.credential_refresh_lease_token || values[4] !== connection.merchant_id
        || (connection.credential_refresh_lease_until?.getTime() ?? 0) <= Date.now()) return { rows: [] }
      connection.token_ciphertext = String(values[5])
      connection.credential_refresh_lease_token = null
      connection.credential_refresh_lease_until = null
      return { rows: [{ revision: connection.revision }] }
    }
    throw new Error(`Unexpected fixture SQL: ${sql}`)
  })
  const statements = () => query.mock.calls.map(([sql, values = []]) => ({
    sql: sql.replace(/\s+/g, ' ').trim(), values,
  }))
  return { query, connection, statements, attempt: () => attempt }
}

beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(clock) })
afterEach(() => { vi.restoreAllMocks() })

describe('Clover OAuth attempts', () => {
  it('shares the tenant rate limit, locks provider access and stores a hashed nonce', async () => {
    const { query, statements } = database({ hourlyAttempts: 19 })
    await expect(createCloverOAuthAttempt(query, actor, state)).resolves.toBeUndefined()
    const access = statements().find(entry => entry.sql.includes('FROM public.pos_tenant_access'))
    expect(access).toMatchObject({ sql: expect.stringMatching(/WHERE tenant_id=\$1 FOR UPDATE/), values: [tenantId] })
    const count = statements().find(entry => entry.sql.includes('SELECT count(*)::int'))
    expect(count).toMatchObject({ sql: expect.stringMatching(/WHERE tenant_id=\$1 AND created_at>now\(\)-interval '1 hour'$/), values: [tenantId] })
    const insert = statements().find(entry => entry.sql.startsWith('INSERT INTO public.pos_oauth_attempts'))
    expect(insert?.sql).toContain("'clover' WHERE $5::timestamptz>now()")
    expect(insert?.values).toEqual([nonceHash, tenantId, actorId, sessionHash, new Date(state.expiresAt)])
    expect(insert?.values).not.toContain(state.nonce)
  })

  it('blocks another start after 20 tenant attempts across providers', async () => {
    const { query, statements } = database({ hourlyAttempts: 20 })
    await expect(createCloverOAuthAttempt(query, actor, state)).rejects.toMatchObject({ code: 'oauth_rate_limit' })
    expect(statements().some(entry => /^(UPDATE|INSERT)/.test(entry.sql))).toBe(false)
  })

  it.each([
    { provider: undefined }, { provider: 'square' as const }, { tenantId: anotherTenant },
    { actorId: anotherTenant }, { sessionHash: 'b'.repeat(64) }, { nonce: 'bad' },
    { expiresAt: clock + 600_001 },
  ])('rejects wrong provider, tenant, session, nonce or time bounds before SQL', async change => {
    const { query } = database()
    await expect(claimCloverOAuthAttempt(query, actor, { ...state, ...change })).rejects.toMatchObject({ code: 'invalid_oauth_state' })
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses a foreign tenant despite matching supplied state and caller fields', async () => {
    const { query, statements } = database()
    await expect(createCloverOAuthAttempt(query, { ...actor, tenantId: anotherTenant }, { ...state, tenantId: anotherTenant }))
      .rejects.toMatchObject({ status: 403 })
    expect(statements().some(entry => entry.sql.includes('public.pos_oauth_attempts'))).toBe(false)
  })

  it('blocks a disabled Clover grant before accessing its OAuth attempts', async () => {
    const { query, statements } = database({ providers: ['square'] })
    await expect(claimCloverOAuthAttempt(query, actor, state)).rejects.toMatchObject({ code: 'provider_disabled' })
    expect(statements().some(entry => entry.sql.startsWith('UPDATE public.pos_oauth_attempts'))).toBe(false)
  })

  it('binds the row to nonce, provider, tenant, actor, session and signed expiry, and claims once', async () => {
    const { query, statements } = database()
    await createCloverOAuthAttempt(query, actor, state)
    await expect(createCloverOAuthAttempt(query, actor, state)).rejects.toMatchObject({ code: 'oauth_replayed' })
    await expect(claimCloverOAuthAttempt(query, actor, { ...state, expiresAt: state.expiresAt - 1 }))
      .rejects.toMatchObject({ code: 'oauth_replayed' })
    await expect(claimCloverOAuthAttempt(query, actor, state)).resolves.toBeUndefined()
    await expect(claimCloverOAuthAttempt(query, actor, state)).rejects.toMatchObject({ code: 'oauth_replayed' })
    const claim = statements().find(entry => entry.sql.includes("SET state='exchanging'"))
    expect(claim?.sql).toMatch(/nonce_hash=\$1 AND tenant_id=\$2 AND actor_id=\$3 AND session_hash=\$4 AND expires_at=\$5 AND provider='clover' AND state='new' AND expires_at>now\(\)/)
  })

  it('cannot claim a legacy Square attempt or an expired Clover attempt', async () => {
    const square = database({ attempt: { provider: 'square', phase: 'new', deadline: state.expiresAt, hash: nonceHash } })
    await expect(claimCloverOAuthAttempt(square.query, actor, state)).rejects.toMatchObject({ code: 'oauth_replayed' })
    expect(square.attempt()?.phase).toBe('new')
    await expect(claimCloverOAuthAttempt(square.query, actor, { ...state, expiresAt: clock }))
      .rejects.toMatchObject({ code: 'oauth_expired' })
  })

  it('creates an authorized verified merchant connection after the exchanging transition without a location phase', async () => {
    const { query, statements, attempt } = database()
    await createCloverOAuthAttempt(query, actor, state)
    await expect(finishCloverOAuthAttempt(query, actor, state, verified)).rejects.toMatchObject({ code: 'oauth_expired' })
    expect(statements().some(entry => entry.sql.startsWith('INSERT INTO public.pos_connections'))).toBe(false)
    await claimCloverOAuthAttempt(query, actor, state)
    await expect(finishCloverOAuthAttempt(query, actor, state, { ...verified, locationId: otherMerchant }))
      .rejects.toMatchObject({ code: 'clover_merchant_unverified' })
    await expect(finishCloverOAuthAttempt(query, actor, state, verified)).resolves.toBeUndefined()
    expect(attempt()?.phase).toBe('complete')
    const transition = statements().findLastIndex(entry => entry.sql.includes("SET state='complete'"))
    const upsert = statements().findIndex(entry => entry.sql.startsWith('INSERT INTO public.pos_connections'))
    expect(upsert).toBeGreaterThan(transition)
    expect(statements()[upsert].values).toEqual([tenantId, 'clover', merchantId, merchantId, verified.name, 'USD', rotatedCiphertext, actorId])
    await expect(finishCloverOAuthAttempt(query, actor, state, verified)).rejects.toMatchObject({ code: 'oauth_expired' })
  })

  it('terminates an expired exchanging attempt and leaves it unavailable to later callbacks', async () => {
    const { query, attempt, statements } = database()
    await createCloverOAuthAttempt(query, actor, state)
    await claimCloverOAuthAttempt(query, actor, state)
    vi.mocked(Date.now).mockReturnValue(state.expiresAt + 1)
    await expect(finishCloverOAuthAttempt(query, actor, state, verified)).rejects.toMatchObject({ code: 'oauth_expired' })
    await expect(failCloverOAuthAttempt(query, actor, state)).resolves.toBeUndefined()
    expect(attempt()?.phase).toBe('failed')
    expect(statements().at(-1)?.sql).toMatch(/grant_ciphertext=NULL.*provider='clover' AND state='exchanging'/)
    vi.mocked(Date.now).mockReturnValue(clock)
    await expect(claimCloverOAuthAttempt(query, actor, state)).rejects.toMatchObject({ code: 'oauth_replayed' })
  })

  it('retains the shared one-active-provider rule when saving the verified connection', async () => {
    const { query, statements } = database({ otherActive: true })
    await createCloverOAuthAttempt(query, actor, state)
    await claimCloverOAuthAttempt(query, actor, state)
    await expect(finishCloverOAuthAttempt(query, actor, state, verified)).rejects.toMatchObject({ code: 'other_pos_connected' })
    expect(statements().some(entry => entry.sql.startsWith('INSERT INTO public.pos_connections'))).toBe(false)
  })
})

describe('Clover credential refresh lease', () => {
  it('claims an authorized current revision once and cannot reclaim after lease expiry', async () => {
    const { query, connection, statements } = database()
    const leaseToken = await claimCloverCredentialRefresh(query, actor, 3, currentCiphertext)
    expect(leaseToken).toMatch(/^[0-9a-f-]{36}$/)
    expect(connection.credential_refresh_lease_token).toBe(leaseToken)
    const lock = statements().find(entry => entry.sql.startsWith('SELECT revision,token_ciphertext'))
    expect(lock?.sql).toMatch(/tenant_id=\$1 AND provider='clover' AND active AND environment='sandbox' FOR UPDATE$/)
    const claim = statements().find(entry => entry.sql.includes('SET credential_refresh_lease_token=$4'))
    expect(claim?.values).toEqual([tenantId, 3, currentCiphertext, leaseToken])
    expect(claim?.sql).toMatch(/credential_refresh_lease_token IS NULL AND credential_refresh_lease_until IS NULL/)
    await expect(claimCloverCredentialRefresh(query, actor, 3, currentCiphertext)).rejects.toMatchObject({ code: 'clover_refresh_busy' })
    vi.mocked(Date.now).mockReturnValue(clock + 60_001)
    await expect(claimCloverCredentialRefresh(query, actor, 3, currentCiphertext)).rejects.toMatchObject({ code: 'clover_refresh_uncertain' })
    expect(statements().filter(entry => entry.sql.includes('SET credential_refresh_lease_token=$4'))).toHaveLength(1)
    expect(connection.token_ciphertext).toBe(currentCiphertext)
  })

  it('binds claim to provider, revision, old ciphertext and current tenant authorization', async () => {
    const { query, statements } = database()
    await expect(claimCloverCredentialRefresh(query, actor, 4, currentCiphertext)).rejects.toMatchObject({ code: 'clover_credential_changed' })
    await expect(claimCloverCredentialRefresh(query, actor, 3, rotatedCiphertext)).rejects.toMatchObject({ code: 'clover_credential_changed' })
    await expect(claimCloverCredentialRefresh(query, { ...actor, tenantId: anotherTenant }, 3, currentCiphertext)).rejects.toMatchObject({ status: 403 })
    const square = database({ connection: { provider: 'square' } })
    await expect(claimCloverCredentialRefresh(square.query, actor, 3, currentCiphertext)).rejects.toMatchObject({ code: 'clover_credential_changed' })
    expect(statements().some(entry => entry.sql.startsWith('UPDATE public.pos_connections'))).toBe(false)
  })

  it('clears both lease fields only on the matching successful refresh and keeps mapping revision', async () => {
    const { query, connection, statements } = database()
    const leaseToken = await claimCloverCredentialRefresh(query, actor, 3, currentCiphertext)
    const result = { revision: 3, previousCiphertext: currentCiphertext, leaseToken, merchantId, ciphertext: rotatedCiphertext }
    await expect(finishCloverCredentialRefresh(query, actor, { ...result, merchantId: otherMerchant }))
      .rejects.toMatchObject({ code: 'clover_credential_changed' })
    await expect(finishCloverCredentialRefresh(query, actor, result)).resolves.toBeUndefined()
    expect(connection).toMatchObject({
      token_ciphertext: rotatedCiphertext, revision: 3, credential_refresh_lease_token: null, credential_refresh_lease_until: null,
    })
    const finish = statements().at(-1)
    expect(finish?.sql).toMatch(/tenant_id=\$1 AND provider='clover' AND active AND environment='sandbox' AND revision=\$2 AND token_ciphertext=\$3 AND credential_refresh_lease_token=\$4 AND merchant_id=\$5 AND credential_refresh_lease_until>now\(\)/)
    expect(finish?.values).toEqual([tenantId, 3, currentCiphertext, leaseToken, merchantId, rotatedCiphertext])
    await expect(finishCloverCredentialRefresh(query, actor, result)).rejects.toMatchObject({ code: 'clover_credential_changed' })
  })

  it('never lets an expired lease or stale refresh overwrite a reconnected merchant grant', async () => {
    const { query, connection } = database()
    const leaseToken = await claimCloverCredentialRefresh(query, actor, 3, currentCiphertext)
    const result = { revision: 3, previousCiphertext: currentCiphertext, leaseToken, merchantId, ciphertext: rotatedCiphertext }
    vi.mocked(Date.now).mockReturnValue(clock + 60_001)
    await expect(finishCloverCredentialRefresh(query, actor, result)).rejects.toMatchObject({ code: 'clover_credential_changed' })
    expect(connection.credential_refresh_lease_token).toBe(leaseToken)
    connection.revision = 4
    connection.token_ciphertext = 'e'.repeat(80)
    connection.credential_refresh_lease_token = null
    connection.credential_refresh_lease_until = null
    await expect(finishCloverCredentialRefresh(query, actor, result)).rejects.toMatchObject({ code: 'clover_credential_changed' })
    expect(connection.token_ciphertext).toBe('e'.repeat(80))
    const replacementLease = await claimCloverCredentialRefresh(query, actor, 4, connection.token_ciphertext)
    expect(replacementLease).not.toBe(leaseToken)
  })
})
