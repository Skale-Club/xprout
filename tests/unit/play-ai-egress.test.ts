import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ playMode: vi.fn(), reviewAdmission: vi.fn(), providerFetch: vi.fn() }))
vi.mock('@/lib/google-play/request-context', () => ({ isPlayMode: mocks.playMode }))
vi.mock('@/lib/ai/play-review-budget', () => ({ allowPlayReviewAiRequest: mocks.reviewAdmission }))
import { meteredFetch } from '@/lib/ai/access'

const reviewTenantId = '40000000-0000-4000-8000-000000000123'
const normalTenantId = '40000000-0000-4000-8000-000000000456'
const platform = { apiKey: 'platform-test-fixture', keySource: 'platform' as const, billable: false, markupPct: 0 }
const charged = { ...platform, billable: true, markupPct: 10 }
const externalTenantChoice = { ...platform, keySource: 'tenant' as const }
const target = 'https://provider.invalid/test'

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('PLAY_REVIEW_TENANT_ID', reviewTenantId)
  vi.stubGlobal('fetch', mocks.providerFetch)
  mocks.reviewAdmission.mockResolvedValue(true)
  mocks.playMode.mockResolvedValue(false)
  mocks.providerFetch.mockResolvedValue(new Response(null, { status: 204 }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('blocks every chargeable Android request before the provider, even direct metering callers', async () => {
  mocks.playMode.mockResolvedValue(true)
  expect((await meteredFetch({ feature: 'blog', tenantId: normalTenantId, choice: charged })(target)).status).toBe(403)
  expect(mocks.providerFetch).not.toHaveBeenCalled()
})

it('preserves included Android use and existing ordinary web billing', async () => {
  mocks.playMode.mockResolvedValue(true)
  expect((await meteredFetch({ feature: 'chat', tenantId: normalTenantId, choice: platform })(target)).status).toBe(204)
  mocks.playMode.mockResolvedValue(false)
  expect((await meteredFetch({ feature: 'chat', tenantId: normalTenantId, choice: charged })(target)).status).toBe(204)
  expect(mocks.reviewAdmission).not.toHaveBeenCalled()
  expect(mocks.providerFetch).toHaveBeenCalledTimes(2)
})

it('restricts review tenant to complimentary platform AI and checks budget every time', async () => {
  expect((await meteredFetch({ feature: 'chat', tenantId: reviewTenantId, choice: charged })(target)).status).toBe(403)
  expect((await meteredFetch({ feature: 'blog', tenantId: reviewTenantId, choice: externalTenantChoice })(target)).status).toBe(403)
  const fetchReview = meteredFetch({ feature: 'chat', tenantId: reviewTenantId, choice: platform })
  expect((await fetchReview(target)).status).toBe(204)
  mocks.reviewAdmission.mockResolvedValue(false)
  expect((await fetchReview(target)).status).toBe(429)
  expect(mocks.reviewAdmission).toHaveBeenCalledTimes(2)
  expect(mocks.reviewAdmission).toHaveBeenCalledWith(reviewTenantId)
  expect(mocks.providerFetch).toHaveBeenCalledOnce()
})
