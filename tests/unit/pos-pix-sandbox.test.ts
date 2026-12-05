import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createPixSandbox } from '@/lib/orders/pos-pix-sandbox'
import { createPosPixFixture } from '../../scripts/pos-pix-fixture.mjs'

const scope = { orderId: 'b74c8ace-06a7-4f53-91d1-a5260158849d', amountMinor: 1549 }
const chargeId = 'pxs_0123456789abcdef0123456789abcdef'
const now = '2026-12-04T21:00:00.000Z'
const expiry = '2026-12-04T21:05:00.000Z'

async function withLoopback(server: Server, run: (port: number) => Promise<void>) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing local fixture port')
    await run(address.port)
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
}

function postOutcome(port: number, outcome: string) {
  return fetch(`http://127.0.0.1:${port}/charges/${scope.orderId}/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome }),
  })
}

describe('simulated Pix over loopback HTTP', () => {
  it('creates one unpayable QR for concurrent requests and confirms the exact BRL amount', async () => {
    const fixture = createPosPixFixture({ now: () => Date.parse(now) })
    await withLoopback(fixture.server, async port => {
      const pix = createPixSandbox(port)
      const [first, retry] = await Promise.all([pix.create(scope), pix.create(scope)])
      expect(first).toEqual(retry)
      expect(first).toEqual({
        chargeId: expect.stringMatching(/^pxs_[a-f0-9]{32}$/), amountMinor: scope.amountMinor,
        currency: 'BRL', state: 'pending', payload: expect.stringMatching(/^XPROUT-PIX-TEST:pxs_[a-f0-9]{32}$/),
        expiresAt: expiry, paidMinor: 0, paidAt: null,
      })
      expect((await postOutcome(port, 'paid')).status).toBe(200)
      const paid = await pix.status(scope, first.chargeId)
      expect(paid).toEqual({ ...first, state: 'paid', paidMinor: scope.amountMinor, paidAt: now })
      expect(await pix.create(scope)).toEqual(paid)
      expect((await postOutcome(port, 'canceled')).status).toBe(409)
    })
  })

  it('recovers a lost create while preserving the fixed charge and rejecting repricing', async () => {
    const fixture = createPosPixFixture()
    await withLoopback(fixture.server, async port => {
      const pix = createPixSandbox(port)
      fixture.dropNextCreateResponses(1)
      await expect(pix.create(scope)).rejects.toMatchObject({ code: 'provider_pending' })
      const original = fixture.simulate(scope.orderId, 'paid')
      expect(await pix.create(scope)).toMatchObject({ chargeId: original.chargeId, state: 'paid' })
      await expect(pix.create({ ...scope, amountMinor: scope.amountMinor + 1 }))
        .rejects.toMatchObject({ code: 'reconciliation_required' })
    })
  })

  it('expires at the deadline and never marks an expired charge as paid or replaces its QR', async () => {
    let clock = Date.parse(now)
    const fixture = createPosPixFixture({ now: () => clock })
    await withLoopback(fixture.server, async port => {
      const pix = createPixSandbox(port)
      const first = await pix.create(scope)
      clock = Date.parse(expiry) - 1
      expect(await pix.status(scope, first.chargeId)).toEqual(first)
      clock += 1
      expect((await postOutcome(port, 'paid')).status).toBe(409)
      const expired = { ...first, state: 'expired' }
      expect(await pix.status(scope, first.chargeId)).toEqual(expired)
      expect(await pix.create(scope)).toEqual(expired)
    })
  })

  it('retains provider cancellation across subsequent reads', async () => {
    const fixture = createPosPixFixture()
    await withLoopback(fixture.server, async port => {
      const pix = createPixSandbox(port)
      const first = await pix.create(scope)
      expect((await postOutcome(port, 'canceled')).status).toBe(200)
      expect(await pix.status(scope, first.chargeId)).toEqual({ ...first, state: 'canceled' })
      expect((await postOutcome(port, 'paid')).status).toBe(409)
    })
  })

  const evidence = {
    ...scope, chargeId, simulated: true, currency: 'BRL', state: 'paid', payload: `XPROUT-PIX-TEST:${chargeId}`,
    expiresAt: expiry, paidMinor: scope.amountMinor, paidAt: now,
  }

  it.each([
    { orderId: `${scope.orderId}f` },
    { amountMinor: 1 },
    { currency: 'USD' },
    { simulated: false },
    { chargeId: 'pxs_ffffffffffffffffffffffffffffffff', payload: 'XPROUT-PIX-TEST:pxs_ffffffffffffffffffffffffffffffff' },
    { payload: '000201.untrusted-fixture-data' },
    { expiresAt: '2026-02-30T21:05:00.000Z' },
    { paidMinor: scope.amountMinor - 1 },
    { paidAt: '2026-12-04T21:06:00.000Z' },
    { state: 'pending', paidMinor: 1, paidAt: null },
  ])('rejects unverified provider evidence %j', async patch => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ...evidence, ...patch }))
    })
    await withLoopback(server, async port => {
      await expect(createPixSandbox(port).status(scope, chargeId)).rejects.toMatchObject({ code: 'reconciliation_required' })
    })
  })

  it('does not follow HTTP redirects or trust oversized chunked responses', async () => {
    let hits = 0
    const server = createServer((_request, response) => {
      hits += 1
      if (hits === 1) {
        response.writeHead(302, { Location: '/should-not-follow' })
        response.end()
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.write(' '.repeat(3000))
        response.end(' '.repeat(3000) + JSON.stringify(evidence))
      }
    })
    await withLoopback(server, async port => {
      const pix = createPixSandbox(port)
      await expect(pix.status(scope, chargeId)).rejects.toMatchObject({ code: 'reconciliation_required' })
      expect(hits).toBe(1)
      await expect(pix.status(scope, chargeId)).rejects.toMatchObject({ code: 'reconciliation_required' })
      expect(hits).toBe(2)
    })
  })

  it('rejects an invalid port or a request scope before any HTTP request', async () => {
    expect(() => createPixSandbox(0)).toThrow('reconciliation_required')
    expect(() => createPixSandbox(65536)).toThrow('reconciliation_required')
    const pix = createPixSandbox(23456)
    await expect(pix.create({ ...scope, orderId: '../charges' })).rejects.toMatchObject({ code: 'reconciliation_required' })
    await expect(pix.create({ ...scope, amountMinor: 1.5 })).rejects.toMatchObject({ code: 'reconciliation_required' })
    await expect(pix.status(scope, 'foreign-id')).rejects.toMatchObject({ code: 'reconciliation_required' })
  })
})
