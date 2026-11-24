import { z } from 'zod'
import { PosError, type PosFetch, type SandboxCatalogItem, type SandboxCatalogPage, type SandboxOrderInput, type SandboxOrderResult } from './types'

const sandboxOrigin = 'https://apisandbox.dev.clover.com'
const responseLimit = 2 * 1024 * 1024
const requestTimeoutMs = 12_000
const pageSize = 50
const maxOffset = 10_000
const maxLineItems = 100
const inventoryConcurrency = 4
const inventoryExpansion = 'modifierGroups,ageRestricted'

const cloverId = z.string().regex(/^[A-Z0-9]{13}$/)
const orderReference = z.string().uuid().transform(value => value.toLowerCase())
const cents = z.number().int().nonnegative()
const currency = z.enum(['USD', 'CAD'])
const label = z.string().trim().min(1).max(512)
const merchant = z.object({ id: cloverId, name: label })
const merchantProperties = z.object({
  merchantRef: z.object({ id: cloverId }).nullish(),
  defaultCurrency: currency,
})

// Clover describes collection fields as arrays in OpenAPI. Its REST examples
// also wrap expanded collections in an object with an elements array.
function collection<T extends z.ZodType>(schema: T, limit: number) {
  const array = z.array(schema).max(limit)
  return z.union([array, z.object({ elements: array }).transform(value => value.elements)])
}

const orderType = z.object({
  id: cloverId,
  systemOrderTypeId: z.string().nullish(),
  isDefault: z.boolean().nullish(),
  isDeleted: z.boolean().nullish(),
  isHidden: z.boolean().nullish(),
  filterCategories: z.boolean().nullish(),
  customerIdMethod: z.enum(['NAME', 'TABLE', 'NAME_TABLE']).nullish(),
})
const eligibleItem = z.object({
  id: cloverId,
  name: label,
  price: cents,
  priceType: z.literal('FIXED'),
  modifiedTime: z.number().int().positive(),
  available: z.literal(true),
  hidden: z.literal(false).nullish(),
  deleted: z.literal(false).nullish(),
  deletedTime: z.literal(0).nullish(),
  isRevenue: z.literal(true),
  modifierGroups: collection(z.never(), 0).nullish(),
  isAgeRestricted: z.literal(false).nullish(),
  ageRestrictedType: z.null().optional(),
  minimumAge: z.literal(0).nullish(),
})
const orderInput = z.object({
  reference: orderReference,
  totalMinor: cents,
  currency,
  items: z.array(z.object({
    variationId: cloverId,
    version: z.number().int().positive(),
    quantity: z.number().int().min(1).max(maxLineItems),
  })).min(1).max(20),
}).refine(value => value.items.reduce((sum, item) => sum + item.quantity, 0) <= maxLineItems)
type OrderInput = z.infer<typeof orderInput>

const lineItems = collection(z.object({
  item: z.object({ id: cloverId }),
  quantitySold: z.literal(1).nullish(),
  modifications: collection(z.never(), 0).nullish(),
  refunded: z.literal(false).nullish(),
  exchanged: z.literal(false).nullish(),
  isAgeRestricted: z.literal(false).nullish(),
}), maxLineItems)
const quote = z.object({
  total: cents,
  orderCart: z.object({ currency: currency.nullish(), lineItems }),
})
const remoteOrder = z.object({
  id: cloverId,
  merchant: z.object({ id: cloverId }).nullish(),
  title: z.string().nullish(),
  note: z.string().nullish(),
  state: z.string().transform(value => value.toUpperCase()).pipe(z.enum(['OPEN', 'LOCKED', 'CLOSED'])),
  currency,
  total: cents,
  orderType: z.object({ id: cloverId }),
  lineItems: lineItems.refine(value => value.length > 0),
  deletedTimestamp: z.literal(0).nullish(),
})

function invalidResponse() {
  return new PosError(502, 'clover_invalid_response', 'Clover Sandbox returned an invalid response.')
}

function orderMismatch() {
  return new PosError(409, 'clover_order_mismatch', 'The Clover Sandbox order does not match the Xprout order.')
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success) throw invalidResponse()
  return result.data
}

function parseInput(input: SandboxOrderInput): OrderInput {
  const result = orderInput.safeParse(input)
  if (!result.success) throw new PosError(422, 'clover_invalid_order', 'The Clover Sandbox order is invalid.')
  return result.data
}

function orderTitle(reference: string) {
  return `Xprout ${reference}`
}

function sameItems(expected: OrderInput['items'], actual: z.infer<typeof lineItems>) {
  const quantities = new Map<string, number>()
  for (const item of expected) quantities.set(item.variationId, (quantities.get(item.variationId) ?? 0) + item.quantity)
  for (const line of actual) {
    const quantity = quantities.get(line.item.id)
    if (!quantity) return false
    if (quantity === 1) quantities.delete(line.item.id)
    else quantities.set(line.item.id, quantity - 1)
  }
  return quantities.size === 0
}

async function readJson(response: Response, signal: AbortSignal) {
  const length = response.headers.get('content-length')
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > responseLimit))) {
    void response.body?.cancel().catch(() => undefined)
    throw invalidResponse()
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let raw = ''
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > responseLimit) throw invalidResponse()
      raw += decoder.decode(value, { stream: true })
    }
    return JSON.parse(raw + decoder.decode()) as unknown
  } catch {
    cancel()
    throw invalidResponse()
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function httpError(status: number) {
  if (status === 401 || status === 403) return new PosError(422, 'clover_credentials_rejected', 'Clover Sandbox rejected the credentials or permissions.')
  if (status === 404) return new PosError(404, 'clover_resource_not_found', 'Clover Sandbox could not find the requested resource.')
  if (status === 429) return new PosError(503, 'clover_rate_limited', 'Clover Sandbox is rate limiting requests.')
  if (status >= 400 && status < 500) return new PosError(422, 'clover_request_rejected', 'Clover Sandbox rejected the request.')
  return new PosError(502, 'clover_unavailable', 'Clover Sandbox is unavailable.')
}

function assertSandbox() {
  if (process.env.NODE_ENV === 'production') throw new PosError(403, 'clover_sandbox_disabled', 'Clover Sandbox is disabled in production.')
}

export class CloverSandboxAdapter {
  constructor(private readonly credential: string, private readonly merchantId: string, private readonly fetcher: PosFetch = fetch) {
    assertSandbox()
    if (!/^[\x21-\x7e]{1,4096}$/.test(credential) || !cloverId.safeParse(merchantId).success) {
      throw new PosError(422, 'clover_invalid_credentials', 'Clover Sandbox requires a valid access token and merchant ID.')
    }
  }

  private async request(path: string, body?: object): Promise<unknown> {
    assertSandbox()
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new PosError(504, 'clover_timeout', 'Clover Sandbox timed out.'))
        controller.abort()
      }, requestTimeoutMs)
    })
    try {
      const response = await Promise.race([timeout, this.fetcher(`${sandboxOrigin}/v3/merchants/${this.merchantId}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.credential}`,
          'user-agent': 'Xprout/1.0 (Sandbox POS)',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      })])
      if (response.redirected || !response.ok) {
        void response.body?.cancel().catch(() => undefined)
        if (response.redirected) throw invalidResponse()
        throw httpError(response.status)
      }
      return await Promise.race([timeout, readJson(response, controller.signal)])
    } catch (error) {
      if (error instanceof PosError) throw error
      throw new PosError(502, 'clover_unavailable', 'Clover Sandbox is unavailable.')
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  private async getMerchantCurrency() {
    const properties = parse(merchantProperties, await this.request('/properties'))
    if (properties.merchantRef && properties.merchantRef.id !== this.merchantId) throw invalidResponse()
    return properties.defaultCurrency
  }

  private async getPickupOrderType() {
    const types = parse(collection(orderType, 1000), await this.request('/order_types?limit=1000'))
    const eligible = types.filter(type => type.systemOrderTypeId === 'TAKE-OUT-TYPE'
      && !type.isDeleted && !type.isHidden && !type.filterCategories
      && type.customerIdMethod !== 'TABLE' && type.customerIdMethod !== 'NAME_TABLE')
    const defaults = eligible.filter(type => type.isDefault)
    if (defaults.length === 1) return defaults[0].id
    if (eligible.length === 1) return eligible[0].id
    throw new PosError(422, 'clover_pickup_unavailable', 'Clover Sandbox requires a unique active take-out order type or a single default take-out order type.')
  }

  async verifyConnection() {
    const [details, merchantCurrency] = await Promise.all([
      this.request('').then(value => parse(merchant, value)),
      this.getMerchantCurrency(),
      this.getPickupOrderType(),
    ])
    if (details.id !== this.merchantId) throw invalidResponse()
    return { merchantId: details.id, locationId: details.id, name: details.name, currency: merchantCurrency }
  }

  async listCatalog(cursor?: string): Promise<SandboxCatalogPage> {
    if (cursor !== undefined && (!/^\d{1,5}$/.test(cursor) || Number(cursor) > maxOffset || Number(cursor) % pageSize !== 0)) {
      throw new PosError(400, 'clover_invalid_cursor', 'The Clover Sandbox catalog cursor is invalid.')
    }
    const offset = Number(cursor ?? 0)
    const [merchantCurrency, page] = await Promise.all([
      this.getMerchantCurrency(),
      this.inventoryPage(offset, pageSize),
    ])
    const items: SandboxCatalogItem[] = page.flatMap(value => {
      const item = eligibleItem.safeParse(value)
      if (!item.success) return []
      const { id, name, price, modifiedTime } = item.data
      return [{ id, name, priceMinor: price, currency: merchantCurrency, version: modifiedTime }]
    })
    return { items, cursor: page.length === pageSize && offset < maxOffset ? String(offset + pageSize) : null }
  }

  private async inventoryPage(offset: number, limit: number, itemId?: string) {
    const query = new URLSearchParams({ expand: inventoryExpansion, offset: String(offset), limit: String(limit) })
    if (itemId) query.set('filter', `id=${itemId}`)
    return parse(z.object({ elements: z.array(z.unknown()).max(limit) }), await this.request(`/items?${query}`)).elements
  }

  private async verifyInventory(items: OrderInput['items']) {
    const versions = new Map<string, number>()
    for (const item of items) {
      const existing = versions.get(item.variationId)
      if (existing !== undefined && existing !== item.version) {
        throw new PosError(409, 'clover_catalog_changed', 'A Clover Sandbox item changed or is unavailable. Update the item mapping.')
      }
      versions.set(item.variationId, item.version)
    }
    const distinctItems = [...versions]
    for (let offset = 0; offset < distinctItems.length; offset += inventoryConcurrency) {
      await Promise.all(distinctItems.slice(offset, offset + inventoryConcurrency).map(async ([itemId, version]) => {
        const [record] = await this.inventoryPage(0, 1, itemId)
        const live = eligibleItem.safeParse(record)
        if (!live.success || live.data.id !== itemId || live.data.modifiedTime !== version) {
          throw new PosError(409, 'clover_catalog_changed', 'A Clover Sandbox item changed or is unavailable. Update the item mapping.')
        }
      }))
    }
  }

  async createOrder(input: SandboxOrderInput): Promise<SandboxOrderResult> {
    const expected = parseInput(input)
    const [merchantCurrency, pickupTypeId] = await Promise.all([
      this.getMerchantCurrency(),
      this.getPickupOrderType(),
      this.verifyInventory(expected.items),
    ])
    if (merchantCurrency !== expected.currency) throw orderMismatch()
    const title = orderTitle(expected.reference)
    const body = { orderCart: {
      currency: merchantCurrency,
      title,
      note: title,
      orderType: { id: pickupTypeId },
      groupLineItems: false,
      // Clover's unitQty controls per-unit items. Each fixed item gets its own line.
      lineItems: expected.items.flatMap(line => Array.from({ length: line.quantity }, () => ({ item: { id: line.variationId } }))),
    } }
    const priced = parse(quote, await this.request('/atomic_order/checkouts', body))
    if (priced.total !== expected.totalMinor
      || (priced.orderCart.currency && priced.orderCart.currency !== merchantCurrency)
      || !sameItems(expected.items, priced.orderCart.lineItems)) throw orderMismatch()

    // Atomic creation has no documented idempotency. Submit once; an ambiguous
    // response requires read-only reconciliation by the durable dispatcher.
    const created = parse(z.object({ id: cloverId }), await this.request('/atomic_order/orders', body))
    return this.readOrder(created.id, expected.reference, expected, pickupTypeId)
  }

  async getOrder(externalId: string, reference: string): Promise<SandboxOrderResult> {
    return this.readOrder(externalId, reference)
  }

  async reconcileOrder(externalId: string, input: SandboxOrderInput): Promise<SandboxOrderResult> {
    const expected = parseInput(input)
    return this.readOrder(externalId, expected.reference, expected)
  }

  private async readOrder(externalId: string, reference: string, expected?: OrderInput, knownPickupTypeId?: string): Promise<SandboxOrderResult> {
    const ref = orderReference.safeParse(reference)
    if (!cloverId.safeParse(externalId).success || !ref.success) {
      throw new PosError(400, 'clover_invalid_order', 'The Clover Sandbox order ID or reference is invalid.')
    }
    const [order, pickupTypeId] = await Promise.all([
      this.request(`/orders/${externalId}?expand=lineItems.modifications`).then(value => parse(remoteOrder, value)),
      knownPickupTypeId ?? this.getPickupOrderType(),
    ])
    const title = orderTitle(ref.data)
    if (order.id !== externalId || (order.merchant && order.merchant.id !== this.merchantId)
      || (order.title !== title && order.note !== title) || order.orderType.id !== pickupTypeId) throw orderMismatch()
    if (expected && (order.total !== expected.totalMinor || order.currency !== expected.currency || !sameItems(expected.items, order.lineItems))) {
      throw orderMismatch()
    }
    return { externalId, state: order.state, fulfillmentState: 'NOT_VERIFIED', totalMinor: order.total, currency: order.currency }
  }
}
