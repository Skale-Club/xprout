import { createHash, randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIdentityHttp, type IdentityHttpDependencies } from '@/lib/auth/identity-http'
import { IdentityStore } from '@/lib/auth/identity-store'
import { isPlayReviewProjectId, isPlayReviewUserId, readPlayReviewAuthConfig } from '@/lib/auth/play-review-config'
import { isPlayReviewTenantId } from '@/lib/google-play/review-policy'
import { createGoogleAccountLookup } from '@/lib/auth/google-account-lookup'

const userId = 'f2363a4e-5da2-4ca5-b627-79b4fcbdb501'
const tenantId = '104ca78c-a0f4-435d-a66e-a19d3fda3b3a'
const projectId = 'xprout-play-review-fixture'
const subject = 'fictional-firebase-reviewer'
const email = 'reviewer@example.test'
const origin = 'https://identity.example.test'

function enabled() {
  const environment = {
    OWNED_AUTH_ENABLED: 'true', GOOGLE_AUTH_ENABLED: 'true', PLAY_REVIEW_AUTH_ENABLED: 'true',
    PLAY_REVIEW_AUTH_PROJECT_ID: projectId, PLAY_REVIEW_AUTH_SUBJECT: subject, PLAY_REVIEW_AUTH_EMAIL: email,
    PLAY_REVIEW_FIREBASE_API_KEY: 'fictional-public-web-config', PLAY_REVIEW_FIREBASE_PROJECT_NUMBER: '111111111111',
    PLAY_REVIEW_AUTH_USER_ID: userId, PLAY_REVIEW_TENANT_ID: tenantId,
  }
  for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value)
  return environment
}

afterEach(() => vi.unstubAllEnvs())

describe('reviewer identity policy', () => {
  it('requires owned auth and a separate project, with durable local pins when login is disabled', () => {
    const env = enabled()
    expect(readPlayReviewAuthConfig()).toMatchObject({ userId, tenantId, projectId, subject, email })
    expect(readPlayReviewAuthConfig({ ...env, DEV_GOOGLE_AUTH_PROJECT_ID: projectId })).toBeNull()
    expect(readPlayReviewAuthConfig({ ...env, FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' })).toBeNull()
    expect(readPlayReviewAuthConfig({ ...env, OWNED_AUTH_ENABLED: 'false' })).toBeNull()
    vi.stubEnv('PLAY_REVIEW_AUTH_ENABLED', 'false')
    expect(readPlayReviewAuthConfig()).toBeNull()
    expect(isPlayReviewUserId(userId)).toBe(true)
    expect(isPlayReviewTenantId(tenantId)).toBe(true)
    expect(isPlayReviewProjectId(projectId)).toBe(true)
    vi.stubEnv('PLAY_REVIEW_AUTH_PROJECT_ID', 'skaleclub')
    expect(isPlayReviewProjectId('skaleclub')).toBe(false)
  })

  it('checks the exact current provider account and its verified address', async () => {
    const request = vi.fn<typeof fetch>()
    const lookup = createGoogleAccountLookup(async () => 'test-access-token', request, 8_000, email)
    const provider = { projectId, subject }
    const record = { localId: subject, email, emailVerified: true, validSince: '1735670400' }
    request.mockResolvedValueOnce(Response.json({ users: [record] }))
    await expect(lookup(provider)).resolves.toEqual({ disabled: false, validSince: 1735670400 })
    expect(request).toHaveBeenCalledWith(
      `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:lookup`,
      expect.objectContaining({
        body: JSON.stringify({ localId: [subject] }),
        headers: expect.objectContaining({ 'X-Goog-FieldMask': expect.stringContaining('users.emailVerified') }),
      }),
    )
    for (const changes of [{ emailVerified: false }, { email: 'other@example.test' }, { localId: 'other-uid' }]) {
      request.mockResolvedValueOnce(Response.json({ users: [{ ...record, ...changes }] }))
      await expect(lookup(provider)).rejects.toThrow('Identity provider account status unavailable')
    }
  })
})

function database() {
  const state = { eligible: true, provider: 'password', projectId, subject, accountDisabled: false, providerDisabled: false }
  const authenticatedAt = new Date(Math.floor(Date.now() / 1000) * 1000)
  const query = vi.fn(async (sql: string, _values?: unknown[]) => {
    if (sql.includes('SELECT s.user_id')) return {
      rows: state.accountDisabled ? [] : [{
        user_id: userId, authenticated_at: authenticatedAt, project_id: state.projectId, subject: state.subject, provider: state.provider,
      }],
    }
    if (sql.includes('JOIN public.profiles p')) return { rows: state.eligible ? [{ id: userId, session_version: 3 }] : [] }
    if (sql.includes('SELECT a.id,a.session_version,b.provider')) return { rows: [{ id: userId, session_version: 3, provider: state.provider }] }
    return { rows: [] }
  })
  const connect = vi.fn(async () => ({ query, release: vi.fn() }))
  const status = vi.fn(async () => ({ disabled: state.providerDisabled, validSince: 0 }))
  const store = new IdentityStore({ connect, query } as unknown as Pool, status)
  const token = randomBytes(32).toString('base64url')
  const proof = { projectId, subject, provider: 'password' as const, email, authenticatedAt: authenticatedAt.getTime() / 1000 }
  return { state, query, connect, status, store, proof, token }
}

describe('reviewer native sessions', () => {
  it('locks and verifies the exact pre-existing account and only stores the new session hash', async () => {
    enabled()
    const db = database()
    const session = await db.store.createPlayReviewSession(db.proof)
    expect(db.status).toHaveBeenCalledWith(db.proof)
    const eligibility = db.query.mock.calls.find(([sql]) => sql.includes('JOIN public.profiles p'))
    expect(eligibility?.[0]).toContain('b.provider=$6')
    expect(eligibility?.[0]).toContain("b.binding_proof='operator-recovery'")
    expect(eligibility?.[0]).toContain('p.role=$7')
    expect(eligibility?.[0]).toContain('t.is_demo IS TRUE')
    expect(eligibility?.[0]).toContain('NOT EXISTS')
    expect(eligibility?.[0]).toContain('FOR SHARE OF p,t')
    expect(eligibility?.[1]).toEqual([userId, projectId, subject, tenantId, 'xprout-play-review', 'password', 'store-admin'])
    const writes = db.query.mock.calls.filter(([sql]) => sql.includes('INSERT'))
    expect(writes).toHaveLength(1)
    expect(writes[0]?.[0]).toContain('INSERT INTO public.app_sessions')
    expect(writes[0]?.[1]?.[0]).toEqual(createHash('sha256').update(session.token).digest('hex'))
  })

  it('never auto-binds an absent, moved or ineligible reviewer', async () => {
    enabled()
    const db = database()
    db.state.eligible = false
    await expect(db.store.createPlayReviewSession(db.proof)).rejects.toThrow('Account unavailable')
    expect(db.query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(db.query.mock.calls.every(([sql]) => !sql.includes('INSERT'))).toBe(true)
    await expect(db.store.session(db.token)).resolves.toBeNull()
  })

  it('rechecks current tenant/binding before provider status and rejects changed or disabled configuration', async () => {
    enabled()
    const db = database()
    await expect(db.store.session(db.token)).resolves.toMatchObject({ userId })
    expect(db.status).toHaveBeenCalledWith({ projectId, subject })
    db.status.mockClear()
    db.state.subject = 'different-identity'
    await expect(db.store.session(db.token)).resolves.toBeNull()
    db.state.subject = subject
    vi.stubEnv('PLAY_REVIEW_AUTH_ENABLED', 'false')
    await expect(db.store.session(db.token)).resolves.toBeNull()
    expect(db.status).not.toHaveBeenCalled()
    expect(db.query.mock.calls.every(([sql]) => !sql.includes('INSERT'))).toBe(true)
  })

  it('refuses a primary binding or ordinary session even if reviewer sign-in is disabled', async () => {
    enabled()
    vi.stubEnv('PLAY_REVIEW_AUTH_ENABLED', 'false')
    const db = database()
    const normal = { ...db.proof, projectId: 'skaleclub', provider: 'google.com' as const }
    db.state.provider = 'google.com'
    db.state.projectId = normal.projectId
    await expect(db.store.bind(normal, userId, 'owned-session')).rejects.toThrow('Account linking unavailable')
    await expect(db.store.createSession(normal)).rejects.toThrow('Account unavailable')
    await expect(db.store.session(db.token)).resolves.toBeNull()
    expect(db.query.mock.calls.every(([sql]) => !sql.includes('INSERT'))).toBe(true)
  })
})

function http() {
  const challenge = 'c'.repeat(43)
  const old = 'a'.repeat(43)
  const token = 'b'.repeat(43)
  const store = {
    issueChallenge: vi.fn(async () => challenge),
    consumeChallenge: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
    owner: vi.fn(), bind: vi.fn(), createSession: vi.fn(), session: vi.fn(),
    logout: vi.fn(), revokeAll: vi.fn(),
  }
  const config = { apiKey: 'public-review-config', projectId, authDomain: projectId + '.firebaseapp.com' }
  const deps: IdentityHttpDependencies = {
    enabled: () => true, origin, config: { apiKey: 'public-main-config', projectId: 'skaleclub', authDomain: 'skaleclub.firebaseapp.com' },
    verifyConfig: vi.fn(), allowRequest: vi.fn(async () => true), verify: vi.fn(), legacyOwner: vi.fn(), store,
    playReviewConfig: vi.fn(async () => ({ ...config, userId, tenantId, email, subject })),
    playReviewLogin: vi.fn(async () => ({ token, expiresAt: new Date(Date.now() + 8 * 3_600_000) })),
    playReviewGuestConfig: vi.fn(async phone => phone === '+12025550132' ? { ...config, userId, email, subject } : null),
    playReviewGuestLogin: vi.fn(async () => ({ token, expiresAt: new Date(Date.now() + 8 * 3_600_000) })),
  }
  const handle = createIdentityHttp(deps)
  function request(operation: string, body?: object, headers?: Record<string,string>) {
    return handle(new Request(origin + '/api/identity/' + operation, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { host: new URL(origin).host, origin, 'content-type': 'application/json', ...headers },
    }), operation)
  }
  const cookies = { cookie: `__Host-xm_identity=${old}; __Host-xm_identity_challenge=${challenge}` }
  return { config, request, deps, store, challenge, old, cookies, token }
}

describe('reviewer HTTP exchange', () => {
  it('exposes only review SDK config and rotates the owned cookie without using primary account linking', async () => {
    const f = http()
    const response = await f.request('play-review-config')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(f.config)
    const body = { idToken: 'signed-review-proof', challenge: f.challenge }
    const login = await f.request('play-review-login', body, f.cookies)
    expect(login.status).toBe(200)
    expect(login.headers.get('set-cookie')).toContain(`__Host-xm_identity=${f.token}; Path=/; HttpOnly; SameSite=Lax`)
    expect(login.headers.get('set-cookie')).toContain('Secure')
    expect(f.store.logout).toHaveBeenCalledWith(f.old)
    expect(f.deps.playReviewLogin).toHaveBeenCalledWith(body.idToken)
    expect((await f.request('play-review-login', body, f.cookies)).status).toBe(403)
    expect(f.deps.verify).not.toHaveBeenCalled()
    expect(f.store.bind).not.toHaveBeenCalled()
  })

  it('keeps the guest SDK request same-origin and uses only its separate guarded exchange', async () => {
    const f = http()
    expect((await f.request('play-review-guest-config')).status).toBe(405)
    expect((await f.request('play-review-guest-config', { phone: '+12025550133' })).status).toBe(404)
    expect((await f.request('play-review-guest-config', { phone: '+12025550132' }, { origin: 'https://other.test' })).status).toBe(403)
    expect(await (await f.request('play-review-guest-config', { phone: '+12025550132' })).json()).toEqual(f.config)
    const body = { idToken: 'provider-signed-guest-phone', challenge: f.challenge }
    expect((await f.request('play-review-guest-login', body)).status).toBe(403)
    expect((await f.request('play-review-guest-login', body, f.cookies)).status).toBe(200)
    expect(f.deps.playReviewGuestLogin).toHaveBeenCalledWith(body.idToken)
    expect(f.deps.playReviewLogin).not.toHaveBeenCalled()
    expect(f.deps.verify).not.toHaveBeenCalled()
  })

  it('rejects cross-origin, rate-limit, preview, extra fields and missing challenge before authenticating', async () => {
    const f = http()
    const body = { idToken: 'signed-review-proof', challenge: f.challenge }
    expect((await f.request('play-review-login', body, { ...f.cookies, origin: 'https://other.test' })).status).toBe(403)
    expect((await f.request('play-review-login', body, { cookie: f.cookies.cookie + '; preview_tenant_id=foreign' })).status).toBe(403)
    expect((await f.request('play-review-login', { ...body, tenantId }, f.cookies)).status).toBe(403)
    expect((await f.request('play-review-login', body)).status).toBe(403)
    f.deps.allowRequest = async () => false
    expect((await f.request('play-review-login', body, f.cookies)).status).toBe(429)
    expect(f.deps.playReviewLogin).not.toHaveBeenCalled()
  })
})
