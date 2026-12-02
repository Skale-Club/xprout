import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeBlogActor, NativeBlogContext } from '@/lib/blog/native/authority'

const mocks = vi.hoisted(() => ({
  budget: vi.fn(), playMode: vi.fn(), phase: vi.fn(), transaction: vi.fn(),
  provider: vi.fn(), platform: vi.fn(), tenant: vi.fn(), authority: vi.fn(),
}))
vi.mock('@/lib/ai/play-review-budget', () => ({ allowPlayReviewAiRequest: mocks.budget }))
vi.mock('@/lib/google-play/request-context', () => ({ isPlayMode: mocks.playMode }))
vi.mock('@/lib/blog/native/runtime', () => ({ nativeBlogPhase: mocks.phase }))
vi.mock('@/lib/data/admin-menus-runtime', () => ({ ownedAdminTransaction: mocks.transaction }))
vi.mock('@/lib/data/ai-access', () => ({
  readPlatformAiRecord: mocks.platform, readTenantAiRecord: mocks.tenant,
}))
vi.mock('@/lib/crypto', () => ({ decryptApiKey: (value: string) => value }))
vi.mock('@/lib/blog/native/authority', () => ({
  nativeBlogScope: (context: NativeBlogContext) => context.kind === 'browser' ? context.actor.scope : context.scope,
  requireNativeBlogContext: mocks.authority,
}))
import { generateNativeBlogPost } from '@/lib/blog/native/generation'
import { readNativeBlogGenerationFacts } from '@/lib/blog/native/generation-data'
import { recordNativeBlogCall } from '@/lib/blog/native/operations'
import { callNativeBlogAi } from '@/lib/blog/native/provider-call'
import {
  checkNativeTelegramWebhook, dispatchNativeDraftNotification, dispatchNativeTelegramAck,
  drainNativeDraftNotifications, reserveNativeDraftNotification, saveNativeTelegramSettings,
} from '@/lib/blog/native/telegram'

const review = '40000000-0000-4000-8000-000000000123'
const ordinary = '40000000-0000-4000-8000-000000000456'
const fixtureActor: NativeBlogActor = {
  scope: review, actorId: 'actor-fixture', sessionHash: 'session-fixture',
  projectId: 'project-fixture', subject: 'subject-fixture',
  authenticatedAt: 1, checkedAt: 1,
}
const reviewer: NativeBlogContext = { kind: 'browser', actor: fixtureActor }
const reviewCron: NativeBlogContext = { kind: 'cron', scope: review }
const normal: NativeBlogContext = { kind: 'browser', actor: { ...fixtureActor, scope: ordinary } }
const platform = { keySource: 'platform' as const, apiKey: 'platform-test-fixture', billable: false, markupPct: 0 }
const charged = { ...platform, billable: true, markupPct: 20 }
const ownKey = { ...platform, keySource: 'tenant' as const }
const call = {
  context: normal, operationId: 'fake-op', claimId: 'fake-claim', index: 0,
  settingsDigest: 'fixture', body: { model: 'model-fixture' },
}
const query = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('PLAY_REVIEW_TENANT_ID', review)
  mocks.budget.mockResolvedValue(true)
  mocks.playMode.mockResolvedValue(false)
  mocks.authority.mockResolvedValue({ name: 'Sample Restaurant', slug: 'sample' })
  mocks.platform.mockResolvedValue({ openrouter_api_key: platform.apiKey, default_billing_mode: 'platform' })
  mocks.tenant.mockResolvedValue({ billing_mode: 'own_key', openrouter_api_key: 'tenant-test-fixture' })
  query.mockImplementation(async (sql: string) => ({
    rows: sql.includes('blog_settings') ? [{ openrouter_api_key: 'override-test-fixture' }] : [],
  }))
})
afterEach(() => vi.unstubAllEnvs())

it('selects complimentary platform AI for the pinned review tenant, including scheduled generation', async () => {
  for (const context of [reviewer, reviewCron]) {
    expect((await readNativeBlogGenerationFacts(query, context))?.choice).toEqual(platform)
  }
  expect((await readNativeBlogGenerationFacts(query, normal))?.choice)
    .toMatchObject({ apiKey: 'override-test-fixture', keySource: 'tenant', billable: false })
})

it('rejects a paid Android post before opening a writable reservation or contacting the provider', async () => {
  mocks.playMode.mockResolvedValue(true)
  mocks.phase.mockResolvedValueOnce({ choice: charged, settings: {} })
  await expect(generateNativeBlogPost(normal, { trigger: 'manual', requestKey: 'fixture' }, mocks.provider))
    .rejects.toThrow('would add a charge')
  expect(mocks.phase).toHaveBeenCalledExactlyOnceWith(normal, false, expect.any(Function))
  expect(mocks.provider).not.toHaveBeenCalled()
})

it('blocks paid Android calls at the provider edge while allowing ordinary web and included Android calls', async () => {
  mocks.playMode.mockResolvedValue(true)
  await expect(callNativeBlogAi({ ...call, choice: charged }, mocks.provider)).rejects.toThrow('would add a charge')
  expect(mocks.phase).not.toHaveBeenCalled()
  expect(mocks.provider).not.toHaveBeenCalled()
  const response = () => Response.json({ usage: { cost: 0.01 }, choices: [] })
  mocks.provider.mockImplementation(async () => response())
  await expect(callNativeBlogAi({ ...call, choice: platform }, mocks.provider)).resolves.toMatchObject({ choices: [] })
  mocks.playMode.mockResolvedValue(false)
  await expect(callNativeBlogAi({ ...call, choice: charged }, mocks.provider)).resolves.toMatchObject({ choices: [] })
  expect(mocks.budget).not.toHaveBeenCalled()
  expect(mocks.provider).toHaveBeenCalledTimes(2)
})

it('checks the quota for each review provider call and refuses external keys or billable selections', async () => {
  for (const choice of [ownKey, charged]) {
    await expect(callNativeBlogAi({ ...call, context: reviewCron, choice }, mocks.provider)).rejects.toThrow('complimentary platform AI')
  }
  mocks.provider.mockImplementation(async () => Response.json({ usage: { cost: 0.01 } }))
  await expect(callNativeBlogAi({ ...call, context: reviewCron, choice: platform }, mocks.provider)).resolves.toBeDefined()
  mocks.budget.mockResolvedValue(false)
  await expect(callNativeBlogAi({ ...call, context: reviewCron, choice: platform }, mocks.provider)).rejects.toThrow('usage limit')
  expect(mocks.budget).toHaveBeenCalledTimes(2)
  expect(mocks.budget).toHaveBeenCalledWith(review)
  expect(mocks.provider).toHaveBeenCalledOnce()
})

it('records real review cost from a stale billable operation without generating an invoiceable entry', async () => {
  query.mockResolvedValueOnce({
    rows: [{ status: 'sending', kind: 'ai', billable: true, markup_pct: 10, tenant_id: review, model: 'fixture', key_source: 'platform' }],
  })
  await recordNativeBlogCall(query, 'op', 'claim', 0, { provider: 'fixture' },
    { costUsd: 0.5, generationId: 'generation-fixture', tokens: 10, inputTokens: 5, outputTokens: 5 })
  const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO public.ai_usage_events'))
  expect(insert?.[1]).toEqual([review, 'fixture', 'platform', false, 0.5, 0, 0, 'generation-fixture', 'op:0'])
})

it('refuses reviewer Telegram setup, tests and queued egress before reading settings or contacting Telegram', async () => {
  await expect(saveNativeTelegramSettings(reviewer, { enabled: true }, 'fixture', mocks.provider)).rejects.toThrow('unavailable for the review')
  await expect(checkNativeTelegramWebhook(reviewer, mocks.provider)).rejects.toThrow('unavailable for the review')
  await expect(dispatchNativeDraftNotification(reviewCron, 'fixture', mocks.provider)).resolves.toEqual({ status: 'skipped' })
  await expect(dispatchNativeTelegramAck(reviewCron, 'fixture', mocks.provider)).resolves.toEqual({ status: 'skipped' })
  await expect(reserveNativeDraftNotification(query, reviewCron,
    { postId: 'fictional', title: 'Draft', excerpt: null, pillarLabel: 'Menu' })).resolves.toBeNull()
  await drainNativeDraftNotifications(reviewCron)
  expect(mocks.phase).not.toHaveBeenCalled()
  expect(mocks.provider).not.toHaveBeenCalled()
  expect(query).not.toHaveBeenCalled()
})

it('continues the existing Telegram workflow for an ordinary restaurant', async () => {
  mocks.phase.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
    status: 'completed', result: { webhook: 'https://fixture.invalid/webhook' },
  })
  await expect(saveNativeTelegramSettings(normal, { enabled: true }, 'fixture', mocks.provider))
    .resolves.toEqual({ ok: true, webhook: 'https://fixture.invalid/webhook' })
  expect(mocks.phase).toHaveBeenCalledTimes(2)
  expect(mocks.provider).not.toHaveBeenCalled()
})
