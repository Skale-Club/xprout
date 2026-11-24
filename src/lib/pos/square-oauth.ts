import { z } from 'zod'
import { PosError, type PosFetch } from './types'

const sandboxOrigin = 'https://connect.squareupsandbox.com'
const squareVersion = '2026-11-18'
const callbackPath = '/api/admin/pos/square/callback'
const requestTimeoutMs = 8_000
const bodyLimitBytes = 64 * 1024
const scopes = ['MERCHANT_PROFILE_READ', 'ITEMS_READ', 'ORDERS_READ', 'ORDERS_WRITE', 'PAYMENTS_READ', 'PAYMENTS_WRITE']

const applicationIdSchema = z.string().max(191).regex(/^sandbox-[A-Za-z0-9_-]+$/)
const opaque = z.string().regex(/^[!-~]+$/)
const secretSchema = opaque.min(2).max(1024)
const accessTokenSchema = z.string().min(2).max(4096).regex(/^[A-Za-z0-9._~+/-]+={0,2}$/)
const identifier = z.string().min(1).max(192).regex(/^[A-Za-z0-9_-]+$/)
const merchantIdSchema = identifier.min(8).max(191)
const responseEnvelope = z.object({ errors: z.array(z.unknown()).length(0).optional(), error: z.never().optional() }).catchall(z.unknown())
const tokenResponse = z.object({
  access_token: accessTokenSchema,
  refresh_token: secretSchema,
  merchant_id: merchantIdSchema,
  expires_at: z.iso.datetime({ offset: true }).max(48),
  token_type: z.string().regex(/^bearer$/i),
})
const locationList = z.object({ locations: z.array(z.unknown()).max(100).default([]) })
const locationResponse = z.object({
  id: identifier,
  name: z.string().trim().min(1).max(255),
  currency: z.enum(['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'BRL']),
  merchant_id: merchantIdSchema,
  status: z.literal('ACTIVE'),
})

type ApplicationCredentials = { applicationId: string; applicationSecret: string }
type ExchangeInput = ApplicationCredentials & { code: string; redirectUri: string }
type RefreshInput = ApplicationCredentials & { refreshToken: string }
export type SquareSandboxTokens = { accessToken: string; refreshToken: string; merchantId: string; expiresAt: string }
export type SquareSandboxLocation = { id: string; name: string; currency: string; merchantId: string }

function invalidConfig() {
  return new PosError(503, 'square_oauth_config', 'Square Sandbox authorization is not configured.')
}

function invalidResponse() {
  return new PosError(502, 'square_oauth_invalid_response', 'Square Sandbox returned an invalid authorization response.')
}

function unavailable() {
  return new PosError(502, 'square_oauth_unavailable', 'Square Sandbox authorization is unavailable.')
}

function registeredCallback(value: string) {
  if (typeof value !== 'string' || value.length > 2048) throw invalidConfig()
  let url: URL
  try { url = new URL(value) } catch { throw invalidConfig() }
  const permittedProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')
  if (!permittedProtocol || value !== `${url.origin}${callbackPath}`) throw invalidConfig()
  return value
}

/** The caller generates and verifies a session-bound, single-use state. */
export function squareSandboxAuthorizeUrl(applicationId: string, redirectUri: string, state: string): string {
  if (!applicationIdSchema.safeParse(applicationId).success) throw invalidConfig()
  if (!opaque.max(2048).safeParse(state).success) throw new PosError(400, 'square_oauth_state_invalid', 'Square Sandbox authorization state is invalid.')
  const url = new URL('/oauth2/authorize', sandboxOrigin)
  url.search = new URLSearchParams({
    client_id: applicationId,
    response_type: 'code',
    scope: scopes.join(' '),
    redirect_uri: registeredCallback(redirectUri),
    state,
  }).toString()
  return url.toString()
}

async function readLimitedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw invalidResponse()
  if (Number(response.headers.get('content-length')) > bodyLimitBytes) {
    void response.body.cancel().catch(() => {})
    throw invalidResponse()
  }

  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let raw = ''
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > bodyLimitBytes) throw invalidResponse()
      raw += decoder.decode(value, { stream: true })
    }
    return JSON.parse(raw + decoder.decode())
  } catch {
    cancel()
    throw invalidResponse()
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

async function request(
  path: '/oauth2/token' | '/v2/locations',
  fetcher: PosFetch,
  options: { body?: Record<string, string>; accessToken?: string },
) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PosError(504, 'square_oauth_timeout', 'Square Sandbox authorization timed out.'))
      controller.abort()
    }, requestTimeoutMs)
  })
  const send = async () => {
    let response: Response
    try {
      response = await fetcher(new URL(path, sandboxOrigin), {
        method: options.body ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json',
          'Square-Version': squareVersion,
          ...(options.body && { 'Content-Type': 'application/json' }),
          ...(options.accessToken && { Authorization: `Bearer ${options.accessToken}` }),
        },
        body: options.body && JSON.stringify(options.body),
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
      })
    } catch { throw unavailable() }
    if (controller.signal.aborted || response.redirected || !response.ok) {
      void response.body?.cancel().catch(() => {})
      if (!response.redirected && [400, 401, 403].includes(response.status)) {
        throw new PosError(422, 'square_oauth_rejected', 'Square Sandbox rejected the authorization or permissions.')
      }
      throw unavailable()
    }
    const parsed = responseEnvelope.safeParse(await readLimitedJson(response, controller.signal))
    if (!parsed.success) throw invalidResponse()
    return parsed.data
  }
  try {
    return await Promise.race([send(), timeout])
  } catch (error) {
    if (error instanceof PosError) throw error
    throw unavailable()
  } finally {
    clearTimeout(timer)
  }
}

async function obtainToken(credentials: ApplicationCredentials, grant: Record<string, string>, fetcher: PosFetch): Promise<SquareSandboxTokens> {
  if (!applicationIdSchema.safeParse(credentials.applicationId).success || !secretSchema.safeParse(credentials.applicationSecret).success) throw invalidConfig()
  const response = await request('/oauth2/token', fetcher, {
    body: { client_id: credentials.applicationId, client_secret: credentials.applicationSecret, ...grant },
  })
  const parsed = tokenResponse.safeParse(response)
  if (!parsed.success) throw invalidResponse()
  const expiration = new Date(parsed.data.expires_at)
  if (!Number.isFinite(expiration.getTime()) || expiration.getTime() <= Date.now()) throw invalidResponse()
  return { accessToken: parsed.data.access_token, refreshToken: parsed.data.refresh_token, merchantId: parsed.data.merchant_id, expiresAt: expiration.toISOString() }
}

export async function exchangeSquareSandboxCode(input: ExchangeInput, fetcher: PosFetch = fetch): Promise<SquareSandboxTokens> {
  if (!opaque.max(191).safeParse(input.code).success) throw new PosError(400, 'square_oauth_code_invalid', 'Square Sandbox authorization code is invalid.')
  return obtainToken(input, { grant_type: 'authorization_code', code: input.code, redirect_uri: registeredCallback(input.redirectUri) }, fetcher)
}

export async function refreshSquareSandboxToken(input: RefreshInput, fetcher: PosFetch = fetch): Promise<SquareSandboxTokens> {
  if (!secretSchema.safeParse(input.refreshToken).success) throw new PosError(422, 'square_oauth_refresh_invalid', 'Reconnect Square Sandbox to renew authorization.')
  return obtainToken(input, { grant_type: 'refresh_token', refresh_token: input.refreshToken }, fetcher)
}

export async function listSquareSandboxLocations(accessToken: string, fetcher: PosFetch = fetch): Promise<SquareSandboxLocation[]> {
  if (!accessTokenSchema.safeParse(accessToken).success) throw new PosError(422, 'square_oauth_token_invalid', 'Square Sandbox access token is invalid.')
  const response = locationList.safeParse(await request('/v2/locations', fetcher, { accessToken }))
  if (!response.success) throw invalidResponse()

  const locations = new Map<string, SquareSandboxLocation>()
  let merchantId: string | undefined
  for (const entry of response.data.locations) {
    const parsed = locationResponse.safeParse(entry)
    if (!parsed.success) continue
    const location = parsed.data
    if (locations.has(location.id) || (merchantId && merchantId !== location.merchant_id)) throw invalidResponse()
    merchantId = location.merchant_id
    locations.set(location.id, { id: location.id, name: location.name, currency: location.currency, merchantId })
  }
  return [...locations.values()]
}
