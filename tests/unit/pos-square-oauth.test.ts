import { describe, expect, it, vi } from 'vitest'
import { exchangeSquareSandboxCode, listSquareSandboxLocations, refreshSquareSandboxToken, squareSandboxAuthorizeUrl } from '@/lib/pos/square-oauth'
import { PosError, type PosFetch } from '@/lib/pos/types'

const origin = 'https://connect.squareupsandbox.com'
const applicationId = 'sandbox-sq0idb-xprout-fixture'
const applicationSecret = 'sandbox-secret-fixture'
const redirectUri = 'https://dev.xprout.test/api/admin/pos/square/callback'
const code = 'sq0cgb-test-code'
const accessToken = 'test-access-token'
const refreshToken = 'test-refresh-token'
const merchantId = '5MYCJG5GVYQ8Q'
const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
const input = { applicationId, applicationSecret, redirectUri, code }
const providerToken = { access_token: accessToken, refresh_token: refreshToken, merchant_id: merchantId, expires_at: expiresAt, token_type: 'bearer' }
const tokens = { accessToken, refreshToken, merchantId, expiresAt }
const location = { id: '18YC4JDH91E1H', name: 'Test Cafe', currency: 'USD', merchant_id: merchantId, status: 'ACTIVE' }

describe('Square Sandbox OAuth', () => {
  it('builds a scoped code-flow URL with encoded state and the configured callback', () => {
    const state = 'state.part+encoded&scope=UNAPPROVED'
    const url = new URL(squareSandboxAuthorizeUrl(applicationId, redirectUri, state))

    expect(url.origin + url.pathname).toBe(`${origin}/oauth2/authorize`)
    expect(url.searchParams.get('client_id')).toBe(applicationId)
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toBe(state)
    expect(url.searchParams.getAll('scope')).toHaveLength(1)
    expect(new Set(url.searchParams.get('scope')?.split(' '))).toEqual(new Set([
      'MERCHANT_PROFILE_READ', 'ITEMS_READ', 'ORDERS_READ', 'ORDERS_WRITE', 'PAYMENTS_READ', 'PAYMENTS_WRITE',
    ]))
    expect(url.searchParams.has('client_secret')).toBe(false)
    expect(url.searchParams.has('session')).toBe(false)
    expect(new URL(squareSandboxAuthorizeUrl(applicationId, 'http://localhost:3000/api/admin/pos/square/callback', state)).searchParams.get('redirect_uri'))
      .toBe('http://localhost:3000/api/admin/pos/square/callback')
  })

  it.each([
    'http://dev.xprout.test/api/admin/pos/square/callback',
    'http://localhost.other.test/api/admin/pos/square/callback',
    'https://user@dev.xprout.test/api/admin/pos/square/callback',
    'https://dev.xprout.test/admin',
    'https://dev.xprout.test/other/../api/admin/pos/square/callback',
    `${redirectUri}?redirect=/other`,
    `${redirectUri}#fragment`,
    `${redirectUri}?`,
  ])('refuses ambiguous and unregistered callback forms', async unsafeUri => {
    const fetcher = vi.fn<PosFetch>()
    expect(() => squareSandboxAuthorizeUrl(applicationId, unsafeUri, 'signed-state')).toThrow(PosError)
    await expect(exchangeSquareSandboxCode({ ...input, redirectUri: unsafeUri }, fetcher)).rejects.toMatchObject({ code: 'square_oauth_config' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects invalid state and non-Sandbox applications before sending credentials', async () => {
    const fetcher = vi.fn<PosFetch>()
    expect(() => squareSandboxAuthorizeUrl(applicationId, redirectUri, 'invalid\nstate')).toThrow(PosError)
    expect(() => squareSandboxAuthorizeUrl(applicationId, redirectUri, 'x'.repeat(2049))).toThrow(PosError)
    await expect(exchangeSquareSandboxCode({ ...input, applicationId: 'sq0idp-production-example' }, fetcher)).rejects.toMatchObject({ code: 'square_oauth_config' })
    await expect(exchangeSquareSandboxCode({ ...input, code: 'x'.repeat(192) }, fetcher)).rejects.toMatchObject({ code: 'square_oauth_code_invalid' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('exchanges the code through only the Sandbox token endpoint and strips unrelated returned fields', async () => {
    const fetcher = vi.fn<PosFetch>().mockResolvedValue(Response.json({ ...providerToken, auth_details: { private: 'not returned' } }))
    await expect(exchangeSquareSandboxCode(input, fetcher)).resolves.toEqual(tokens)
    const [url, init] = fetcher.mock.calls[0]
    expect(String(url)).toBe(`${origin}/oauth2/token`)
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' })
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    expect(JSON.parse(String(init?.body))).toEqual({
      client_id: applicationId, client_secret: applicationSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri,
    })
  })

  it('refreshes credentials with the documented code-flow grant', async () => {
    const renewedAccess = 'renewed-access-token'
    const fetcher = vi.fn<PosFetch>().mockResolvedValue(Response.json({ ...providerToken, access_token: renewedAccess }))
    await expect(refreshSquareSandboxToken({ applicationId, applicationSecret, refreshToken }, fetcher)).resolves.toEqual({ ...tokens, accessToken: renewedAccess })
    const [url, init] = fetcher.mock.calls[0]
    expect(String(url)).toBe(`${origin}/oauth2/token`)
    expect(JSON.parse(String(init?.body))).toEqual({
      client_id: applicationId, client_secret: applicationSecret, grant_type: 'refresh_token', refresh_token: refreshToken,
    })
  })

  it('sanitizes OAuth errors, redirects and even synchronous transport failures', async () => {
    const sensitive = `${code} ${applicationSecret} ${accessToken} ${refreshToken}`
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ error: 'invalid_grant', error_description: sensitive }, { status: 400 }))
      .mockResolvedValueOnce(Response.redirect('https://other-host.invalid', 302))
      .mockRejectedValueOnce(new Error(sensitive))
      .mockImplementationOnce(() => { throw new PosError(500, sensitive, sensitive) })
      .mockResolvedValueOnce(Response.json({ ...providerToken, errors: [{ detail: sensitive }] }))
    for (let i = 0; i < 5; i += 1) {
      const failure = await exchangeSquareSandboxCode(input, fetcher).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(PosError)
      for (const value of [code, applicationSecret, accessToken, refreshToken]) {
        expect(`${String(failure)} ${JSON.stringify(failure)}`).not.toContain(value)
      }
      expect(failure).not.toHaveProperty('cause')
    }
    expect(fetcher.mock.calls.every(([url]) => String(url) === `${origin}/oauth2/token`)).toBe(true)
  })

  it.each([
    { access_token: 'token\r\nInjected: value' },
    { refresh_token: undefined },
    { merchant_id: '../merchant' },
    { expires_at: '2001-01-01T00:00:00Z' },
    { expires_at: 'not-a-date' },
    { token_type: 'Basic' },
  ])('refuses malformed, expired or tampered token responses', async changes => {
    const fetcher = vi.fn<PosFetch>().mockResolvedValue(Response.json({ ...providerToken, ...changes }))
    await expect(exchangeSquareSandboxCode(input, fetcher)).rejects.toMatchObject({ code: 'square_oauth_invalid_response' })
  })

  it('limits both declared and chunked OAuth response bodies and handles invalid JSON', async () => {
    const contents = new Uint8Array(32 * 1024)
    const cancel = vi.fn()
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => controller.enqueue(contents))
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(new Response('{}', { headers: { 'content-length': '65537' } }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ pull, cancel })))
      .mockResolvedValueOnce(new Response('{not JSON'))
    for (let i = 0; i < 3; i += 1) {
      await expect(exchangeSquareSandboxCode(input, fetcher)).rejects.toMatchObject({ code: 'square_oauth_invalid_response' })
    }
    expect(pull.mock.calls.length).toBeLessThanOrEqual(4)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([false, true])('times out even when the transport stalls after headers: %s', async headersReceived => {
    vi.useFakeTimers()
    try {
      const cancel = vi.fn()
      const fetcher = vi.fn<PosFetch>(() => headersReceived
        ? Promise.resolve(new Response(new ReadableStream({ cancel })))
        : new Promise<Response>(() => {}))
      const failure = expect(exchangeSquareSandboxCode(input, fetcher)).rejects.toMatchObject({ status: 504, code: 'square_oauth_timeout' })
      await vi.advanceTimersByTimeAsync(8_000)
      await failure
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
      if (headersReceived) expect(cancel).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('lists only eligible active seller locations and never returns their other contact fields', async () => {
    const fetcher = vi.fn<PosFetch>().mockResolvedValue(Response.json({ locations: [
      { ...location, phone_number: 'not returned', address: { address_line_1: 'not returned' } },
      { ...location, id: 'INACTIVE', status: 'INACTIVE' },
      { ...location, id: 'UNSUPPORTED', currency: 'JPY' },
      { ...location, id: '../alternate' },
      { ...location, id: 'SECOND', name: ' Another Cafe ', currency: 'CAD' },
      { ...location, id: 'MISSING-MERCHANT', merchant_id: undefined },
    ] }))
    await expect(listSquareSandboxLocations(accessToken, fetcher)).resolves.toEqual([
      { id: location.id, name: 'Test Cafe', currency: 'USD', merchantId },
      { id: 'SECOND', name: 'Another Cafe', currency: 'CAD', merchantId },
    ])
    const [url, init] = fetcher.mock.calls[0]
    expect(String(url)).toBe(`${origin}/v2/locations`)
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' })
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${accessToken}`)
    expect(init?.body).toBeUndefined()
  })

  it('rejects conflicting sellers or duplicate location IDs instead of picking a location', async () => {
    const fetcher = vi.fn<PosFetch>()
      .mockResolvedValueOnce(Response.json({ locations: [location, { ...location, id: 'OTHER', merchant_id: 'WRONG-SELLER' }] }))
      .mockResolvedValueOnce(Response.json({ locations: [location, location] }))
    await expect(listSquareSandboxLocations(accessToken, fetcher)).rejects.toMatchObject({ code: 'square_oauth_invalid_response' })
    await expect(listSquareSandboxLocations(accessToken, fetcher)).rejects.toMatchObject({ code: 'square_oauth_invalid_response' })
    await expect(listSquareSandboxLocations(`${accessToken}\r\nHeader: value`, fetcher)).rejects.toMatchObject({ code: 'square_oauth_token_invalid' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
