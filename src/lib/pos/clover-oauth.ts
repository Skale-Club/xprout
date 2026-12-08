import { z } from 'zod'
import { PosError, type PosFetch } from './types'

// Clover documents separate North American Sandbox hosts for browser and API.
// docs.clover.com/dev/docs/high-trust-app-auth-flow
const authorizeOrigin = 'https://sandbox.dev.clover.com'
const apiOrigin = 'https://apisandbox.dev.clover.com'
const callbackPath = '/api/admin/pos/clover/callback'
const timeoutMs = 8_000
const maxResponseBytes = 64 * 1024
const maxGrantBytes = 8_000
const opaque = z.string().regex(/^[\x21-\x7e]+$/)
const applicationId = z.string().regex(/^[A-Za-z0-9]{1,128}$/)
const signedState = z.string().max(1024).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
const merchantId = z.string().regex(/^[A-Z0-9]{13}$/)
const applicationSecret = opaque.max(2048)
const oauthToken = opaque.max(4096)
const expirationUnixSeconds = z.number().int().positive().max(253_402_300_799)
const tokenPair = z.object({
  access_token: oauthToken,
  refresh_token: oauthToken,
  access_token_expiration: expirationUnixSeconds,
  refresh_token_expiration: expirationUnixSeconds,
  error: z.never().optional(),
})
const merchant = z.object({ id: merchantId })
export const cloverSandboxGrantSchema = z.object({
  accessToken: oauthToken,
  refreshToken: oauthToken,
  merchantId,
  expiresAt: z.iso.datetime().max(24),
  refreshExpiresAt: z.iso.datetime().max(24),
}).strict().refine(grant => Date.parse(grant.refreshExpiresAt) > Date.parse(grant.expiresAt)
  && Buffer.byteLength(JSON.stringify(grant), 'utf8') <= maxGrantBytes)

export type CloverSandboxGrant = z.infer<typeof cloverSandboxGrantSchema>
type Exchange = { applicationId: string; applicationSecret: string; merchantId: string; code: string }
type Refresh = { applicationId: string; merchantId: string; refreshToken: string }
type ApiRequest = { body: Record<string, string> } | { accessToken: string }

function error(status: number, code: string, message: string) {
  return new PosError(status, `clover_oauth_${code}`, message)
}

function invalidConfig() {
  return error(503, 'config', 'Clover Sandbox authorization is not configured.')
}

function invalidResponse() {
  return error(502, 'invalid_response', 'Clover Sandbox returned an invalid authorization response.')
}

function unavailable() {
  return error(502, 'unavailable', 'Clover Sandbox authorization is unavailable.')
}

function assertSandbox() {
  if (process.env.NODE_ENV === 'production') throw error(403, 'sandbox_disabled', 'Clover Sandbox authorization is disabled in production.')
}

function registeredCallback(value: string) {
  if (typeof value !== 'string' || value.length > 2048) throw invalidConfig()
  let url: URL
  try { url = new URL(value) } catch { throw invalidConfig() }
  if (url.protocol !== 'https:' || value !== `${url.origin}${callbackPath}`) throw invalidConfig()
  return value
}

/** Pass the operator-configured redirect and a provider/session-bound state. */
export function cloverSandboxAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  assertSandbox()
  if (!applicationId.safeParse(appId).success) throw invalidConfig()
  if (!signedState.safeParse(state).success) throw error(400, 'state_invalid', 'Clover Sandbox authorization state is invalid.')
  const url = new URL('/oauth/v2/authorize', authorizeOrigin)
  url.search = new URLSearchParams({
    client_id: appId, response_type: 'code', redirect_uri: registeredCallback(redirectUri), state,
  }).toString()
  return url.toString()
}

async function readLimitedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get('content-length')
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxResponseBytes))
    || !/^application\/(?:json|[a-z0-9.+-]+\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => undefined)
    throw invalidResponse()
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  signal.addEventListener('abort', cancel, { once: true })
  let bytes = 0
  let raw = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxResponseBytes) throw invalidResponse()
      raw += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(raw + decoder.decode()) as unknown
  } catch {
    throw invalidResponse()
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

async function request(path: string, options: ApiRequest, fetcher: PosFetch): Promise<unknown> {
  assertSandbox()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(error(504, 'timeout', 'Clover Sandbox authorization timed out.'))
      controller.abort()
    }, timeoutMs)
  })
  const send = async () => {
    let response: Response
    try {
      response = await fetcher(new URL(path, apiOrigin), {
        method: 'body' in options ? 'POST' : 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': 'Xprout/1.0 (Sandbox POS)',
          ...('body' in options ? { 'content-type': 'application/json' } : { authorization: `Bearer ${options.accessToken}` }),
        },
        body: 'body' in options ? JSON.stringify(options.body) : undefined,
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
      })
    } catch { throw unavailable() }
    if (controller.signal.aborted || response.redirected || !response.ok) {
      void response.body?.cancel().catch(() => undefined)
      if (controller.signal.aborted || response.redirected) throw unavailable()
      if ([400, 401, 403, 404].includes(response.status)) {
        throw error(422, 'rejected', 'Clover Sandbox rejected the authorization or permissions.')
      }
      throw unavailable()
    }
    return readLimitedJson(response, controller.signal)
  }
  try {
    return await Promise.race([timeout, send()])
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

async function verifyGrant(raw: unknown, expectedMerchant: string, fetcher: PosFetch, previousRefreshToken?: string): Promise<CloverSandboxGrant> {
  const response = tokenPair.safeParse(raw)
  if (!response.success) throw invalidResponse()
  const tokens = response.data
  if (tokens.access_token_expiration * 1_000 <= Date.now() || tokens.refresh_token === previousRefreshToken) throw invalidResponse()
  const grant = cloverSandboxGrantSchema.safeParse({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    merchantId: expectedMerchant,
    expiresAt: new Date(tokens.access_token_expiration * 1_000).toISOString(),
    refreshExpiresAt: new Date(tokens.refresh_token_expiration * 1_000).toISOString(),
  })
  if (!grant.success) throw invalidResponse()
  // The token response does not attest a merchant. Confirm the callback value
  // with the bearer token and Clover's merchant-scoped Platform endpoint.
  const details = merchant.safeParse(await request(`/v3/merchants/${expectedMerchant}`, { accessToken: grant.data.accessToken }, fetcher))
  if (!details.success || details.data.id !== expectedMerchant) {
    throw error(403, 'merchant_unverified', 'Clover Sandbox did not verify this merchant.')
  }
  if (Date.parse(grant.data.expiresAt) <= Date.now()) throw invalidResponse()
  return grant.data
}

export async function exchangeCloverSandboxCode(input: Exchange, fetcher: PosFetch = fetch): Promise<CloverSandboxGrant> {
  assertSandbox()
  if (!applicationId.safeParse(input.applicationId).success || !applicationSecret.safeParse(input.applicationSecret).success) throw invalidConfig()
  if (!opaque.max(4096).safeParse(input.code).success) throw error(400, 'code_invalid', 'Clover Sandbox authorization code is invalid.')
  if (!merchantId.safeParse(input.merchantId).success) throw error(400, 'merchant_invalid', 'Clover Sandbox merchant ID is invalid.')
  const raw = await request('/oauth/v2/token', { body: {
    client_id: input.applicationId,
    client_secret: input.applicationSecret,
    code: input.code,
  } }, fetcher)
  return verifyGrant(raw, input.merchantId, fetcher)
}

export async function refreshCloverSandboxToken(input: Refresh, fetcher: PosFetch = fetch): Promise<CloverSandboxGrant> {
  assertSandbox()
  if (!applicationId.safeParse(input.applicationId).success) throw invalidConfig()
  if (!oauthToken.safeParse(input.refreshToken).success || !merchantId.safeParse(input.merchantId).success) {
    throw error(422, 'refresh_invalid', 'Reconnect Clover Sandbox to renew authorization.')
  }
  const raw = await request('/oauth/v2/refresh', { body: {
    client_id: input.applicationId,
    refresh_token: input.refreshToken,
  } }, fetcher)
  return verifyGrant(raw, input.merchantId, fetcher, input.refreshToken)
}
