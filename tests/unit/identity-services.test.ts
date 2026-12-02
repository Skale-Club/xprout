import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ pool: vi.fn(), config: vi.fn(), lookup: vi.fn(), adc: vi.fn(), token: vi.fn() }))
vi.mock('pg', () => ({ Pool: class { constructor(options: unknown) { mocks.pool(options) }; on() {} } }))
vi.mock('@/lib/auth/identity-runtime-config', () => ({ identityRuntimeConfig: mocks.config }))
vi.mock('@/lib/auth/provider-account-status', () => ({ createGoogleAccountStatusReader: mocks.lookup }))
vi.mock('@/lib/auth/google-runtime-adc', () => ({ readGoogleRuntimeAdc: mocks.adc }))
vi.mock('@/lib/auth/google-x509-access-token', () => ({ getGoogleX509AccessToken: mocks.token }))
beforeEach(() => {
  // The shared pool registry lives on globalThis so it survives module reloads.
  ;(globalThis as Record<symbol, Map<string, unknown> | undefined>)[Symbol.for('xmartmenu.sharedRuntimePools')]?.clear()
  vi.resetModules(); vi.clearAllMocks(); vi.stubEnv('GOOGLE_AUTH_ENABLED', 'true')
  mocks.config.mockReturnValue({ connectionString: 'fixture-only', ssl: false, origin: 'https://fixture.test', web: { projectId: 'fixture' }, projectNumber: '1' })
  mocks.lookup.mockReturnValue(vi.fn())
})
afterEach(() => vi.unstubAllEnvs())

it('shares one bounded IDENTITY pool for all native principal/pilot/shell readers', async () => {
  const { getIdentityServices } = await import('@/lib/auth/identity-services')
  expect(getIdentityServices()).toBe(getIdentityServices())
  expect(mocks.pool).toHaveBeenCalledTimes(1)
  expect(mocks.pool).toHaveBeenCalledWith(expect.objectContaining({ max: 5, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 6000 }))
  expect(mocks.adc).not.toHaveBeenCalled(); expect(mocks.token).not.toHaveBeenCalled()
})

it('only reads the pinned live guest phone in the isolated project and denies incoherent current metadata', async () => {
  const identity = { projectId: 'xprout-play-review-fixture', subject: 'fictional-guest' }
  const phone = '+12025550132'
  for (const [key, value] of Object.entries({
    OWNED_AUTH_ENABLED: 'true', PLAY_REVIEW_AUTH_ENABLED: 'true', PLAY_REVIEW_AUTH_PROJECT_ID: identity.projectId,
    PLAY_REVIEW_FIREBASE_PROJECT_NUMBER: '111111111111', PLAY_REVIEW_FIREBASE_API_KEY: 'fixture-public-web-config',
    PLAY_REVIEW_AUTH_SUBJECT: 'fictional-merchant', PLAY_REVIEW_AUTH_EMAIL: 'reviewer@example.test',
    PLAY_REVIEW_AUTH_USER_ID: 'f2363a4e-5da2-4ca5-b627-79b4fcbdb501', PLAY_REVIEW_TENANT_ID: '104ca78c-a0f4-435d-a66e-a19d3fda3b3a',
    PLAY_REVIEW_GUEST_AUTH_SUBJECT: identity.subject, PLAY_REVIEW_GUEST_AUTH_PHONE: phone,
    PLAY_REVIEW_GUEST_AUTH_USER_ID: '318254cf-3f25-476b-9bbc-fbc37c69afbd',
  })) vi.stubEnv(key, value)
  mocks.adc.mockReturnValue('mock-workload')
  mocks.token.mockResolvedValue('mock-access-token')
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  try {
    const { customerAccount } = (await import('@/lib/auth/identity-services')).getIdentityServices()
    const record = { localId: identity.subject, phoneNumber: phone, providerUserInfo: [{ providerId: 'phone', rawId: phone }] }
    request.mockResolvedValueOnce(Response.json({ users: [record] }))
    await expect(customerAccount(identity)).resolves.toMatchObject({ phoneE164: phone })
    expect(request).toHaveBeenCalledWith('https://identitytoolkit.googleapis.com/v1/projects/' + identity.projectId + '/accounts:lookup',
      expect.objectContaining({ body: JSON.stringify({ localId: [identity.subject] }) }))
    const changedPhone = '+12025550133'
    request.mockResolvedValueOnce(Response.json({ users: [{ ...record, phoneNumber: changedPhone, providerUserInfo: [{ providerId: 'phone', rawId: changedPhone }] }] }))
    await expect(customerAccount(identity)).rejects.toThrow('Identity phone mismatch')
    await expect(customerAccount({ ...identity, subject: 'other-guest' })).rejects.toThrow('Identity project mismatch')
    expect(request).toHaveBeenCalledTimes(2)
  } finally { vi.unstubAllGlobals() }
})

it('does not construct a pool or reuse cached identity services while Google is disabled', async () => {
  const { getIdentityServices } = await import('@/lib/auth/identity-services')
  vi.stubEnv('GOOGLE_AUTH_ENABLED', 'false')
  expect(() => getIdentityServices()).toThrow('unavailable'); expect(mocks.pool).not.toHaveBeenCalled()
  vi.stubEnv('GOOGLE_AUTH_ENABLED', 'true'); getIdentityServices()
  vi.stubEnv('GOOGLE_AUTH_ENABLED', 'false'); expect(() => getIdentityServices()).toThrow('unavailable')
  expect(mocks.pool).toHaveBeenCalledTimes(1)
})
