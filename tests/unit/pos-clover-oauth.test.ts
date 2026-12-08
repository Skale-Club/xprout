import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cloverSandboxAuthorizeUrl, cloverSandboxGrantSchema, exchangeCloverSandboxCode, refreshCloverSandboxToken,
} from '@/lib/pos/clover-oauth'
import type { PosFetch } from '@/lib/pos/types'

const authorizeOrigin = 'https://sandbox.dev.clover.com'
const apiOrigin = 'https://apisandbox.dev.clover.com'
const redirectUri = 'https://sandbox-xprout.example/api/admin/pos/clover/callback'
const state = 'c2Vzc2lvbi1ub25jZQ.Y2xvdmVyLXNpZ25hdHVyZQ'
const applicationId = 'APP0000000001'
const applicationSecret = 'fixture-app-secret'
const merchantId = 'MERCHANT00001'
const foreignMerchant = 'MERCHANT00002'
const code = 'issued-auth-code'
const exchange = { applicationId, applicationSecret, merchantId, code }
const refreshToken = 'previous-refresh-token'
const refresh = { applicationId, merchantId, refreshToken }
const epoch = 1_800_000_000
const accessExpiration = epoch + 1800
const refreshExpiration = epoch + 7 * 24 * 60 * 60
const tokens = {
  access_token: 'fixture-access',
  access_token_expiration: accessExpiration,
  refresh_token: 'rotated-refresh',
  refresh_token_expiration: refreshExpiration,
}
const grant = {
  accessToken: tokens.access_token,
  refreshToken: tokens.refresh_token,
  merchantId,
  expiresAt: new Date(accessExpiration * 1000).toISOString(),
  refreshExpiresAt: new Date(refreshExpiration * 1000).toISOString(),
}

function authorizationMock(overrides: { token?: unknown; merchant?: unknown } = {}) {
  return vi.fn<PosFetch>().mockResolvedValueOnce(Response.json(overrides.token ?? tokens))
    .mockResolvedValueOnce(Response.json(overrides.merchant ?? { id: merchantId, name: 'Sandbox merchant' }))
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.spyOn(Date, 'now').mockReturnValue(epoch * 1000)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('Clover Sandbox v2 OAuth', () => {
  it('uses the separate Sandbox authorization origin and sends only registered OAuth query parameters', () => {
    const url = new URL(cloverSandboxAuthorizeUrl(applicationId, redirectUri, state))
    expect(url.origin).toBe(authorizeOrigin)
    expect(url.pathname).toBe('/oauth/v2/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: applicationId, response_type: 'code', redirect_uri: redirectUri, state,
    })
  })

  it.each([
    'http://localhost:3000/api/admin/pos/clover/callback',
    'https://sandbox-xprout.example/api/admin/pos/clover/callback?next=https://elsewhere.example',
    'https://sandbox-xprout.example/api/admin/pos/clover/callback#fragment',
    'https://sandbox-xprout.example@elsewhere.example/api/admin/pos/clover/callback',
    'https://sandbox-xprout.example/api/admin/pos/clover/callback/',
    'https://sandbox-xprout.example/api/admin/pos/square/callback',
    '//sandbox-xprout.example/api/admin/pos/clover/callback',
  ])('rejects a noncanonical or insecure callback', candidate => {
    expect(() => cloverSandboxAuthorizeUrl(applicationId, candidate, state))
      .toThrowError(expect.objectContaining({ code: 'clover_oauth_config' }))
  })

  it.each(['', 'opaque-without-signature', 'one.two.three', 'a.\rb', 'x'.repeat(1025)])('rejects malformed state before redirect', invalid => {
    expect(() => cloverSandboxAuthorizeUrl(applicationId, redirectUri, invalid))
      .toThrowError(expect.objectContaining({ code: 'clover_oauth_state_invalid' }))
  })

  it('uses the documented high-trust JSON code exchange and verifies merchant with authenticated Platform GET', async () => {
    const fetcher = authorizationMock()
    await expect(exchangeCloverSandboxCode(exchange, fetcher)).resolves.toEqual(grant)
    expect(fetcher).toHaveBeenCalledTimes(2)
    const [[tokenUrl, tokenInit], [merchantUrl, merchantInit]] = fetcher.mock.calls
    expect(String(tokenUrl)).toEqual(`${apiOrigin}/oauth/v2/token`)
    expect(tokenInit).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' })
    expect(new Headers(tokenInit?.headers).get('authorization')).toBeNull()
    expect(new Headers(tokenInit?.headers).get('content-type')).toBe('application/json')
    expect(JSON.parse(String(tokenInit?.body))).toEqual({ client_id: applicationId, client_secret: applicationSecret, code })
    expect(String(merchantUrl)).toEqual(`${apiOrigin}/v3/merchants/${merchantId}`)
    expect(merchantInit).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' })
    expect(new Headers(merchantInit?.headers).get('authorization')).toBe(`Bearer ${tokens.access_token}`)
    expect(new Headers(merchantInit?.headers).get('user-agent')).toContain('Xprout/')
    expect(merchantInit?.body).toBeUndefined()
  })

  it('does not treat fields in token JSON as a merchant identity assertion', async () => {
    const fetcher = authorizationMock({ token: { ...tokens, merchant_id: merchantId }, merchant: { id: foreignMerchant } })
    await expect(exchangeCloverSandboxCode(exchange, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_merchant_unverified' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('posts only the prescribed app ID and previous refresh token, rotating both expirations', async () => {
    const fetcher = authorizationMock()
    await expect(refreshCloverSandboxToken(refresh, fetcher)).resolves.toEqual(grant)
    const [url, request] = fetcher.mock.calls[0]
    expect(String(url)).toEqual(`${apiOrigin}/oauth/v2/refresh`)
    expect(JSON.parse(String(request?.body))).toEqual({ client_id: applicationId, refresh_token: refreshToken })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('requires a rotated token and neither retries nor falls back to high-trust recovery', async () => {
    const reused = authorizationMock({ token: { ...tokens, refresh_token: refreshToken } })
    await expect(refreshCloverSandboxToken(refresh, reused)).rejects.toMatchObject({ code: 'clover_oauth_invalid_response' })
    expect(reused).toHaveBeenCalledTimes(1)
    const rejected = vi.fn<PosFetch>().mockResolvedValue(Response.json({
      error: 'simulated expired token', detail: refreshToken,
    }, { status: 401, headers: { 'X-Clover-Recovery-Available': 'true' } }))
    await expect(refreshCloverSandboxToken(refresh, rejected)).rejects.toMatchObject({
      code: 'clover_oauth_rejected', message: 'Clover Sandbox rejected the authorization or permissions.',
    })
    expect(rejected).toHaveBeenCalledTimes(1)
  })

  it.each([
    { access_token: 'legacy-only' },
    { ...tokens, access_token_expiration: epoch },
    { ...tokens, access_token_expiration: accessExpiration * 1000 },
    { ...tokens, refresh_token_expiration: accessExpiration },
    { ...tokens, access_token_expiration: '1800001800' },
    { ...tokens, access_token: 'fixture-access\r\nInjected: yes' },
    { ...tokens, access_token: 'fixture-access\n' },
    { ...tokens, access_token: 'a'.repeat(4096), refresh_token: 'b'.repeat(4096) },
  ])('rejects a non-expiring, malformed, oversized or expired credential response', async token => {
    const fetcher = authorizationMock({ token })
    await expect(exchangeCloverSandboxCode(exchange, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_invalid_response' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('permits reading an expired persisted access token paired with the later refresh expiration', () => {
    const prior = { ...grant, expiresAt: new Date((epoch - 60) * 1000).toISOString() }
    expect(cloverSandboxGrantSchema.safeParse(prior).success).toBe(true)
  })

  it('fails before networking on injected inputs and production use', async () => {
    const fetcher = vi.fn<PosFetch>()
    for (const invalid of [
      { ...exchange, applicationId: 'not-an-app\n' },
      { ...exchange, applicationSecret: 'secret\r\nInjected: yes' },
      { ...exchange, merchantId: '../without-auth' },
      { ...exchange, code: 'auth-code\n' },
    ]) await expect(exchangeCloverSandboxCode(invalid, fetcher)).rejects.toMatchObject({ code: expect.stringMatching(/^clover_oauth_/) })
    await expect(refreshCloverSandboxToken({ ...refresh, refreshToken: 'token\r\nInjected: yes' }, fetcher))
      .rejects.toMatchObject({ code: 'clover_oauth_refresh_invalid' })
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => cloverSandboxAuthorizeUrl(applicationId, redirectUri, state)).toThrow('disabled in production')
    await expect(exchangeCloverSandboxCode(exchange, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_sandbox_disabled' })
    await expect(refreshCloverSandboxToken(refresh, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_sandbox_disabled' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects transport redirects instead of passing tokens to a different host', async () => {
    const redirect = Object.defineProperty(Response.json(tokens), 'redirected', { value: true })
    const fetcher = vi.fn<PosFetch>().mockResolvedValue(redirect)
    await expect(exchangeCloverSandboxCode(exchange, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_unavailable' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][1]?.redirect).toBe('error')
  })

  it('bounds the streamed response and rejects invalid response media types', async () => {
    const limit = 64 * 1024
    const oversized = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(limit + 1)); controller.close() },
    }), { headers: { 'content-type': 'application/json' } })
    for (const response of [
      oversized, new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': String(limit + 1) } }),
      new Response(JSON.stringify(tokens), { headers: { 'content-type': 'text/html' } }),
    ]) {
      const fetcher = vi.fn<PosFetch>().mockResolvedValue(response)
      await expect(exchangeCloverSandboxCode(exchange, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_invalid_response' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  })

  it('aborts an unresponsive token request without retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fetcher = vi.fn<PosFetch>().mockImplementation(() => new Promise(() => {}))
    const pending = expect(refreshCloverSandboxToken(refresh, fetcher)).rejects.toMatchObject({ code: 'clover_oauth_timeout' })
    await vi.advanceTimersByTimeAsync(8000)
    await pending
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })
})
