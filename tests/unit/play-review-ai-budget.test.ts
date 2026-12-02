import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ rate: vi.fn(), usage: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rate }))
vi.mock('@/lib/ai/settings-service', () => ({
  startOfMonthIso: () => '2026-12-01T00:00:00.000Z',
  usageByTenant: mocks.usage,
}))
import { allowPlayReviewAiRequest } from '@/lib/ai/play-review-budget'

const tenantId = 'synthetic-review-tenant'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.rate.mockResolvedValue({ ok: true })
  mocks.usage.mockResolvedValue(new Map())
})

it('admits complimentary use under budget with a tenant-wide rolling limit', async () => {
  expect(await allowPlayReviewAiRequest(tenantId)).toBe(true)
  expect(mocks.rate).toHaveBeenCalledWith('play-review-ai', tenantId, 30, '1 h')
  expect(mocks.usage).toHaveBeenCalledWith('2026-12-01T00:00:00.000Z', tenantId)
  mocks.usage.mockResolvedValue(new Map([[tenantId, { costUsd: 0.99 }]]))
  expect(await allowPlayReviewAiRequest(tenantId)).toBe(true)
})

it('refuses after exhaustion or when recorded costs cannot be validated', async () => {
  for (const costUsd of [1, 1.01, NaN, -1]) {
    mocks.usage.mockResolvedValue(new Map([[tenantId, { costUsd }]]))
    expect(await allowPlayReviewAiRequest(tenantId)).toBe(false)
  }
  mocks.usage.mockRejectedValue(Error('ledger unavailable'))
  expect(await allowPlayReviewAiRequest(tenantId)).toBe(false)
})

it('refuses exhausted rate before reading recorded usage', async () => {
  mocks.rate.mockResolvedValue({ ok: false })
  expect(await allowPlayReviewAiRequest(tenantId)).toBe(false)
  expect(mocks.usage).not.toHaveBeenCalled()
})
