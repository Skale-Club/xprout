import { request } from 'node:http'
import { PIX_MAX_MINOR, PIX_MIN_MINOR } from './pos-pix-config'

const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CHARGE_ID = /^pxs_[a-f0-9]{32}$/
const MAX_RESPONSE_BYTES = 4096
const REQUEST_TIMEOUT_MS = 5000

export type PixSandboxScope = { orderId: string; amountMinor: number }
export type PixSandboxState = 'pending' | 'paid' | 'expired' | 'canceled'

export type PixSandboxCharge = {
  chargeId: string
  amountMinor: number
  currency: 'BRL'
  state: PixSandboxState
  payload: string
  expiresAt: string
  paidMinor: number
  paidAt: string | null
}

export class PixSandboxError extends Error {
  constructor(readonly code: 'provider_pending' | 'reconciliation_required') {
    super(code)
    this.name = 'PixSandboxError'
  }
}

function unverified() {
  return new PixSandboxError('reconciliation_required')
}

function canonicalTime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false
  const timestamp = new Date(value)
  return Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value
}

function readCharge(raw: unknown, scope: PixSandboxScope, expectedChargeId?: string): PixSandboxCharge {
  if (!raw || typeof raw !== 'object') throw unverified()
  const { orderId, simulated, chargeId, amountMinor, currency, state, payload, expiresAt, paidMinor, paidAt } =
    raw as Record<string, unknown>
  if (simulated !== true || orderId !== scope.orderId || currency !== 'BRL' || amountMinor !== scope.amountMinor
    || typeof chargeId !== 'string' || !CHARGE_ID.test(chargeId) || (expectedChargeId && chargeId !== expectedChargeId)
    || payload !== `XPROUT-PIX-TEST:${chargeId}` || !canonicalTime(expiresAt)) throw unverified()

  if (state === 'paid') {
    if (paidMinor !== amountMinor || !canonicalTime(paidAt) || paidAt > expiresAt) throw unverified()
  } else if ((state !== 'pending' && state !== 'expired' && state !== 'canceled') || paidMinor !== 0 || paidAt !== null) {
    throw unverified()
  }

  return { chargeId, amountMinor: scope.amountMinor, currency, state, payload, expiresAt, paidMinor, paidAt }
}

function requestCharge(port: number, scope: PixSandboxScope, method: 'PUT' | 'GET'): Promise<unknown> {
  const body = method === 'PUT' ? JSON.stringify({ amountMinor: scope.amountMinor, currency: 'BRL' }) : undefined
  return new Promise((resolve, reject) => {
    const req = request({
      protocol: 'http:',
      hostname: '127.0.0.1',
      port,
      path: `/charges/${scope.orderId}`,
      method,
      agent: false,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : undefined,
    }, response => {
      response.on('error', () => reject(new PixSandboxError('provider_pending')))
      const status = response.statusCode ?? 0
      const contentType = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
      if ((status !== 200 && status !== 201) || contentType !== 'application/json') {
        reject(status === 408 || status === 429 || status >= 500 ? new PixSandboxError('provider_pending') : unverified())
        response.destroy()
        return
      }

      const chunks: Buffer[] = []
      let bytes = 0
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > MAX_RESPONSE_BYTES) {
          reject(unverified())
          response.destroy()
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          reject(unverified())
        }
      })
    })
    req.on('error', () => reject(new PixSandboxError('provider_pending')))
    req.end(body)
  })
}

/** The development adapter speaks only to the synthetic loopback fixture. */
export function createPixSandbox(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw unverified()

  async function load(input: PixSandboxScope, method: 'PUT' | 'GET', chargeId?: string) {
    if (typeof input?.orderId !== 'string' || !ORDER_ID.test(input.orderId) || !Number.isSafeInteger(input.amountMinor)
      || input.amountMinor < PIX_MIN_MINOR || input.amountMinor > PIX_MAX_MINOR
      || (method === 'GET' && (typeof chargeId !== 'string' || !CHARGE_ID.test(chargeId)))) {
      throw unverified()
    }
    const scope = { orderId: input.orderId.toLowerCase(), amountMinor: input.amountMinor }
    return readCharge(await requestCharge(port, scope, method), scope, chargeId)
  }

  return {
    create: (scope: PixSandboxScope) => load(scope, 'PUT'),
    status: (scope: PixSandboxScope, chargeId: string) => load(scope, 'GET', chargeId),
  }
}
