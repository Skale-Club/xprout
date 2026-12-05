import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createStripeTerminalSandbox, TerminalSandboxError } from '@/lib/orders/pos-terminal-sandbox'
import { createPosTerminalFixture } from '../../scripts/pos-terminal-fixture.mjs'

const scope = {
  readerId: 'tmr_rehearsal', locationId: 'tml_rehearsal',
  attemptId: 'b74c8ace-06a7-4f53-91d1-a5260158849d', amountMinor: 1549,
}
const intentId = 'pi_rehearsal'
const readerUrl = `/v1/terminal/readers/${scope.readerId}`
const intentUrl = `/v1/payment_intents/${intentId}`
const processUrl = `${readerUrl}/process_payment_intent`
const presentUrl = `/v1/test_helpers/terminal/readers/${scope.readerId}/present_payment_method`

type ObservedWrite = { path: string; key: string | undefined; fields: URLSearchParams }

function fixture() {
  const actual = {
    intent: {
      id: intentId, object: 'payment_intent', amount: scope.amountMinor, amount_received: 0, currency: 'usd', livemode: false,
      status: 'requires_payment_method', payment_method_types: ['card_present'], capture_method: 'automatic',
      metadata: {
        xprout_terminal_attempt_id: scope.attemptId,
        xprout_terminal_reader_id: scope.readerId,
        xprout_terminal_location_id: scope.locationId,
      },
      last_payment_error: null as { type: string; code: string } | null,
      client_secret: 'this-must-stay-at-the-provider',
    },
    reader: {
      id: scope.readerId, object: 'terminal.reader', location: scope.locationId, livemode: false, device_type: 'simulated_wisepos_e', status: 'online',
      action: null as { type: string; status: string; process_payment_intent: { payment_intent: string }; failure_code?: string } | null,
    },
    writes: [] as ObservedWrite[],
    approvals: 0,
    processedKeys: new Set<string>(),
    lostProcessResponses: 0,
  }

  function action(status: string, failureCode?: string) {
    return { type: 'process_payment_intent', status, process_payment_intent: { payment_intent: intentId }, failure_code: failureCode }
  }

  async function reply(request: IncomingMessage) {
    const requestPath = new URL(request.url ?? '/', 'http://localhost').pathname
    if (request.method === 'GET') {
      if (requestPath === intentUrl) return actual.intent
      if (requestPath === readerUrl) return actual.reader
      throw new Error(`Unexpected read ${requestPath}`)
    }
    let body = ''
    for await (const chunk of request) body += chunk.toString()
    const fields = new URLSearchParams(body)
    const key = request.headers['idempotency-key']
    actual.writes.push({ path: requestPath, key: typeof key === 'string' ? key : undefined, fields })
    if (requestPath === '/v1/payment_intents') return actual.intent
    if (requestPath === processUrl && typeof key === 'string' && fields.get('payment_intent') === intentId) {
      if (!actual.processedKeys.has(key)) {
        actual.processedKeys.add(key)
        actual.reader.action = action('in_progress')
      }
      if (actual.lostProcessResponses > 0) {
        actual.lostProcessResponses -= 1
        request.socket.destroy()
      }
      return actual.reader
    }
    if (requestPath === presentUrl && actual.reader.action?.status === 'in_progress') {
      if (fields.has('card_present[number]')) {
        actual.reader.action = action('failed', 'card_declined')
        actual.intent.last_payment_error = { type: 'card_error', code: 'card_declined' }
      } else {
        actual.reader.action = action('succeeded')
        actual.intent.status = 'succeeded'
        actual.intent.amount_received = scope.amountMinor
        actual.intent.last_payment_error = null
        actual.approvals += 1
      }
      return actual.reader
    }
    throw new Error(`Unexpected write ${requestPath}`)
  }

  const server = createServer((request, response) => {
    void reply(request).then(body => {
      if (response.destroyed) return
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(body))
    }, error => {
      response.writeHead(400, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: String(error) } }))
    })
  })
  return { actual, server }
}

describe('US Stripe Terminal sandbox protocol over the installed SDK', () => {
  let sandbox: ReturnType<typeof fixture>
  let stripe: Stripe
  let terminal: ReturnType<typeof createStripeTerminalSandbox>

  beforeEach(async () => {
    sandbox = fixture()
    sandbox.server.listen(0, '127.0.0.1')
    await once(sandbox.server, 'listening')
    const address = sandbox.server.address()
    if (!address || typeof address === 'string') throw new Error('Missing local fixture port')
    stripe = new Stripe('sk_test_xprout_loopback_fixture', {
      host: '127.0.0.1', port: address.port, protocol: 'http', maxNetworkRetries: 0, timeout: 2000,
      apiVersion: '2026-04-22.dahlia', telemetry: false,
    })
    terminal = createStripeTerminalSandbox(stripe)
  })

  afterEach(async () => {
    const closed = once(sandbox.server, 'close')
    sandbox.server.close()
    sandbox.server.closeAllConnections()
    await closed
  })

  it('submits a fixed-value card-present attempt and confirms only captured USD', async () => {
    expect(await terminal.createIntent(scope)).toEqual({ intentId })
    expect(await terminal.createIntent(scope)).toEqual({ intentId })
    const [initial, retry] = sandbox.actual.writes
    expect(initial.path).toBe('/v1/payment_intents')
    expect(initial.key).toBeTruthy()
    expect(retry.key).toBe(initial.key)
    expect(Array.from(initial.fields.values())).toContain('card_present')
    expect(initial.fields.get('amount')).toBe('1549')
    expect(initial.fields.get('currency')).toBe('usd')
    expect(initial.fields.get('capture_method')).toBe('automatic')
    expect(initial.fields.get('metadata[xprout_terminal_attempt_id]')).toBe(scope.attemptId)
    expect(initial.fields.get('metadata[xprout_terminal_reader_id]')).toBe(scope.readerId)
    expect(initial.fields.get('metadata[xprout_terminal_location_id]')).toBe(scope.locationId)
    expect(initial.fields.has('metadata[order_id]')).toBe(false)

    expect(await terminal.status(scope, intentId)).toEqual({ state: 'ready' })
    expect(await terminal.process(scope, intentId, 1)).toEqual({ state: 'submitted' })
    expect(sandbox.actual.writes.at(-1)?.fields.get('process_config[skip_tipping]')).toBe('true')
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'waiting' })
    await stripe.testHelpers.terminal.readers.presentPaymentMethod(scope.readerId, { type: 'card_present' })
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'paid' })
    expect(sandbox.actual.approvals).toBe(1)
  })

  it('reuses the same intent with a new reader command after a decline', async () => {
    await terminal.createIntent(scope)
    await terminal.process(scope, intentId, 1)
    await stripe.testHelpers.terminal.readers.presentPaymentMethod(scope.readerId, {
      type: 'card_present', card_present: { number: '4000000000000002' },
    })
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'declined' })
    await terminal.process(scope, intentId, 2)
    await stripe.testHelpers.terminal.readers.presentPaymentMethod(scope.readerId, { type: 'card_present' })
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'paid' })
    const commands = sandbox.actual.writes.filter(write => write.path === processUrl)
    expect(commands).toHaveLength(2)
    expect(commands[0].key).toBeTruthy()
    expect(commands[1].key).not.toBe(commands[0].key)
    expect(commands.every(command => command.fields.get('payment_intent') === intentId)).toBe(true)
    expect(sandbox.actual.writes.filter(write => write.path === '/v1/payment_intents')).toHaveLength(1)
    expect(sandbox.actual.approvals).toBe(1)
  })

  it('recovers a lost process response by reading the original attempt', async () => {
    await terminal.createIntent(scope)
    // The SDK may retry the initial closed connection once even with maxNetworkRetries=0.
    sandbox.actual.lostProcessResponses = 2
    await expect(terminal.process(scope, intentId, 1)).rejects.toBeInstanceOf(TerminalSandboxError)
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'waiting' })
    expect(await terminal.process(scope, intentId, 1)).toEqual({ state: 'submitted' })
    await stripe.testHelpers.terminal.readers.presentPaymentMethod(scope.readerId, { type: 'card_present' })
    sandbox.actual.reader.action = null
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'paid' })
    expect(sandbox.actual.writes.filter(write => write.path === processUrl).length).toBeLessThanOrEqual(2)
    expect(sandbox.actual.processedKeys.size).toBe(1)
    expect(sandbox.actual.approvals).toBe(1)
  })

  it('does not start another action on a busy reader', async () => {
    await terminal.createIntent(scope)
    sandbox.actual.reader.action = {
      type: 'process_payment_intent', status: 'in_progress', process_payment_intent: { payment_intent: 'pi_other' },
    }
    await expect(terminal.process(scope, intentId, 1)).rejects.toMatchObject({ code: 'reader_busy' })
    expect(sandbox.actual.processedKeys.size).toBe(0)
  })

  it('keeps a reader connection failure waiting until intent state is conclusive', async () => {
    await terminal.createIntent(scope)
    await terminal.process(scope, intentId, 1)
    if (!sandbox.actual.reader.action) throw new Error('The fixture did not process a card action')
    sandbox.actual.reader.action.status = 'failed'
    sandbox.actual.reader.action.failure_code = 'connection_error'
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'waiting' })
    await expect(terminal.process(scope, intentId, 2)).rejects.toMatchObject({ code: 'intent_not_ready' })
    expect(sandbox.actual.processedKeys.size).toBe(1)

    sandbox.actual.intent.status = 'canceled'
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'canceled' })
    sandbox.actual.intent.amount_received = 500
    await expect(terminal.status(scope, intentId)).rejects.toMatchObject({ code: 'intent_unverified' })
  })

  it.each([
    { location: 'tml_other' }, { livemode: true }, { device_type: 'wise_pos_e' },
  ])('rejects a reader outside the simulator scope before creating an intent (%o)', async patch => {
    Object.assign(sandbox.actual.reader, patch)
    await expect(terminal.createIntent(scope)).rejects.toBeInstanceOf(TerminalSandboxError)
    expect(sandbox.actual.writes).toHaveLength(0)
  })

  it.each([
    { amount_received: 1548 }, { currency: 'brl' }, { livemode: true }, { amount: 1550 },
    { payment_method_types: ['card'] }, { metadata: { xprout_terminal_attempt_id: 'different' } },
  ])('does not accept mismatched payment evidence (%o)', async patch => {
    Object.assign(sandbox.actual.intent, { status: 'succeeded', amount_received: scope.amountMinor }, patch)
    await expect(terminal.status(scope, intentId)).rejects.toBeInstanceOf(TerminalSandboxError)
    expect(sandbox.actual.writes).toHaveLength(0)
  })
})

it('rehearses SDK retries and simulated outcomes through the reusable loopback fixture', async () => {
  const { server, dropNextProcessResponses, presentCard } = createPosTerminalFixture()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing local fixture port')
    const stripe = new Stripe('sk_test_xprout_loopback_fixture', {
      host: '127.0.0.1', port: address.port, protocol: 'http', maxNetworkRetries: 0, timeout: 2000,
      apiVersion: '2026-04-22.dahlia', telemetry: false,
    })
    const terminal = createStripeTerminalSandbox(stripe)
    const { intentId } = await terminal.createIntent(scope)
    expect(await terminal.createIntent(scope)).toEqual({ intentId })
    await expect(terminal.createIntent({ ...scope, amountMinor: scope.amountMinor + 1 }))
      .rejects.toMatchObject({ code: 'provider_unavailable' })

    dropNextProcessResponses(2)
    await expect(terminal.process(scope, intentId, 1)).rejects.toMatchObject({ code: 'provider_unavailable' })
    expect(await terminal.process(scope, intentId, 1)).toEqual({ state: 'submitted' })
    presentCard('declined')
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'declined' })

    await terminal.process(scope, intentId, 2)
    const simulated = await fetch(`http://127.0.0.1:${address.port}/__simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outcome: 'approved' }),
    })
    expect(simulated.ok).toBe(true)
    expect(await simulated.json()).toEqual({ simulated: true })
    expect(await terminal.status(scope, intentId)).toEqual({ state: 'paid' })
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})
