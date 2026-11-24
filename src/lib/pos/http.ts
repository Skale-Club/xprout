import { z } from 'zod'
import { getEffectiveTenant } from '../get-effective-tenant'
import { adminChatContext } from '../admin/chat-context'
import { hasSameOriginAdminMutation } from '../data/admin-display-settings'
import { AdminMenuError } from '../data/admin-menus'
import { canManageTenant } from '../auth/role-utils'
import { PosError, POS_PROVIDERS, type PosActor } from './types'

export const posJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } })
export function posFailure(error: unknown) {
  if (error instanceof PosError) return posJson({ error: error.message, code: error.code }, error.status)
  if (error instanceof AdminMenuError && error.status < 500) return posJson({ error: error.message }, error.status)
  return posJson({ error: 'POS setup is unavailable' }, 503)
}
export async function posActor(request?: Request, write = false): Promise<PosActor> {
  if (write && (!request || !hasSameOriginAdminMutation(request))) throw new PosError(403, 'origin_mismatch', 'Origin mismatch')
  const effective = await getEffectiveTenant()
  if (!effective) throw new PosError(401, 'unauthorized', 'Sign in to continue')
  if (!canManageTenant(effective.role)) throw new PosError(403, 'forbidden', 'Only restaurant administrators can manage POS connections')
  const context = await adminChatContext(effective)
  return { ...context, role: effective.role as PosActor['role'] }
}
const cursor = z.string().min(1).max(2048).optional()
export const posActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('connect'), provider: z.enum(POS_PROVIDERS), accessToken: z.string().trim().min(8).max(8000), locationId: z.string().trim().min(1).max(192) }).strict(),
  z.object({ action: z.literal('disconnect'), provider: z.enum(POS_PROVIDERS) }).strict(),
  z.object({ action: z.literal('map'), provider: z.enum(POS_PROVIDERS), productId: z.string().uuid(), variationId: z.string().min(1).max(192), cursor }).strict(),
  z.object({ action: z.literal('queue'), orderId: z.string().uuid(), provider: z.enum(POS_PROVIDERS).default('square') }).strict(),
  z.object({ action: z.literal('send'), jobId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('status'), jobId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('reconcile'), jobId: z.string().uuid(), externalId: z.string().trim().min(1).max(192) }).strict(),
  z.object({ action: z.literal('sandbox-payment'), jobId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('oauth-location'), attempt: z.string().regex(/^[a-f0-9]{64}$/), locationId: z.string().min(1).max(192) }).strict(),
])
/** Bound chunked requests too; never log or echo credential-bearing bodies. */
export async function readPosBody(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new PosError(415, 'invalid_content_type', 'Send a JSON request')
  if (Number(request.headers.get('content-length') ?? 0) > 12288) throw new PosError(413, 'body_too_large', 'POS request is too large')
  const reader = request.body?.getReader()
  if (!reader) throw new PosError(400, 'invalid_body', 'Invalid request')
  let size = 0, raw = ''
  const decoder = new TextDecoder()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => {}); reject(new PosError(408, 'request_timeout', 'Request timed out')) }, 5000) })
  try {
    for (;;) {
      const chunk = await Promise.race([reader.read(), deadline])
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 12288) { void reader.cancel().catch(() => {}); throw new PosError(413, 'body_too_large', 'POS request is too large') }
      raw += decoder.decode(chunk.value, { stream: true })
    }
    raw += decoder.decode()
    try { return JSON.parse(raw) } catch { throw new PosError(400, 'invalid_body', 'Invalid request') }
  } finally { clearTimeout(timer); reader.releaseLock() }
}
