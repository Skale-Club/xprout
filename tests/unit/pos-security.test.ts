import { describe, expect, it } from 'vitest'
import { openPosToken, requirePosSandbox, sealPosToken } from '@/lib/pos/security'
import { POS_GUIDES } from '@/lib/pos/registry'
import { POS_PROVIDERS } from '@/lib/pos/types'
import { posActionSchema, readPosBody } from '@/lib/pos/http'

const env = { POS_ENCRYPTION_KEY: 'ab'.repeat(32) } as unknown as NodeJS.ProcessEnv
describe('POS credentials and activation', () => {
  it('encrypts with fresh nonces and refuses cross-tenant/provider swapping and tampering', () => {
    const token = 'sandbox-secret-do-not-return'
    const first = sealPosToken(token, 'tenant-a', 'square', env)
    expect(first).not.toContain(token)
    expect(first).not.toBe(sealPosToken(token, 'tenant-a', 'square', env))
    expect(openPosToken(first, 'tenant-a', 'square', env)).toBe(token)
    expect(() => openPosToken(first, 'tenant-b', 'square', env)).toThrow('Reconnect')
    expect(() => openPosToken(first, 'tenant-a', 'toast', env)).toThrow('Reconnect')
    const bytes = Buffer.from(first, 'base64'); bytes[30] ^= 1
    expect(() => openPosToken(bytes.toString('base64'), 'tenant-a', 'square', env)).toThrow('Reconnect')
  })
  it('fails closed without a valid encryption key', () => {
    for (const key of [undefined, '', '123', 'z'.repeat(64)]) expect(() => sealPosToken('sandbox', 'a', 'square', { POS_ENCRYPTION_KEY: key } as unknown as NodeJS.ProcessEnv)).toThrow('not configured')
  })
  it('requires explicit sandbox opt-in and never permits production', () => {
    expect(() => requirePosSandbox({ NODE_ENV: 'production', POS_SANDBOX_ENABLED: 'true' })).toThrow()
    expect(() => requirePosSandbox({ NODE_ENV: 'development' })).toThrow()
    expect(() => requirePosSandbox({ NODE_ENV: 'development', POS_SANDBOX_ENABLED: 'true' })).not.toThrow()
  })
  it('includes an access guide and honest implementation status for every provider', () => {
    expect(POS_GUIDES.map(guide => guide.id)).toEqual([...POS_PROVIDERS])
    for (const guide of POS_GUIDES) {
      expect(guide.steps.length).toBeGreaterThanOrEqual(4)
      expect(guide.requirement.length).toBeGreaterThan(20)
      expect(guide.limitations.length).toBeGreaterThan(0)
      expect(guide.documents.every(document => new URL(document.url).protocol === 'https:')).toBe(true)
      expect(['sandbox', 'access_required']).toContain(guide.implementation)
    }
  })
  it('keeps Brazil-only onboarding out of the North American launch catalog and actions', () => {
    expect(POS_PROVIDERS).not.toContain('saipos')
    expect(POS_GUIDES.some(guide => String(guide.id) === 'saipos')).toBe(false)
    expect(posActionSchema.safeParse({ action: 'connect', provider: 'saipos', accessToken: 'fixture-token', locationId: 'fixture-store' }).success).toBe(false)
    expect(posActionSchema.safeParse({ action: 'queue', provider: 'saipos', orderId: '11111111-1111-4111-8111-111111111111' }).success).toBe(false)
  })
})
describe('bounded POS input', () => {
  it('refuses caller-supplied tenant, role, host, price or production environment', () => {
    const body = { action: 'connect', provider: 'square', accessToken: 'sandbox-token', locationId: 'sandbox-location' }
    expect(posActionSchema.safeParse(body).success).toBe(true)
    for (const extra of [{ tenantId: 'someone-else' }, { role: 'superadmin' }, { host: 'https://attacker.test' }, { environment: 'production' }, { price: 1 }]) expect(posActionSchema.safeParse({ ...body, ...extra }).success).toBe(false)
  })
  it('rejects oversized chunked credential bodies without exposing their contents', async () => {
    const secret = 'secret-'.repeat(3000)
    const request = new Request('https://xprout.test/api/admin/pos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken: secret }) })
    await expect(readPosBody(request)).rejects.toMatchObject({ status: 413, code: 'body_too_large' })
  })
  it('requires valid JSON with an appropriate content type', async () => {
    await expect(readPosBody(new Request('https://xprout.test', { method: 'POST', body: '{}' }))).rejects.toMatchObject({ status: 415 })
    await expect(readPosBody(new Request('https://xprout.test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' }))).rejects.toMatchObject({ status: 400 })
  })
})
