import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const HOST = '127.0.0.1'
const ORDER_PATH = /^\/charges\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(\/simulate)?$/i
const TTL_MS = 5 * 60 * 1000
const MAX_REQUEST_BYTES = 1024

class FixtureError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new FixtureError(415, 'Expected application/json')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > MAX_REQUEST_BYTES) throw new FixtureError(413, 'Fixture request is too large')
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {
    // Invalid JSON and invalid shapes both get the same fixture error.
  }
  throw new FixtureError(400, 'Expected a JSON object')
}

function send(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

/** A local fixture with deliberately unpayable QR data and no bank credentials. */
export function createPosPixFixture({ now = Date.now } = {}) {
  const charges = new Map()
  let dropped = 0

  function find(orderId, observedAt = now()) {
    const charge = charges.get(orderId)
    if (charge?.state === 'pending' && observedAt >= Date.parse(charge.expiresAt)) charge.state = 'expired'
    return charge
  }

  function put(orderId, amountMinor) {
    const existing = find(orderId)
    if (existing) {
      if (existing.amountMinor !== amountMinor) throw new FixtureError(409, 'Order already has a different Pix amount')
      return existing
    }

    const chargeId = `pxs_${randomUUID().replaceAll('-', '')}`
    const charge = {
      orderId,
      chargeId,
      simulated: true,
      currency: 'BRL',
      amountMinor,
      payload: `XPROUT-PIX-TEST:${chargeId}`,
      expiresAt: new Date(now() + TTL_MS).toISOString(),
      state: 'pending',
      paidMinor: 0,
      paidAt: null,
    }
    charges.set(orderId, charge)
    return charge
  }

  /** @param {string} orderId @param {'paid'|'expired'|'canceled'} outcome */
  function simulate(orderId, outcome) {
    if (!['paid', 'expired', 'canceled'].includes(outcome)) throw new FixtureError(400, 'Unknown simulation outcome')
    const observedAt = now()
    const charge = find(orderId.toLowerCase(), observedAt)
    if (!charge) throw new FixtureError(404, 'Unknown fixture order')
    if (charge.state !== 'pending') throw new FixtureError(409, 'The simulated charge is closed')
    if (outcome === 'paid') {
      charge.paidMinor = charge.amountMinor
      charge.paidAt = new Date(observedAt).toISOString()
    }
    charge.state = outcome
    return structuredClone(charge)
  }

  function dropNextCreateResponses(count) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Expected a nonnegative response count')
    dropped = count
  }

  async function route(request, response) {
    if (request.socket.remoteAddress !== HOST || !/^127\.0\.0\.1(?::[0-9]{1,5})?$/.test(request.headers.host ?? '')) {
      throw new FixtureError(403, 'The Pix fixture is loopback only')
    }
    const path = ORDER_PATH.exec(request.url ?? '')
    if (!path) throw new FixtureError(404, 'Unknown fixture endpoint')
    const orderId = path[1].toLowerCase()
    if (path[2] && request.method === 'POST') {
      const data = await readJson(request)
      if (Object.keys(data).length !== 1) throw new FixtureError(400, 'Expected a simulation outcome')
      return simulate(orderId, data.outcome)
    }
    if (!path[2] && request.method === 'PUT') {
      const data = await readJson(request)
      if (Object.keys(data).length !== 2 || data.currency !== 'BRL' || !Number.isSafeInteger(data.amountMinor)
        || data.amountMinor < 1 || data.amountMinor > 99_999_999) throw new FixtureError(400, 'Expected a fixed BRL amount')
      const charge = put(orderId, data.amountMinor)
      if (dropped > 0) {
        dropped -= 1
        response.destroy()
      }
      return charge
    }
    if (!path[2] && request.method === 'GET') {
      const charge = find(orderId)
      if (charge) return charge
    }
    throw new FixtureError(404, 'Unknown fixture endpoint or order')
  }

  const server = createServer({ requestTimeout: 6000, headersTimeout: 4000 }, (request, response) => {
    void route(request, response).then(value => {
      if (!response.destroyed) send(response, 200, value)
    }, error => {
      if (response.destroyed) return
      if (error instanceof FixtureError) send(response, error.status, { error: error.message })
      else send(response, 500, { error: 'Local Pix fixture failure' })
    })
  })
  return { server, simulate, dropNextCreateResponses }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argument = process.argv[2] ?? ''
  const port = Number(argument)
  if (process.argv.length !== 3 || !/^\d{4,5}$/.test(argument) || port < 1024 || port > 65535) {
    console.error('Usage: node scripts/pos-pix-fixture.mjs <port from 1024 to 65535>')
    process.exitCode = 2
  } else {
    const { server } = createPosPixFixture()
    server.on('error', () => {
      console.error('Could not start the simulated Pix fixture on the requested loopback port')
      process.exitCode = 1
    })
    server.listen(port, HOST, () => {
      console.log(`Simulated Pix fixture on http://${HOST}:${port}`)
    })
  }
}
