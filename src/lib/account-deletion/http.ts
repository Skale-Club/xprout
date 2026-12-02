import { createHash } from 'node:crypto'
import { z } from 'zod'
import { getIdentityServices } from '@/lib/auth/identity-services'
import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import { UUID, ownedAuthSelected, ownedSessionToken } from '@/lib/auth/owned-principal'
import { ownedAdminTransaction } from '@/lib/data/admin-menus-runtime'

const operatorCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('record'), subjectId: z.string().regex(UUID), ownershipVerified: z.literal(true) }),
  z.strictObject({ action: z.literal('plan'), id: z.string().regex(UUID) }),
  z.strictObject({ action: z.literal('apply'), id: z.string().regex(UUID), planId: z.string().regex(UUID) }),
])

const reply = (data: unknown, status = 200) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'private, no-store' },
})

class DeletionHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function browserAuthority(request: Request, operator: boolean) {
  if (!ownedAuthSelected()) throw new DeletionHttpError(503, 'Account deletion is temporarily unavailable.')
  const origin = new URL(getIdentityServices().config.origin)
  const cookie = request.headers.get('cookie')
  if (request.headers.get('host')?.toLowerCase() !== origin.host.toLowerCase()
    || request.headers.get('sec-fetch-site') === 'cross-site'
    || (request.method === 'POST' && request.headers.get('origin') !== origin.origin)
    || /(?:^|;)\s*(?:preview_tenant_id|xm_demo)=/.test(cookie ?? '')) {
    throw new DeletionHttpError(403, 'This request must come from the Xprout account website.')
  }

  const token = ownedSessionToken(cookie, origin.protocol === 'https:')
  if (!token) throw new DeletionHttpError(401, 'Sign in to continue.')
  const principal = await getOwnedPrincipal()
  if (!principal || principal.mustChangePassword) throw new DeletionHttpError(401, 'Sign in to continue.')
  if (operator && principal.role !== 'superadmin') throw new DeletionHttpError(403, 'Support operator required.')
  return [principal.userId, createHash('sha256').update(token).digest('hex')] as const
}

async function readCommand(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) throw new DeletionHttpError(400, 'Invalid support action.')
  const chunks: Uint8Array[] = []
  let size = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => {})
      reject(new DeletionHttpError(400, 'The request timed out.'))
    }, 5000)
  })
  try {
    for (;;) {
      const read = await Promise.race([reader.read(), timeout])
      if (read.done) break
      size += read.value.byteLength
      if (size > 2048) {
        void reader.cancel().catch(() => {})
        throw new DeletionHttpError(413, 'The request is too large.')
      }
      chunks.push(read.value)
    }
    const parsed = operatorCommand.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (!parsed.success) throw new DeletionHttpError(400, 'Invalid support action.')
    return parsed.data
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}

function failure(error: unknown) {
  if (error instanceof DeletionHttpError) return reply({ error: error.message }, error.status)
  if (error instanceof SyntaxError) return reply({ error: 'Invalid support action.' }, 400)
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code === 'P0D01') return reply({ error: 'Sign in to continue.' }, 401)
  if (code === 'P0D03') return reply({ error: 'Support operator required.' }, 403)
  if (code === 'P0D04') return reply({ error: 'Account or request not found.' }, 404)
  if (code === 'P0D09') return reply({ error: 'The plan changed or expired. Review it again.' }, 409)
  console.warn('account_deletion.unavailable', typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unexpected')
  return reply({ error: 'Account deletion is temporarily unavailable.' }, 503)
}

export async function requestAccountDeletion(request: Request) {
  try {
    const authority = await browserAuthority(request, false)
    const result = await ownedAdminTransaction(true, async query =>
      (await query('SELECT public.account_deletion_request($1,$2,NULL) AS value', [...authority])).rows[0]?.value)
    if (!result) throw new DeletionHttpError(503, 'Account deletion is temporarily unavailable.')
    return reply(result, 202)
  } catch (error) { return failure(error) }
}

export async function operateAccountDeletion(request: Request) {
  try {
    const authority = await browserAuthority(request, true)
    if (request.method === 'GET') {
      const value = await ownedAdminTransaction(false, async query =>
        (await query('SELECT public.account_deletion_queue($1,$2) AS value', [...authority])).rows[0]?.value)
      return reply(value)
    }
    const command = await readCommand(request)
    const value = await ownedAdminTransaction(true, async query => {
      if (command.action === 'record') {
        return (await query('SELECT public.account_deletion_request($1,$2,$3) AS value', [...authority, command.subjectId])).rows[0]?.value
      }
      return (await query('SELECT public.account_deletion_review($1,$2,$3,$4) AS value', [
        ...authority, command.id, command.action === 'apply' ? command.planId : null,
      ])).rows[0]?.value
    })
    if (!value) throw new DeletionHttpError(503, 'Account deletion is temporarily unavailable.')
    return reply(value)
  } catch (error) { return failure(error) }
}
