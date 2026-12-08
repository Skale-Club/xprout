import { createCipheriv, createDecipheriv, randomBytes, createHmac, timingSafeEqual, createHash } from 'node:crypto'
import { PosError } from './types'

function key(env: Record<string, string | undefined>) {
  const encoded = env.POS_ENCRYPTION_KEY ?? ''
  if (!/^[a-f0-9]{64}$/i.test(encoded)) throw new PosError(503, 'encryption_unconfigured', 'POS credential storage is not configured')
  return Buffer.from(encoded, 'hex')
}
/** Independent AES-GCM key and tenant/provider AAD prevent ciphertext swapping. */
export function sealPosToken(token: string, tenantId: string, provider: string, env = process.env) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(env), iv)
  cipher.setAAD(Buffer.from(`xprout:pos:sandbox:${tenantId}:${provider}`))
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}
export function openPosToken(encrypted: string, tenantId: string, provider: string, env = process.env) {
  try {
    const data = Buffer.from(encrypted, 'base64')
    if (data.length < 29 || data.length > 8192) throw new Error()
    const decipher = createDecipheriv('aes-256-gcm', key(env), data.subarray(0, 12))
    decipher.setAAD(Buffer.from(`xprout:pos:sandbox:${tenantId}:${provider}`))
    decipher.setAuthTag(data.subarray(12, 28))
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
  } catch { throw new PosError(503, 'credentials_unavailable', 'Reconnect this POS to continue') }
}
/** Test setup is opt-in, never a production bypass or an implicit dev egress exemption. */
export function requirePosSandbox(env: Record<string, string | undefined> = process.env) {
  if (!posSandboxSelected(env)) throw new PosError(503, 'sandbox_disabled', 'POS Sandbox is available only in an explicitly enabled development environment')
}
export const posSandboxSelected = (env: Record<string, string | undefined> = process.env) => env.POS_SANDBOX_ENABLED === 'true' && env.NODE_ENV !== 'production'

export type PosOAuthState = { tenantId: string; actorId: string; sessionHash: string; nonce: string; expiresAt: number; provider?: 'square' | 'clover' }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const signature = (encoded: string, env: Record<string, string | undefined>) => createHmac('sha256', key(env)).update(`xprout:pos:square:sandbox:state:${encoded}`).digest()
export const posNonceHash = (nonce: string) => createHash('sha256').update(nonce).digest('hex')
export function signPosOAuthState(actor: { tenantId: string; actorId: string; sessionHash: string }, env = process.env, now = Date.now()) {
  const value: PosOAuthState = { ...actor, nonce: randomBytes(24).toString('base64url'), expiresAt: now + 10 * 60 * 1000 }
  if (!UUID.test(value.tenantId) || !UUID.test(value.actorId) || !/^[a-f0-9]{64}$/.test(value.sessionHash)) throw new PosError(403, 'invalid_session', 'Sign in again before connecting your POS')
  const encoded = Buffer.from(JSON.stringify(value)).toString('base64url')
  return { encoded: `${encoded}.${signature(encoded, env).toString('base64url')}`, value }
}
export function verifyPosOAuthState(encoded: string, env = process.env, now = Date.now()): PosOAuthState {
  try {
    if (encoded.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(encoded)) throw new Error()
    const [body, sig] = encoded.split('.'), actual = Buffer.from(sig, 'base64url'), expected = signature(body, env)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error()
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    const state = parsed as PosOAuthState
    if (!UUID.test(state.tenantId) || !UUID.test(state.actorId) || !/^[a-f0-9]{64}$/.test(state.sessionHash) || !/^[A-Za-z0-9_-]{32}$/.test(state.nonce)
      || !Number.isSafeInteger(state.expiresAt) || state.expiresAt <= now || state.expiresAt > now + 10 * 60 * 1000) throw new Error()
    return state
  } catch { throw new PosError(400, 'invalid_oauth_state', 'This connection link is invalid or expired; start again') }
}

type CloverPublicState = { provider: 'clover'; nonce: string; expiresAt: number }
const cloverSignature = (body: string, env: Record<string, string | undefined>) => createHmac('sha256', key(env)).update(`xprout:pos:clover:sandbox:state:${body}`).digest()
/** Clover sees an opaque attempt, never the actor/tenant/session identifiers. */
export function signCloverOAuthState(actor: Pick<PosOAuthState, 'actorId' | 'tenantId' | 'sessionHash'>, env = process.env, now = Date.now()) {
  if (!UUID.test(actor.tenantId) || !UUID.test(actor.actorId) || !/^[a-f0-9]{64}$/.test(actor.sessionHash)) throw new PosError(403, 'invalid_session', 'Sign in again before connecting your POS')
  const state: CloverPublicState = { provider: 'clover', nonce: randomBytes(24).toString('base64url'), expiresAt: now + 10 * 60 * 1000 }
  const body = Buffer.from(JSON.stringify(state)).toString('base64url')
  return { encoded: `${body}.${cloverSignature(body, env).toString('base64url')}`, value: { ...actor, ...state } }
}
export function verifyCloverOAuthState(encoded: string, env = process.env, now = Date.now()): CloverPublicState {
  try {
    if (encoded.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(encoded)) throw new Error()
    const [body, sig] = encoded.split('.'), actual = Buffer.from(sig, 'base64url'), expected = cloverSignature(body, env)
    if (actual.length !== expected.length || actual.toString('base64url') !== sig || !timingSafeEqual(actual, expected)) throw new Error()
    const value: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    const state = value as CloverPublicState
    if (Object.keys(value).sort().join(',') !== 'expiresAt,nonce,provider' || state.provider !== 'clover'
      || !/^[A-Za-z0-9_-]{32}$/.test(state.nonce) || !Number.isSafeInteger(state.expiresAt)
      || state.expiresAt <= now || state.expiresAt > now + 10 * 60 * 1000) throw new Error()
    return state
  } catch { throw new PosError(400, 'invalid_oauth_state', 'This Clover connection link is invalid or expired; start again') }
}
