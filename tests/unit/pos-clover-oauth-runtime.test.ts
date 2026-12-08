import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminMenuQuery } from '@/lib/data/admin-menus'
import type { PosSessionActor } from '@/lib/data/pos-oauth'
import { cloverAccessToken, completeCloverPosOAuth, readCloverGrant, startCloverPosOAuth } from '@/lib/pos/clover-oauth-runtime'
import { openPosToken, sealPosToken, signPosOAuthState, type PosOAuthState } from '@/lib/pos/security'
import { PosError, type PosFetch } from '@/lib/pos/types'

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), actor: vi.fn(), create: vi.fn(), claim: vi.fn(), fail: vi.fn(), finish: vi.fn(),
  claimRefresh: vi.fn(), finishRefresh: vi.fn(), verify: vi.fn(),
}))
vi.mock('@/lib/data/admin-menus-runtime', () => ({ ownedAdminTransaction: mocks.transaction }))
vi.mock('@/lib/data/pos-clover-oauth', () => ({
  createCloverOAuthAttempt: mocks.create,
  claimCloverOAuthAttempt: mocks.claim,
  failCloverOAuthAttempt: mocks.fail,
  finishCloverOAuthAttempt: mocks.finish,
  claimCloverCredentialRefresh: mocks.claimRefresh,
  finishCloverCredentialRefresh: mocks.finishRefresh,
}))
vi.mock('@/lib/pos/oauth-runtime', () => ({ posSessionActor: mocks.actor }))
vi.mock('@/lib/pos/clover', () => ({
  CloverSandboxAdapter: class {
    constructor(private readonly token: string, private readonly merchant: string) {}
    verifyConnection() { return mocks.verify(this.token, this.merchant) }
  },
}))

const origin = 'https://xprout-sandbox.example'
const providerOrigin = 'https://apisandbox.dev.clover.com'
const callbackPath = '/api/admin/pos/clover/callback'
const appId = 'APP0000000001'
const secret = 'fixture-client-secret'
const merchantId = 'MERCHANT00001'
const otherMerchant = 'MERCHANT00002'
const code = 'provider-code-fixture'
const leaseToken = '3f539c29-7828-4a97-a3a5-a17d2e8fbde7'
const currentActor: PosSessionActor = {
  tenantId: 'f22bff67-bd50-4cee-9cf5-3d209c3abac7', actorId: 'd66eaa92-ae09-44aa-9f36-f9efaf0b1b1d',
  sessionHash: 'b'.repeat(64), role: 'store-admin',
}
const clock = Date.UTC(2026, 10, 24)
const past = new Date(clock - 60_000).toISOString()
const later = new Date(clock + 3_600_000).toISOString()
const future = new Date(clock + 86_400_000).toISOString()
const rawToken = 'isolated-developer-access-token'
const verified = { locationId: merchantId, merchantId, name: 'Sandbox test merchant', currency: 'USD' }
const tokens = {
  access_token: 'issued-access-token',
  refresh_token: 'new-refresh-token',
  access_token_expiration: (clock + 3_600_000) / 1000,
  refresh_token_expiration: (clock + 86_400_000) / 1000,
}
const expectedGrant = {
  accessToken: tokens.access_token, refreshToken: tokens.refresh_token, merchantId, expiresAt: later, refreshExpiresAt: future,
}
const storedGrant = { ...expectedGrant, accessToken: 'old-access-token', refreshToken: 'previous-refresh-token', expiresAt: past }
const query: AdminMenuQuery = vi.fn(async () => ({ rows: [] }))
const fetcher = vi.fn<PosFetch>()
let events: string[]
let inTransaction: boolean
let refreshClaimed: boolean
let callbackAttempt: { state: PosOAuthState; phase: 'new' | 'exchanging' | 'failed' | 'complete' } | undefined

function networkResult(resource: Parameters<PosFetch>[0]) {
  const url = new URL(String(resource))
  expect(inTransaction).toBe(false)
  expect(url.origin).toBe(providerOrigin)
  events.push(`HTTP:${url.pathname}`)
  switch (url.pathname) {
    case '/oauth/v2/token':
    case '/oauth/v2/refresh': return Response.json(tokens)
    case `/v3/merchants/${merchantId}`: return Response.json({ id: merchantId })
    default: throw new Error('Unexpected fixture request')
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(Date, 'now').mockReturnValue(clock)
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('POS_SANDBOX_ENABLED', 'true')
  vi.stubEnv('POS_ENCRYPTION_KEY', 'a'.repeat(64))
  vi.stubEnv('CLOVER_SANDBOX_APPLICATION_ID', appId)
  vi.stubEnv('CLOVER_SANDBOX_APPLICATION_SECRET', secret)
  vi.stubEnv('CLOVER_SANDBOX_PUBLIC_URL', origin)
  vi.stubGlobal('fetch', fetcher)
  events = []
  inTransaction = false
  refreshClaimed = false
  callbackAttempt = undefined
  mocks.actor.mockResolvedValue(currentActor)
  mocks.transaction.mockImplementation(async (write: boolean, run: (query: AdminMenuQuery) => Promise<unknown>) => {
    expect(write).toBe(true)
    expect(inTransaction).toBe(false)
    inTransaction = true
    try {
      const result = await run(query)
      events.push('commit')
      return result
    } finally {
      inTransaction = false
    }
  })
  mocks.create.mockImplementation(async (_query: AdminMenuQuery, _actor: PosSessionActor, state: PosOAuthState) => {
    events.push('attempt_created')
    callbackAttempt = { state, phase: 'new' }
  })
  mocks.claim.mockImplementation(async (_query: AdminMenuQuery, _actor: PosSessionActor, state: PosOAuthState) => {
    if (!callbackAttempt || callbackAttempt.phase !== 'new' || state.nonce !== callbackAttempt.state.nonce
      || state.sessionHash !== callbackAttempt.state.sessionHash || state.actorId !== callbackAttempt.state.actorId
      || state.tenantId !== callbackAttempt.state.tenantId || state.provider !== 'clover') {
      throw new PosError(400, 'oauth_replayed', 'This attempt was already used or belongs to another session')
    }
    callbackAttempt.phase = 'exchanging'
    events.push('attempt_claimed')
  })
  mocks.fail.mockImplementation(async () => {
    expect(callbackAttempt?.phase).toBe('exchanging')
    if (callbackAttempt) callbackAttempt.phase = 'failed'
    events.push('attempt_failed')
  })
  mocks.finish.mockImplementation(async () => {
    expect(callbackAttempt?.phase).toBe('exchanging')
    if (callbackAttempt) callbackAttempt.phase = 'complete'
    events.push('attempt_finished')
  })
  mocks.verify.mockImplementation(async () => {
    expect(inTransaction).toBe(false)
    events.push('merchant_verified')
    return verified
  })
  mocks.claimRefresh.mockImplementation(async () => {
    if (refreshClaimed) throw new PosError(409, 'clover_refresh_uncertain', 'Reconnect after uncertain renewal')
    refreshClaimed = true
    events.push('refresh_claimed')
    return leaseToken
  })
  mocks.finishRefresh.mockImplementation(async () => { events.push('refresh_finished') })
  fetcher.mockImplementation(async resource => networkResult(resource))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function authorize() {
  const { url } = await startCloverPosOAuth(new Request(`${origin}/api/admin/pos/clover/authorize`, { method: 'POST' }))
  const authorizeUrl = new URL(url)
  const encoded = authorizeUrl.searchParams.get('state') ?? ''
  return { authorizeUrl, encoded }
}

function callback(encoded: string, changes: Record<string, string> = {}, callbackOrigin = origin) {
  const url = new URL(callbackPath, callbackOrigin)
  url.search = new URLSearchParams({ state: encoded, client_id: appId, merchant_id: merchantId, code, ...changes }).toString()
  return new Request(url)
}

function connection(value = storedGrant) {
  return { merchantId, revision: 7, ciphertext: sealPosToken(JSON.stringify(value), currentActor.tenantId, 'clover') }
}

describe('Clover OAuth callback orchestration', () => {
  it('persists the attempt before returning an authorize URL with only public signed state', async () => {
    const { authorizeUrl, encoded } = await authorize()
    expect(authorizeUrl.origin).toBe('https://sandbox.dev.clover.com')
    expect(authorizeUrl.pathname).toBe('/oauth/v2/authorize')
    expect(authorizeUrl.searchParams.get('client_id')).toBe(appId)
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${origin}${callbackPath}`)
    const publicState = JSON.parse(Buffer.from(encoded.split('.')[0], 'base64url').toString('utf8'))
    expect(publicState).toEqual({ nonce: expect.any(String), provider: 'clover', expiresAt: clock + 600_000 })
    expect(mocks.create).toHaveBeenCalledWith(query, currentActor, expect.objectContaining({ ...currentActor, ...publicState }))
    expect(events).toEqual(['attempt_created', 'commit'])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects a different origin at start and callback without claiming a nonce or reaching Clover', async () => {
    await expect(startCloverPosOAuth(new Request('https://another.example/api/admin/pos/clover/authorize', { method: 'POST' })))
      .rejects.toMatchObject({ code: 'clover_callback_origin_mismatch' })
    expect(mocks.create).not.toHaveBeenCalled()
    const { encoded } = await authorize()
    await expect(completeCloverPosOAuth(callback(encoded, {}, 'https://another.example'))).rejects.toMatchObject({ code: 'invalid_callback' })
    await expect(completeCloverPosOAuth(callback(encoded, {}, 'http://xprout-sandbox.example'))).rejects.toMatchObject({ code: 'invalid_callback' })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects Square state and tampered Clover state before claiming the OAuth attempt', async () => {
    const { encoded } = await authorize()
    const altered = encoded.slice(0, -1) + (encoded.endsWith('A') ? 'B' : 'A')
    for (const invalid of [signPosOAuthState(currentActor).encoded, altered]) {
      await expect(completeCloverPosOAuth(callback(invalid))).rejects.toMatchObject({ code: 'invalid_oauth_state' })
    }
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(['state', 'client_id', 'merchant_id', 'code', 'error'])('rejects repeated callback field %s', async field => {
    const { encoded } = await authorize()
    const url = new URL(callback(encoded).url)
    if (field === 'error') url.searchParams.append(field, 'access_denied')
    url.searchParams.append(field, 'duplicate')
    await expect(completeCloverPosOAuth(new Request(url))).rejects.toMatchObject({ code: 'invalid_callback' })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects a callback that combines denial and an authorization code before consuming state', async () => {
    const { encoded } = await authorize()
    await expect(completeCloverPosOAuth(callback(encoded, { error: 'access_denied' }))).rejects.toMatchObject({ code: 'invalid_callback' })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(callbackAttempt?.phase).toBe('new')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('claims first, then rejects a wrong app or malformed merchant and makes the state terminal', async () => {
    for (const fields of [{ client_id: 'APP0000000002' }, { merchant_id: 'invalid/merchant' }] as Record<string, string>[]) {
      const { encoded } = await authorize()
      const request = callback(encoded, fields)
      await expect(completeCloverPosOAuth(request)).rejects.toMatchObject({ code: 'invalid_callback' })
      expect(callbackAttempt?.phase).toBe('failed')
      await expect(completeCloverPosOAuth(callback(encoded))).rejects.toMatchObject({ code: 'oauth_replayed' })
    }
    expect(mocks.fail).toHaveBeenCalledTimes(2)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps a denial terminal and omits provider details from the result URL', async () => {
    const { encoded } = await authorize()
    const url = new URL(callback(encoded).url)
    url.searchParams.delete('code')
    url.searchParams.set('error', 'access_denied')
    url.searchParams.set('error_description', 'private provider detail')
    await expect(completeCloverPosOAuth(new Request(url))).resolves.toBe(`${origin}/settings/pos?pos_provider=clover&pos_result=access_denied`)
    expect(callbackAttempt?.phase).toBe('failed')
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(completeCloverPosOAuth(callback(encoded))).rejects.toMatchObject({ code: 'oauth_replayed' })
  })

  it('rejects a different session before provider exchange and refuses a session change after verification', async () => {
    const { encoded } = await authorize()
    const differentSession = { ...currentActor, sessionHash: 'c'.repeat(64) }
    mocks.actor.mockResolvedValueOnce(differentSession)
    await expect(completeCloverPosOAuth(callback(encoded))).rejects.toMatchObject({ code: 'oauth_replayed' })
    expect(fetcher).not.toHaveBeenCalled()
    mocks.actor.mockResolvedValueOnce(currentActor).mockResolvedValueOnce(differentSession)
    await expect(completeCloverPosOAuth(callback(encoded))).rejects.toMatchObject({ code: 'session_changed' })
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(callbackAttempt?.phase).toBe('failed')
  })

  it('commits the single-use claim before token exchange and seals only a verified Clover grant', async () => {
    const { encoded } = await authorize()
    await expect(completeCloverPosOAuth(callback(encoded))).resolves.toBe(`${origin}/settings/pos?pos_provider=clover&pos_result=connected`)
    expect(events).toEqual([
      'attempt_created', 'commit', 'attempt_claimed', 'commit',
      'HTTP:/oauth/v2/token', `HTTP:/v3/merchants/${merchantId}`, 'merchant_verified', 'attempt_finished', 'commit',
    ])
    expect(mocks.verify).toHaveBeenCalledWith(tokens.access_token, merchantId)
    const [, actor, state, saved] = mocks.finish.mock.calls[0]
    expect(actor).toEqual(currentActor)
    expect(state).toMatchObject({ provider: 'clover', sessionHash: currentActor.sessionHash })
    expect(saved).toMatchObject(verified)
    expect(saved.ciphertext).not.toContain(tokens.access_token)
    expect(JSON.parse(openPosToken(saved.ciphertext, currentActor.tenantId, 'clover'))).toEqual(expectedGrant)
    expect(() => openPosToken(saved.ciphertext, currentActor.tenantId, 'square')).toThrow()
    await expect(completeCloverPosOAuth(callback(encoded))).rejects.toMatchObject({ code: 'oauth_replayed' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not save a callback grant if remote merchant verification or POS account verification fails', async () => {
    const first = await authorize()
    fetcher.mockResolvedValueOnce(Response.json(tokens)).mockResolvedValueOnce(Response.json({ id: otherMerchant }))
    await expect(completeCloverPosOAuth(callback(first.encoded))).rejects.toMatchObject({ code: 'clover_oauth_merchant_unverified' })
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(callbackAttempt?.phase).toBe('failed')
    const second = await authorize()
    mocks.verify.mockRejectedValueOnce(new PosError(422, 'clover_pickup_unavailable', 'Pickup unavailable'))
    await expect(completeCloverPosOAuth(callback(second.encoded))).rejects.toMatchObject({ code: 'clover_pickup_unavailable' })
    const third = await authorize()
    mocks.verify.mockResolvedValueOnce({ ...verified, locationId: otherMerchant })
    await expect(completeCloverPosOAuth(callback(third.encoded))).rejects.toMatchObject({ code: 'merchant_mismatch' })
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(callbackAttempt?.phase).toBe('failed')
  })
})

describe('Clover OAuth credential rotation', () => {
  it('commits refresh claim before provider POST and stores a sealed exact CAS result', async () => {
    const current = connection()
    await expect(cloverAccessToken(currentActor, current)).resolves.toBe(tokens.access_token)
    expect(events).toEqual(['refresh_claimed', 'commit', 'HTTP:/oauth/v2/refresh', `HTTP:/v3/merchants/${merchantId}`, 'refresh_finished', 'commit'])
    expect(mocks.claimRefresh).toHaveBeenCalledWith(query, currentActor, current.revision, current.ciphertext)
    const [, actor, finish] = mocks.finishRefresh.mock.calls[0]
    expect(actor).toEqual(currentActor)
    expect(finish).toMatchObject({ revision: current.revision, previousCiphertext: current.ciphertext, leaseToken, merchantId })
    expect(readCloverGrant(finish.ciphertext, currentActor.tenantId)).toEqual(expectedGrant)
    expect(() => openPosToken(finish.ciphertext, currentActor.tenantId, 'square')).toThrow()
  })

  it('refuses a competing refresh before another HTTP call', async () => {
    const current = connection()
    let enter!: () => void
    let release!: (response: Response) => void
    const entered = new Promise<void>(resolve => { enter = resolve })
    const pending = new Promise<Response>(resolve => { release = resolve })
    fetcher.mockImplementationOnce(async resource => {
      networkResult(resource)
      enter()
      return pending
    })
    const first = cloverAccessToken(currentActor, current)
    await entered
    mocks.claimRefresh.mockRejectedValueOnce(new PosError(409, 'clover_refresh_busy', 'Renewal in progress'))
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_refresh_busy' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    release(Response.json(tokens))
    await expect(first).resolves.toBe(tokens.access_token)
    expect(mocks.finishRefresh).toHaveBeenCalledTimes(1)
  })

  it('leaves the refresh consumed after a lost response', async () => {
    const current = connection()
    fetcher.mockRejectedValueOnce(new Error('Transport cut after send'))
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_oauth_unavailable' })
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_refresh_uncertain' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(mocks.finishRefresh).not.toHaveBeenCalled()
  })

  it('leaves the refresh consumed after a connection CAS failure', async () => {
    const current = connection()
    mocks.finishRefresh.mockRejectedValueOnce(new PosError(409, 'clover_credential_changed', 'Clover connection changed'))
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_credential_changed' })
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_refresh_uncertain' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(mocks.finishRefresh).toHaveBeenCalledTimes(1)
  })

  it('does not refresh an expired refresh token or credentials bound to another merchant', async () => {
    await expect(cloverAccessToken(currentActor, connection({ ...storedGrant, refreshExpiresAt: new Date(clock - 30_000).toISOString() })))
      .rejects.toMatchObject({ code: 'clover_reconnect_required' })
    await expect(cloverAccessToken(currentActor, connection({ ...storedGrant, merchantId: otherMerchant })))
      .rejects.toMatchObject({ code: 'merchant_mismatch' })
    expect(mocks.claimRefresh).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('leaves the single-use refresh consumed if the returned token cannot read its merchant', async () => {
    fetcher.mockResolvedValueOnce(Response.json(tokens)).mockResolvedValueOnce(Response.json({ id: otherMerchant }))
    const current = connection()
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_oauth_merchant_unverified' })
    await expect(cloverAccessToken(currentActor, current)).rejects.toMatchObject({ code: 'clover_refresh_uncertain' })
    expect(mocks.finishRefresh).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('keeps current OAuth grants and raw developer tokens usable without refreshing', async () => {
    await expect(cloverAccessToken(currentActor, connection(expectedGrant))).resolves.toBe(expectedGrant.accessToken)
    vi.stubEnv('CLOVER_SANDBOX_APPLICATION_ID', '')
    const raw = sealPosToken(rawToken, currentActor.tenantId, 'clover')
    await expect(cloverAccessToken(currentActor, { ciphertext: raw, merchantId, revision: 7 })).resolves.toBe(rawToken)
    const anotherProvider = sealPosToken(rawToken, currentActor.tenantId, 'square')
    await expect(cloverAccessToken(currentActor, { ciphertext: anotherProvider, merchantId, revision: 7 }))
      .rejects.toMatchObject({ code: 'credentials_unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})
