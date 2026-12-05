import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const host = '127.0.0.1'
const readerId = 'tmr_rehearsal'
const locationId = 'tml_rehearsal'
const readerPath = `/v1/terminal/readers/${readerId}`
const processPath = `${readerPath}/process_payment_intent`
const approved = 'approved'
const declined = 'declined'
const canceled = 'canceled'

class FixtureError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function readBody(request, type) {
  if (request.headers['content-type']?.split(';')[0].trim() !== type) {
    throw new FixtureError(415, `Expected ${type}`)
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 8192) throw new FixtureError(413, 'Fixture request is too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function readSimulation(body) {
  try {
    const value = JSON.parse(body)
    if (value && Object.keys(value).length === 1 && [approved, declined, canceled].includes(value.outcome)) {
      return value.outcome
    }
  } catch {
    // Return the same documented error for invalid JSON and an invalid outcome.
  }
  throw new FixtureError(400, 'Choose approved, declined, or canceled')
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

/** A synthetic provider used only through an explicitly bound loopback server. */
export function createPosTerminalFixture() {
  const intents = new Map()
  const writes = new Map()
  let responsesToDrop = 0
  let readerAction = null
  const reader = () => ({
    id: readerId, object: 'terminal.reader', location: locationId, livemode: false,
    device_type: 'simulated_wisepos_e', status: 'online', action: readerAction,
  })

  /** @param {'approved'|'declined'|'canceled'} outcome */
  function presentCard(outcome) {
    if (![approved, declined, canceled].includes(outcome)) throw new FixtureError(400, 'Unknown card outcome')
    const intent = intents.get(readerAction?.process_payment_intent.payment_intent)
    const waiting = readerAction?.status === 'in_progress'
    const cancelDecline = outcome === canceled && readerAction?.failure_code === 'card_declined'
    if (!intent || intent.status !== 'requires_payment_method' || (!waiting && !cancelDecline)) {
      throw new FixtureError(409, 'The simulated reader has no eligible payment')
    }
    if (outcome === approved) {
      intent.status = 'succeeded'
      intent.amount_received = intent.amount
    } else if (outcome === canceled) {
      intent.status = 'canceled'
    }
    intent.last_payment_error = outcome === declined ? { type: 'card_error', code: 'card_declined' } : null
    readerAction = {
      ...readerAction, status: outcome === approved ? 'succeeded' : 'failed',
      failure_code: outcome === declined ? 'card_declined' : outcome === canceled ? 'canceled' : null,
    }
  }

  /** @param {number} count */
  function dropNextProcessResponses(count) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Response count must be a nonnegative integer')
    responsesToDrop = count
  }

  function createIntent(fields) {
    const amount = Number(fields.get('amount'))
    const methods = [...fields].filter(([key]) => /^payment_method_types\[\d*\]$/.test(key)).map(([, value]) => value)
    if (!Number.isSafeInteger(amount) || amount < 50 || amount > 99_999_999 || fields.get('currency') !== 'usd'
      || fields.get('capture_method') !== 'automatic' || methods.length !== 1 || methods[0] !== 'card_present') {
      throw new FixtureError(400, 'Expected a fixed USD card-present payment')
    }
    const metadata = Object.fromEntries([...fields].flatMap(([key, value]) => {
      const match = /^metadata\[([^\[\]]+)\]$/.exec(key)
      return match ? [[match[1], value]] : []
    }))
    const id = `pi_rehearsal${intents.size + 1}`
    const intent = {
      id, object: 'payment_intent', amount, amount_received: 0, currency: 'usd', livemode: false,
      status: 'requires_payment_method', payment_method_types: methods, capture_method: 'automatic',
      metadata, last_payment_error: null,
    }
    intents.set(id, intent)
    return intent
  }

  function processIntent(fields) {
    const intent = intents.get(fields.get('payment_intent'))
    if (!intent || intent.status !== 'requires_payment_method' || fields.get('process_config[skip_tipping]') !== 'true') {
      throw new FixtureError(400, 'Expected an unpaid fixture intent with fixed pricing')
    }
    if (readerAction?.status === 'in_progress') {
      throw new FixtureError(409, 'The simulated reader is busy', 'terminal_reader_busy')
    }
    readerAction = {
      type: 'process_payment_intent', status: 'in_progress', failure_code: null,
      process_payment_intent: { payment_intent: intent.id },
    }
    return reader()
  }

  async function reply(request, response) {
    if (![host, `::ffff:${host}`, '::1'].includes(request.socket.remoteAddress)) {
      throw new FixtureError(403, 'The Terminal fixture is local only')
    }
    const path = new URL(request.url, `http://${host}`).pathname
    if (request.method === 'GET') {
      if (path === readerPath) return reader()
      const intent = /^\/v1\/payment_intents\/(pi_[A-Za-z0-9]+)$/.exec(path)
      if (intent && intents.has(intent[1])) return intents.get(intent[1])
    }
    if (request.method === 'POST' && path === '/__simulate') {
      presentCard(readSimulation(await readBody(request, 'application/json')))
      return { simulated: true }
    }
    if (request.method !== 'POST' || (path !== '/v1/payment_intents' && path !== processPath)) {
      throw new FixtureError(404, 'Unknown fixture endpoint')
    }
    const key = request.headers['idempotency-key']
    if (typeof key !== 'string' || !key.trim() || key.length > 255) throw new FixtureError(400, 'An idempotency key is required')
    const fields = new URLSearchParams(await readBody(request, 'application/x-www-form-urlencoded'))
    fields.sort()
    const fingerprint = fields.toString()
    let write = writes.get(key)
    if (write && (write.path !== path || write.fingerprint !== fingerprint)) {
      throw new FixtureError(400, 'The idempotency key belongs to different request parameters', 'idempotency_key_in_use')
    }
    if (!write) {
      const value = path === processPath ? processIntent(fields) : createIntent(fields)
      write = { path, fingerprint, value: structuredClone(value) }
      writes.set(key, write)
    }
    if (path === processPath && responsesToDrop > 0) {
      responsesToDrop -= 1
      response.destroy()
    }
    return write.value
  }

  const server = createServer((request, response) => {
    void reply(request, response).then(value => {
      if (!response.destroyed) sendJson(response, 200, value)
    }, error => {
      if (response.destroyed) return
      const known = error instanceof FixtureError
      sendJson(response, known ? error.status : 500, {
        error: {
          type: known && error.code === 'idempotency_key_in_use' ? 'idempotency_error' : 'invalid_request_error',
          code: known ? error.code : undefined,
          message: known ? error.message : 'Local Terminal fixture failure',
        },
      })
    })
  })
  return { server, presentCard, dropNextProcessResponses }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argument = process.argv[2] ?? ''
  const port = Number(argument)
  if (process.argv.length !== 3 || !/^\d{4,5}$/.test(argument) || port < 1024 || port > 65535) {
    console.error('Usage: node scripts/pos-terminal-fixture.mjs <port from 1024 to 65535>')
    process.exitCode = 2
  } else {
    const { server } = createPosTerminalFixture()
    server.on('error', () => {
      console.error('Could not start the simulated Terminal reader on the requested loopback port')
      process.exitCode = 1
    })
    server.listen(port, host, () => {
      console.log(`Simulated Terminal reader ${readerId} at ${locationId} on http://${host}:${port}`)
    })
  }
}
