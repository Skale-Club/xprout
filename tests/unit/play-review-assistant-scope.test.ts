import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PLAY_REVIEW_TENANT_SLUG } from '@/lib/auth/play-review-config'

const state = vi.hoisted(() => ({
  principal: vi.fn(),
  proofRows: vi.fn(),
  phoneMetadata: vi.fn(),
  report: vi.fn(),
  createSession: vi.fn(),
  readHistory: vi.fn(),
  readTurn: vi.fn(),
  readAudio: vi.fn(),
  providerAccess: vi.fn(),
  externalFetch: vi.fn(),
  sourceClient: vi.fn(),
  headers: vi.fn(),
}))

vi.mock('next/headers', () => ({ headers: state.headers }))
vi.mock('@/lib/auth/owned-principal-runtime', () => ({ getOwnedPrincipal: state.principal }))
vi.mock('@/lib/auth/identity-services', () => ({
  getIdentityServices: () => ({
    config: { origin: 'https://xprout.app' },
    pool: { query: state.proofRows },
    customerAccount: state.phoneMetadata,
  }),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: state.sourceClient, createServiceClient: state.sourceClient }))
vi.mock('@/lib/data/admin-menus-runtime', () => ({
  ownedAdminTransaction: (_write: boolean, fn: (query: typeof state.report) => Promise<unknown>) => fn(state.report),
}))
vi.mock('@/lib/data/public-chat-session-runtime', () => ({ createOwnedPublicChatSession: state.createSession }))
vi.mock('@/lib/data/public-chat-turns-runtime', () => ({
  readOwnedPublicChatHistory: state.readHistory,
  readOwnedPublicChatTurn: state.readTurn,
  readOwnedPublicChatAudio: state.readAudio,
}))
vi.mock('@/lib/ai/access', () => ({ resolveAiAccess: state.providerAccess }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => ({ ok: true }), getClientIp: () => '203.0.113.5' }))
vi.mock('@/lib/observability/with-api', () => ({ withApi: (_label: string, handler: unknown) => handler }))
vi.mock('@/lib/admin/owned-tenant-administration-http', () => ({
  tenantAdminBody: (request: Request) => request.json(),
}))

import { POST as report } from '@/app/api/public/content-reports/route'
import { POST as session } from '@/app/api/public/chat/[slug]/session/route'
import { POST as turn } from '@/app/api/public/chat/[slug]/route'
import { GET as history } from '@/app/api/public/chat/[slug]/history/route'
import { POST as audio } from '@/app/api/public/chat/[slug]/audio/route'

const tenantId = 'b842ece3-c27b-4481-aeef-312cbb77d6c4'
const guestId = 'd98e9398-8c6a-40d1-b14d-49c6680e2bb4'
const messageId = '723f0da9-ec75-4d03-b54f-a423263dba82'
const conversationId = 'a5844cfb-b44e-4d2e-a544-51fb247f5db4'
const phone = '+12025550103'
const subject = 'fixture-guest'
const projectId = 'xprout-play-review-fixture'
const authenticatedAt = new Date('2026-11-01T12:30:00Z')
const origin = 'https://xprout.app'
const context = (slug: string) => ({ params: Promise.resolve({ slug }) })

function reportRequest(slug: string) {
  return new NextRequest(origin + '/api/public/content-reports', {
    method: 'POST',
    headers: { Origin: origin, Host: 'xprout.app', 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'assistant', tenantSlug: slug, target: messageId, reason: 'other' }),
  })
}

beforeEach(() => {
  const env = {
    OWNED_AUTH_ENABLED: 'true', GOOGLE_AUTH_ENABLED: 'true', OWNED_ADMIN_MENUS_ENABLED: 'true',
    PLAY_REVIEW_AUTH_ENABLED: 'true', PLAY_REVIEW_AUTH_PROJECT_ID: projectId,
    PLAY_REVIEW_FIREBASE_PROJECT_NUMBER: '111111111111', PLAY_REVIEW_FIREBASE_API_KEY: 'fictional-public-fixture-config',
    PLAY_REVIEW_AUTH_USER_ID: '31756234-7843-4c4e-955b-e768f6e93bdb', PLAY_REVIEW_AUTH_SUBJECT: 'fixture-owner',
    PLAY_REVIEW_AUTH_EMAIL: 'fixture@example.test', PLAY_REVIEW_TENANT_ID: tenantId,
    PLAY_REVIEW_GUEST_AUTH_USER_ID: guestId, PLAY_REVIEW_GUEST_AUTH_SUBJECT: subject,
    PLAY_REVIEW_GUEST_AUTH_PHONE: phone,
  }
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  vi.stubGlobal('fetch', state.externalFetch)
  state.externalFetch.mockRejectedValue(new Error('Unexpected external provider call'))
  state.headers.mockResolvedValue(new Headers({ Host: 'xprout.app', Cookie: '__Host-xm_identity=' + 'a'.repeat(43) }))
  state.principal.mockResolvedValue({
    userId: guestId, role: 'customer', tenantId, tenant: { id: tenantId, slug: PLAY_REVIEW_TENANT_SLUG },
    mustChangePassword: false, authenticatedAt,
  })
  state.proofRows.mockResolvedValue({ rows: [{ user_id: guestId, authenticated_at: authenticatedAt, project_id: projectId, subject, provider: 'phone' }] })
  state.phoneMetadata.mockResolvedValue({ phoneE164: phone, disabled: false, validSince: 0 })
  state.report.mockResolvedValue({ rows: [{ ok: true }] })
})

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('accepts the review guest’s owned assistant report with current phone evidence scoped to the fixture', async () => {
  const response = await report(reportRequest(PLAY_REVIEW_TENANT_SLUG))
  expect(response.status).toBe(202)
  expect(await response.json()).toEqual({ received: true })
  expect(state.proofRows).toHaveBeenCalledTimes(1)
  expect(state.phoneMetadata).toHaveBeenCalledExactlyOnceWith({ projectId, subject })
  expect(state.report).toHaveBeenCalledExactlyOnceWith(
    'SELECT public.content_report_submit($1,$2,$3,$4,$5) AS ok',
    [PLAY_REVIEW_TENANT_SLUG, 'assistant', messageId, 'other', phone.slice(1)],
  )
  expect(state.sourceClient).not.toHaveBeenCalled()
  expect(state.externalFetch).not.toHaveBeenCalled()
})

it('rejects a review guest with a changed provider number before writing a report', async () => {
  state.phoneMetadata.mockResolvedValue({ phoneE164: '+12025550104', disabled: false, validSince: 0 })
  expect((await report(reportRequest(PLAY_REVIEW_TENANT_SLUG))).status).toBe(401)
  expect(state.report).not.toHaveBeenCalled()
})

it('denies all assistant entry points for a review guest outside the fixture before persistence or provider work', async () => {
  const slug = 'another-restaurant'
  const chat = origin + '/api/public/chat/' + slug
  const recording = new FormData()
  recording.set('audio', new Blob(['synthetic audio bytes'], { type: 'audio/wav' }), 'sample.wav')
  recording.set('conversation_id', conversationId)
  const responses = [
    await report(reportRequest(slug)),
    await session(new NextRequest(chat + '/session', { method: 'POST' }), context(slug)),
    await turn(new NextRequest(chat, { method: 'POST', body: JSON.stringify({ conversation_id: conversationId, message: 'Sample question' }) }), context(slug)),
    await history(new NextRequest(chat + '/history?conversation_id=' + conversationId), context(slug)),
    await audio(new NextRequest(chat + '/audio', { method: 'POST', body: recording }), context(slug)),
  ]
  for (const response of responses) {
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Review access is limited to the sample restaurant.' })
  }
  for (const boundary of [state.proofRows, state.phoneMetadata, state.report, state.createSession,
    state.readHistory, state.readTurn, state.readAudio, state.providerAccess, state.externalFetch, state.sourceClient]) {
    expect(boundary).not.toHaveBeenCalled()
  }
})
