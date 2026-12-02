import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveCustomDomainRoute } from '@/lib/custom-domain-routing'
import { isPublicPlatformPath } from '@/lib/marketing/public-locale'
import { RESERVED_PATHS } from '@/lib/marketing/reserved-paths'
import { DELETION_PATH, DELETION_SUPPORT_EMAIL, deletionCopy } from '@/lib/account-deletion/copy'

const mocks = vi.hoisted(() => ({
  principal: vi.fn(),
  query: vi.fn(),
}))
vi.mock('@/lib/auth/identity-services', () => ({ getIdentityServices: () => ({ config: { origin: 'https://xprout.app' } }) }))
vi.mock('@/lib/auth/owned-principal-runtime', () => ({ getOwnedPrincipal: mocks.principal }))
vi.mock('@/lib/data/admin-menus-runtime', () => ({
  ownedAdminTransaction: (_write: boolean, fn: (query: typeof mocks.query) => Promise<unknown>) => fn(mocks.query),
}))

import { operateAccountDeletion, requestAccountDeletion } from '@/lib/account-deletion/http'

const actor = 'dc0d4529-3d07-417a-a75c-b5855427464d'
const another = '69820e73-8dc5-4ab8-8379-69ba618948f6'
const plan = 'b5773fb5-b4ef-4a31-a0cb-44186d9adc29'
const cookie = '__Host-xm_identity=' + 'a'.repeat(43)
const verified = (role = 'customer') => ({ role, userId: actor, mustChangePassword: false })

function request(body?: unknown, origin = 'https://xprout.app') {
  return new Request('https://xprout.app/api/account-deletion', {
    method: 'POST', headers: { Host: 'xprout.app', Origin: origin, Cookie: cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  vi.stubEnv('OWNED_AUTH_ENABLED', 'true')
  mocks.principal.mockReset().mockResolvedValue(verified())
  mocks.query.mockReset().mockResolvedValue({ rows: [{ value: { id: plan, status: 'requested' } }] })
})
afterEach(() => vi.unstubAllEnvs())

describe('account deletion entry points', () => {
  it('is globally reserved and localized without a session', () => {
    expect(RESERVED_PATHS.has('delete-account')).toBe(true)
    expect(isPublicPlatformPath(DELETION_PATH)).toBe(true)
    expect(resolveCustomDomainRoute(DELETION_PATH, 'restaurant')).toEqual({ kind: 'pass' })
    expect(resolveCustomDomainRoute('/delete-accounting', 'restaurant')).toEqual({ kind: 'rewrite', pathname: '/restaurant/delete-accounting' })
    expect(Object.keys(deletionCopy)).toEqual(['en','pt','es'])
    expect(DELETION_SUPPORT_EMAIL).toBe('support@xprout.app')
  })

  it('refuses cross-site requests before reading the current account or the database', async () => {
    expect((await requestAccountDeletion(request(undefined, 'https://another.example'))).status).toBe(403)
    expect(mocks.principal).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('always picks the current session as the applicant', async () => {
    const result = await requestAccountDeletion(request({ subjectId: another }))
    expect(result.status).toBe(202)
    expect(result.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.query).toHaveBeenCalledWith(
      'SELECT public.account_deletion_request($1,$2,NULL) AS value',
      [actor, expect.stringMatching(/^[0-9a-f]{64}$/)],
    )
  })

  it('requires a current platform operator and an explicit support ownership attestation', async () => {
    const command = { action: 'record', subjectId: another }
    expect((await operateAccountDeletion(request(command))).status).toBe(403)
    mocks.principal.mockResolvedValue(verified('superadmin'))
    expect((await operateAccountDeletion(request(command))).status).toBe(400)
    expect(mocks.query).not.toHaveBeenCalled()
    expect((await operateAccountDeletion(request({ ...command, ownershipVerified: true }))).status).toBe(200)
    expect(mocks.query).toHaveBeenCalledWith(
      'SELECT public.account_deletion_request($1,$2,$3) AS value',
      [actor, expect.stringMatching(/^[0-9a-f]{64}$/), another],
    )
  })

  it('requires the reviewed plan to apply and reports stale scopes without retrying a mutation', async () => {
    mocks.principal.mockResolvedValue(verified('superadmin'))
    expect((await operateAccountDeletion(request({ action: 'apply', id: another }))).status).toBe(400)
    expect(mocks.query).not.toHaveBeenCalled()
    mocks.query.mockRejectedValueOnce({ code: 'P0D09' })
    const result = await operateAccountDeletion(request({ action: 'apply', id: another, planId: plan }))
    expect(result.status).toBe(409)
    expect(mocks.query).toHaveBeenCalledTimes(1)
  })
})
