import { describe, expect, it, vi } from 'vitest'
import type { AdminMenuQuery } from '@/lib/data/admin-menus'
import { claimPosJob, completePosReconciliation, enqueuePosOrder, pendingPosWork, posJobProvider, posProductOptions, posReconciliationFacts, readPosConnection, readPosOverview, refreshPosJob, setPosAccess, settlePosJob, submittedPosJob } from '@/lib/data/pos'
import type { PosActor, PosProvider, SandboxOrderInput } from '@/lib/pos/types'

const tenantId = 'f22bff67-bd50-4cee-9cf5-3d209c3abac7'
const otherTenant = '2d475e11-e900-4421-9bea-3f03e3b27fdb'
const actorId = 'd66eaa92-ae09-44aa-9f36-f9efaf0b1b1d'
const jobId = 'ac48f269-23cd-469c-9c37-1e730b5fc077'
const orderId = 'a951e0f0-1146-40b2-85a8-b60a0a524583'
const leaseToken = '256c69a5-99ef-439d-a6d0-99d439ea5573'
const actor: PosActor = { actorId, tenantId, role: 'store-admin' }
const ciphertext = 'encrypted-credential-fixture'
const profile = { id: actorId, role: actor.role, tenant_id: tenantId, must_change_password: false, disabled_at: null }
const connection = {
  provider: 'square', location_id: 'LOCATION', merchant_id: 'MERCHANT', display_name: 'Test Cafe',
  revision: 3, currency: 'USD', token_ciphertext: ciphertext,
}
const frozenPayload: SandboxOrderInput = {
  idempotencyKey: `xprout-pos-${jobId}`, reference: orderId,
  items: [{ variationId: 'CATALOG-VARIATION', version: 1_709_032_492_337, quantity: 2 }],
}
const job = {
  id: jobId, order_id: orderId, state: 'sending', connection_revision: connection.revision,
  attempts: 1, payload: frozenPayload, lease_token: leaseToken, lease_until: new Date(1),
  next_attempt_at: new Date(1), lease_active: false,
}

type QueryOverride = (text: string, values: unknown[]) => Record<string, unknown>[] | undefined
function database({ ready = true, providers = ['square'], profileFields = {}, override }: {
  ready?: boolean; providers?: PosProvider[]; profileFields?: Record<string, unknown>; override?: QueryOverride
} = {}) {
  return vi.fn<AdminMenuQuery>(async (text, values = []) => {
    const alternate = override?.(text, values)
    if (alternate !== undefined) return { rows: alternate }
    if (/from public\.profiles p\b/i.test(text)) return { rows: values[0] === actorId ? [{ ...profile, ...profileFields }] : [] }
    if (/to_regclass\(/i.test(text)) return { rows: [{ ready }] }
    if (/^select [\s\S]* from public\.tenants\b/i.test(text)) return { rows: values[0] === tenantId ? [{ id: tenantId }] : [] }
    if (/^select [\s\S]* from public\.pos_tenant_access\b/i.test(text)) return { rows: values[0] === tenantId ? [{ providers }] : [] }
    if (/^select [\s\S]* from public\.pos_connections\b/i.test(text)) return { rows: values[0] === tenantId ? [connection] : [] }
    throw new Error(`Unexpected fixture query: ${text}`)
  })
}

describe('POS data authorization and overview', () => {
  it('refuses a caller claiming an administrator role the stored principal does not have', async () => {
    const query = database({ profileFields: { role: 'store-staff' } })
    await expect(readPosOverview(query, actor, true)).rejects.toMatchObject({ status: 403 })
    expect(query.mock.calls.map(([, values]) => values)).toEqual([[actorId]])
  })

  it('stops a store administrator from reading another tenant before querying POS tables', async () => {
    const query = database()
    await expect(readPosOverview(query, { ...actor, tenantId: otherTenant }, true)).rejects.toMatchObject({ status: 403 })
    expect(query.mock.calls.map(([, values]) => values)).toEqual([[actorId]])
  })

  it('requires platform authority for grants and applies grants and revocation only to the selected tenant', async () => {
    const unprivileged = database()
    await expect(setPosAccess(unprivileged, actor, ['square'])).rejects.toMatchObject({ status: 403 })
    expect(unprivileged).not.toHaveBeenCalled()

    const query = database({
      profileFields: { role: 'superadmin', tenant_id: null },
      override: text => /^(insert into|update) public\.pos_/i.test(text) ? [] : undefined,
    })
    await expect(setPosAccess(query, { ...actor, role: 'superadmin' }, ['toast', 'square', 'square'])).resolves.toBeUndefined()
    const writes = query.mock.calls.filter(([text]) => /^(insert into|update) public\.pos_/i.test(text))
    expect(writes).toHaveLength(2)
    expect(writes[0][1]?.[0]).toBe(tenantId)
    expect(writes[0][1]?.[1]).toHaveLength(2)
    expect(writes[0][1]?.[1]).toEqual(expect.arrayContaining(['toast', 'square']))
    const [revocation, parameters] = writes[1]
    expect(parameters?.[0]).toBe(tenantId)
    expect(revocation).toMatch(/token_ciphertext\s*=\s*null/i)
    expect(revocation).toMatch(/where\s+tenant_id\s*=\s*\$1/i)
  })

  it('refuses a disabled provider before accessing its connection or credential', async () => {
    const query = database({ providers: ['toast'] })
    await expect(readPosConnection(query, actor, 'square')).rejects.toMatchObject({ status: 403, code: 'provider_disabled' })
    expect(query.mock.calls.some(([text]) => /from public\.pos_connections\b/i.test(text))).toBe(false)
  })
  it('rejects excluded-market grants at the repository boundary before any database write', async () => {
    const query = database()
    await expect(setPosAccess(query, { ...actor, role: 'superadmin' }, ['saipos' as PosProvider])).rejects.toMatchObject({ code: 'invalid_providers' })
    expect(query).not.toHaveBeenCalled()
  })

  it('returns an empty setup state before the POS schema is applied', async () => {
    const query = database({ ready: false })
    await expect(readPosOverview(query, actor, true)).resolves.toEqual({
      schemaReady: false, sandboxEnabled: true, allowedProviders: [], connections: [], jobs: [],
    })
    expect(query.mock.calls.some(([text]) => /from public\.pos_/i.test(text))).toBe(false)
  })

  it('returns only the public tenant connection and delivery fields', async () => {
    const privateAccessToken = 'do-not-return-access-token'
    const query = database({ override: (text, values) => {
      if (!/from public\.pos_order_deliveries\b/i.test(text)) return undefined
      expect(values).toEqual([tenantId])
      return [{
        ...job, provider: 'square', state: 'submitted', external_id: 'SQUARE-ORDER', external_state: 'OPEN',
        fulfillment_state: 'PROPOSED', payment_id: 'SQUARE-PAYMENT', created_at: new Date(0), error_code: null,
        access_token: privateAccessToken,
      }]
    } })
    const overview = await readPosOverview(query, actor, true)
    expect(overview.allowedProviders).toEqual(['square'])
    expect(overview.connections).toEqual([{ provider: 'square', locationId: 'LOCATION', merchantId: 'MERCHANT', name: 'Test Cafe', revision: 3, currency: 'USD' }])
    expect(overview.jobs[0]).toMatchObject({ id: jobId, orderId, externalId: 'SQUARE-ORDER', fulfillmentState: 'PROPOSED', paymentId: 'SQUARE-PAYMENT' })
    for (const secret of [ciphertext, privateAccessToken, leaseToken, frozenPayload.idempotencyKey]) expect(JSON.stringify(overview)).not.toContain(secret)
  })
})

describe.each(['clover', 'simphony', 'par'] as const)('%s single-attempt delivery and reconciliation', provider => {
  const payload = { ...frozenPayload, totalMinor: 900, currency: 'USD' }
  const fixture = (fields: Record<string, unknown> = {}) => database({ providers: [provider], override: (text, values) => {
    if (/^select\b[\s\S]*from public\.pos_connections\b/i.test(text)) return [{ ...connection, provider }]
    if (/^select\b[\s\S]*from public\.pos_order_deliveries\b/i.test(text)) {
      expect(values).toEqual([tenantId, jobId, provider])
      return [{ ...job, state: 'blocked', payload, ...fields }]
    }
    if (/^select status from public\.orders/i.test(text)) return [{ status: 'pending' }]
    if (/^update public\.pos_order_deliveries/i.test(text)) return [{ id: jobId }]
    return undefined
  } })
  it('allows the first attempt but never reclaims an expired lease into another create', async () => {
    await expect(claimPosJob(fixture({ attempts: 0, state: 'pending' }), actor, jobId, provider)).resolves.toMatchObject({ claimed: true })
    const expired = fixture({ state: 'sending' })
    await expect(claimPosJob(expired, actor, jobId, provider)).resolves.toMatchObject({ blocked: true, error: { code: `${provider}_reconciliation_required` } })
    expect(expired.mock.calls.some(([text]) => /attempts=attempts\+1/.test(text))).toBe(false)
  })
  it('waits for a running attempt and rejects stale connection or missing frozen evidence', async () => {
    await expect(posReconciliationFacts(fixture({ state: 'sending', lease_until: new Date(Date.now() + 60_000) }), actor, jobId, false, provider)).rejects.toMatchObject({ code: 'delivery_busy' })
    await expect(posReconciliationFacts(fixture({ connection_revision: 2 }), actor, jobId, false, provider)).rejects.toMatchObject({ code: 'connection_changed' })
    await expect(posReconciliationFacts(fixture({ payload: null }), actor, jobId, false, provider)).rejects.toMatchObject({ code: 'reconciliation_unavailable' })
    await expect(posReconciliationFacts(fixture({ attempts: 0 }), actor, jobId, false, provider)).rejects.toMatchObject({ code: 'reconciliation_unavailable' })
  })
  it('requires the frozen amount/currency and current connection when saving a reconciled receipt', async () => {
    const query = fixture()
    const result = { externalId: 'CLOVER-ORDER', state: 'OPEN', totalMinor: 900, currency: 'USD' }
    await expect(completePosReconciliation(query, actor, jobId, 3, { ...result, totalMinor: 901 }, provider)).rejects.toMatchObject({ code: 'provider_total_mismatch' })
    expect(query.mock.calls.some(([text]) => /^update/i.test(text))).toBe(false)
    await expect(completePosReconciliation(query, actor, jobId, 3, result, provider)).resolves.toBeUndefined()
    const write = query.mock.calls.find(([text]) => /^update/i.test(text))
    expect(write?.[0]).toContain('provider=$7')
    expect(write?.[1]?.[6]).toBe(provider)
    expect(write?.[1]?.slice(0, 3)).toEqual([tenantId, jobId, 'CLOVER-ORDER'])
    expect(query.mock.calls.some(([text]) => /pos_order_deliveries.*attempts=0/.test(text))).toBe(false)
  })
  it('persists ambiguity as blocked instead of a retryable failed delivery', async () => {
    const query = vi.fn<AdminMenuQuery>().mockResolvedValue({ rows: [{ id: jobId }] })
    await settlePosJob(query, tenantId, jobId, leaseToken, { errorCode: `${provider}_timeout`, blocked: true })
    expect(query.mock.calls[0][1]?.[3]).toBe('blocked')
  })
})

function deliveryDatabase(jobFields: Record<string, unknown> = {}, status = 'paid') {
  return database({ override: (text, values) => {
    if (/^select\b[\s\S]*from public\.pos_order_deliveries\b/i.test(text)) {
      expect(values.slice(0, 2)).toEqual([tenantId, jobId])
      return [{ ...job, ...jobFields }]
    }
    if (/^select\b[\s\S]*from public\.orders\b/i.test(text)) {
      expect(values).toEqual([tenantId, orderId])
      return [{ status }]
    }
    if (/^update public\.pos_order_deliveries\b/i.test(text)) return [{ id: jobId }]
    return undefined
  } })
}

describe('POS delivery ownership and retries', () => {
  it('rejects a job from an older connection before attempting a new send', async () => {
    const query = deliveryDatabase({ connection_revision: 2 })
    await expect(claimPosJob(query, actor, jobId)).rejects.toMatchObject({ status: 409, code: 'connection_changed' })
    expect(query.mock.calls.some(([text]) => /update public\.pos_order_deliveries/i.test(text))).toBe(false)
  })

  it('refuses a running job on an active lease', async () => {
    const query = deliveryDatabase({ lease_until: new Date(Date.now() + 60_000), lease_active: true })
    await expect(claimPosJob(query, actor, jobId)).rejects.toMatchObject({ status: 409, code: 'delivery_busy' })
    expect(query.mock.calls.some(([text]) => /update public\.pos_order_deliveries/i.test(text))).toBe(false)
  })

  it('reclaims an expired lease with a different lease token and the same frozen Square payload', async () => {
    const query = deliveryDatabase()
    const claim = await claimPosJob(query, actor, jobId)
    expect(claim).toMatchObject({ claimed: true, payload: frozenPayload })
    if (!('claimed' in claim)) throw new Error('Expected the expired delivery lease to be reclaimed')
    expect(claim.leaseToken).not.toBe(leaseToken)
    expect(claim.payload?.idempotencyKey).toBe(frozenPayload.idempotencyKey)
    expect(claim.payload?.reference).toBe(orderId)
    const write = query.mock.calls.find(([text]) => /^update public\.pos_order_deliveries\b/i.test(text))
    expect(write?.[1]?.slice(0, 2)).toEqual([tenantId, jobId])
    expect(write?.[1]).toContain(claim.leaseToken)
    expect(write?.[1]).toContain(JSON.stringify(frozenPayload))
    expect(query.mock.calls.some(([text]) => /from public\.order_items/i.test(text))).toBe(false)
  })

  it('cannot send a canceled order even after the payload was frozen', async () => {
    const query = deliveryDatabase({}, 'cancelled')
    await expect(claimPosJob(query, actor, jobId)).resolves.toMatchObject({ blocked: true, error: { code: 'order_not_releasable' } })
    const writes = query.mock.calls.filter(([text]) => /^update public\.pos_order_deliveries\b/i.test(text))
    expect(writes).toHaveLength(1)
    expect(writes[0][1]).toEqual([tenantId, jobId, 'order_not_releasable'])
    expect(writes[0][1]).not.toContain(JSON.stringify(frozenPayload))
  })

  it('requires a matching tenant, job and active lease to settle a delivery', async () => {
    const query = vi.fn<AdminMenuQuery>().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: jobId }] })
    const result = { externalId: 'SQUARE-ORDER', state: 'OPEN', fulfillmentState: 'PROPOSED' }
    await expect(settlePosJob(query, tenantId, jobId, leaseToken, result)).rejects.toMatchObject({ status: 409, code: 'lease_expired' })
    await expect(settlePosJob(query, tenantId, jobId, leaseToken, result)).resolves.toBeUndefined()
    for (const [text, values] of query.mock.calls) {
      expect(values?.slice(0, 3)).toEqual([tenantId, jobId, leaseToken])
      expect(text).toMatch(/lease_token\s*=\s*\$3/i)
      expect(text).toMatch(/returning\s+id/i)
    }
  })

  it('returns exact submitted delivery evidence without relying on the latest jobs list', async () => {
    const query = database({ override: (text, values) => {
      if (!/from public\.pos_order_deliveries\b/i.test(text)) return undefined
      expect(values).toEqual([tenantId, jobId, connection.revision, 'square'])
      return [{ external_id: 'SQUARE-ORDER', order_id: orderId }]
    } })
    await expect(submittedPosJob(query, actor, jobId)).resolves.toMatchObject({ externalId: 'SQUARE-ORDER', reference: orderId })
  })

  it('does not claim automatic work without a current authorized connection owner', async () => {
    const query = database({ override: text => {
      if (/from public\.pos_connections c[\s\S]*connected_by/i.test(text)) return []
      return undefined
    } })
    await expect(pendingPosWork(query, tenantId)).resolves.toBeNull()
    expect(query.mock.calls.some(([text]) => /from public\.pos_order_deliveries/i.test(text))).toBe(false)
  })

  it('rejects an order the tenant does not own before enqueueing it', async () => {
    const query = database({ override: (text, values) => {
      if (!/^select\b[\s\S]*from public\.orders\b/i.test(text)) return undefined
      expect(values).toEqual([tenantId, orderId])
      return []
    } })
    await expect(enqueuePosOrder(query, actor, orderId)).rejects.toMatchObject({ status: 404, code: 'order_not_found' })
    expect(query.mock.calls.some(([text]) => /^insert into public\.pos_order_deliveries\b/i.test(text))).toBe(false)
  })
  it('reads a job provider only within the verified tenant and does not fall back to Square', async () => {
    const query = database({ override: (text, values) => {
      if (!/^select provider from public\.pos_order_deliveries/i.test(text)) return undefined
      expect(values).toEqual([tenantId, jobId])
      return [{ provider: 'toast' }]
    } })
    await expect(posJobProvider(query, actor, jobId)).resolves.toBe('toast')
    await expect(posJobProvider(query, { ...actor, tenantId: otherTenant }, jobId)).rejects.toMatchObject({ status: 403 })
    const missing = database({ override: text => /from public\.pos_order_deliveries/i.test(text) ? [] : undefined })
    await expect(posJobProvider(missing, actor, jobId)).rejects.toMatchObject({ code: 'job_not_found' })
  })
  it('claims and maps Toast with its own provider and connection revision', async () => {
    const query = database({ providers: ['toast'], override: (text, values) => {
      if (/^select\b[\s\S]*from public\.pos_connections\b/i.test(text)) return [{ ...connection, provider: 'toast' }]
      if (/^select \* from public\.pos_order_deliveries/i.test(text)) {
        expect(values).toEqual([tenantId, jobId, 'toast'])
        return [job]
      }
      if (/^select status from public\.orders/i.test(text)) return [{ status: 'pending' }]
      if (/^update public\.pos_order_deliveries/i.test(text)) return [{ id: jobId }]
      if (/from public\.products p left join public\.pos_product_mappings/i.test(text)) {
        expect(values).toEqual([tenantId, 'toast'])
        expect(text).toContain('m.provider=$2')
        return []
      }
      return undefined
    } })
    await expect(claimPosJob(query, actor, jobId, 'toast')).resolves.toMatchObject({ claimed: true, connection: { provider: 'toast' } })
    await expect(posProductOptions(query, actor, 'toast')).resolves.toEqual([])
  })
  it('refuses a status write when the provider or connection no longer matches the delivery', async () => {
    const query = database({ providers: ['toast'], override: (text, values) => {
      if (/^select\b[\s\S]*from public\.pos_connections\b/i.test(text)) return [{ ...connection, provider: 'toast' }]
      if (/^update public\.pos_order_deliveries/i.test(text)) {
        expect(values.at(-1)).toBe('toast')
        expect(text).toMatch(/provider=\$7/)
        return []
      }
      return undefined
    } })
    await expect(refreshPosJob(query, actor, jobId, { externalId: 'toast-order', state: 'OPEN' }, 3, 'toast')).rejects.toMatchObject({ code: 'connection_changed' })
  })
  it.each(['toast', 'clover', 'simphony', 'par'] as const)('does not export an already paid %s order as an unpaid POS check', async provider => {
    const query = database({ providers: [provider], override: text => {
      if (/^select\b[\s\S]*from public\.pos_connections\b/i.test(text)) return [{ ...connection, provider }]
      if (/^select \* from public\.pos_order_deliveries/i.test(text)) return [{ ...job, attempts: 0 }]
      if (/^select status from public\.orders/i.test(text)) return [{ status: 'paid' }]
      if (/^update public\.pos_order_deliveries/i.test(text)) return [{ id: jobId }]
      return undefined
    } })
    await expect(claimPosJob(query, actor, jobId, provider)).resolves.toMatchObject({ blocked: true, error: { code: `${provider}_payment_unverified` } })
    expect(query.mock.calls.some(([text]) => /state='sending'/i.test(text))).toBe(false)
  })
})
