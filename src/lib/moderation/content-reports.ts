import { createHash } from 'node:crypto'
import { z } from 'zod'
import { tenantAdminBody } from '@/lib/admin/owned-tenant-administration-http'
import { getIdentityServices } from '@/lib/auth/identity-services'
import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import { UUID, ownedAuthSelected, ownedSessionToken } from '@/lib/auth/owned-principal'
import { getVerifiedGuestPhone } from '@/lib/auth/verified-guest-phone'
import { AdminMenuError } from '@/lib/data/admin-menus'
import { ownedAdminTransaction } from '@/lib/data/admin-menus-runtime'
import { historyForDisplay } from '@/lib/chat-agent'
import { getClientIp, rateLimit } from '@/lib/rate-limit'

const reason = z.enum(['harmful', 'misleading', 'other'])
const tenantSlug = z.string().min(1).max(100).regex(/^[a-z0-9-]+$/)
const reference = z.string().regex(UUID)
const reportInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('merchant'), tenantSlug, reason }),
  z.strictObject({ kind: z.literal('menu'), tenantSlug, reason, target: reference }),
  z.strictObject({ kind: z.literal('assistant'), tenantSlug, reason, target: reference }),
])
const resolutionInput = z.strictObject({ id: reference, decision: z.enum(['action-taken', 'dismissed']) })
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })

function hasSameOrigin(request: Request) {
  try {
    const origin = new URL(request.headers.get('origin') ?? '')
    const url = new URL(request.url)
    return request.headers.get('sec-fetch-site') !== 'cross-site'
      && origin.host.toLowerCase() === request.headers.get('host')?.toLowerCase()
      && (origin.protocol === 'https:' || (origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname) && process.env.NODE_ENV !== 'production'))
  } catch { return false }
}

function failure(error: unknown) {
  if (error instanceof AdminMenuError && error.status < 500) return reply({ error: error.message }, error.status)
  if (error instanceof SyntaxError) return reply({ error: 'Invalid request.' }, 400)
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code === 'P0D03') return reply({ error: 'Platform moderator required.' }, 403)
  console.warn('content_report.unavailable', typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unexpected')
  return reply({ error: 'Reporting is temporarily unavailable.' }, 503)
}

export async function submitContentReport(request: Request) {
  try {
    if (!ownedAuthSelected()) return reply({ error: 'Reporting is temporarily unavailable.' }, 503)
    if (!hasSameOrigin(request)) return reply({ error: 'Origin mismatch.' }, 403)
    if (!(await rateLimit('content-report', getClientIp(request), 10, '10 m')).ok) return reply({ error: 'Too many reports. Please try again later.' }, 429)
    const parsed = reportInput.safeParse(await tenantAdminBody(request))
    if (!parsed.success) return reply({ error: 'Invalid report.' }, 400)

    const input = parsed.data
    let phoneDigits: string | null = null
    if (input.kind === 'assistant') {
      const verifiedPhone = await getVerifiedGuestPhone().catch(() => null)
      if (!verifiedPhone) return reply({ error: 'Sign in to report an assistant answer.' }, 401)
      phoneDigits = verifiedPhone.replace(/\D/g, '')
    }
    const ok = await ownedAdminTransaction(true, async query => (await query(
      'SELECT public.content_report_submit($1,$2,$3,$4,$5) AS ok',
      [input.tenantSlug, input.kind, 'target' in input ? input.target : null, input.reason, phoneDigits],
    )).rows[0]?.ok)
    if (ok !== true) return reply({ error: 'This content is unavailable.' }, 404)
    return reply({ received: true }, 202)
  } catch (error) { return failure(error) }
}

export async function operateContentReports(request: Request) {
  try {
    if (!ownedAuthSelected()) return reply({ error: 'Reporting is temporarily unavailable.' }, 503)
    const origin = new URL(getIdentityServices().config.origin)
    if (request.headers.get('host')?.toLowerCase() !== origin.host.toLowerCase()
      || request.headers.get('sec-fetch-site') === 'cross-site'
      || (request.method === 'POST' && !hasSameOrigin(request))) return reply({ error: 'Origin mismatch.' }, 403)
    const cookie = request.headers.get('cookie')
    const token = ownedSessionToken(cookie, origin.protocol === 'https:')
    const principal = token ? await getOwnedPrincipal() : null
    if (!principal || principal.mustChangePassword || principal.role !== 'superadmin' || !token) return reply({ error: 'Platform moderator required.' }, 403)
    const authority = [principal.userId, createHash('sha256').update(token).digest('hex')]

    if (request.method === 'GET') {
      const reports = await ownedAdminTransaction(false, async query =>
        (await query('SELECT public.content_report_queue($1,$2) AS reports', authority)).rows[0]?.reports)
      if (!Array.isArray(reports)) throw new Error('Missing moderation queue')
      return reply(reports.map(report => ({
        ...report,
        assistant_excerpt: typeof report.assistant_excerpt === 'string'
          ? historyForDisplay([{ role: 'assistant', content: report.assistant_excerpt }])[0]?.content ?? null
          : null,
      })))
    }
    const changed = resolutionInput.safeParse(await tenantAdminBody(request))
    if (!changed.success) return reply({ error: 'Invalid moderation decision.' }, 400)
    const ok = await ownedAdminTransaction(true, async query =>
      (await query('SELECT public.content_report_resolve($1,$2,$3,$4) AS ok', [
        ...authority, changed.data.id, changed.data.decision,
      ])).rows[0]?.ok)
    return ok === true ? reply({ resolved: true }) : reply({ error: 'This report is already closed or unavailable.' }, 409)
  } catch (error) { return failure(error) }
}
