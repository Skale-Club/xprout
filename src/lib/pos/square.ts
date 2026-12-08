import { z } from 'zod'
import { PosError, type PosFetch, type SandboxCatalogItem, type SandboxCatalogPage, type SandboxOrderInput, type SandboxOrderResult } from './types'

const sandboxOrigin = 'https://connect.squareupsandbox.com'
const squareVersion = '2026-11-18'
const requestTimeoutMs = 8_000
const responseLimitBytes = 1_048_576
const catalogPageSize = 20
const catalogPageLimit = 50
const sandboxSource = 'Xprout Sandbox'
const pickupUid = 'sandbox-pickup'
const pickupName = 'Xprout Sandbox Pickup'

const squareId = z.string().min(1).max(192).regex(/^[A-Za-z0-9_-]+$/)
const orderReference = squareId.max(40)
const cursorValue = z.string().min(1).max(2048).regex(/^[!-~]+$/)
const displayName = z.string().trim().min(1).max(1024)
const versionValue = z.number().int().positive()
const currencyCodes = new Set(Intl.supportedValuesOf('currency'))
const currencyValue = z.string().refine(value => currencyCodes.has(value))
const money = z.object({ amount: z.number().int().nonnegative(), currency: currencyValue })
const merchantData = z.object({
  id: squareId,
  status: z.literal('ACTIVE'),
  currency: currencyValue,
})
const locationData = z.object({
  id: squareId,
  merchant_id: squareId,
  status: z.literal('ACTIVE'),
  currency: currencyValue,
  name: displayName,
})

const catalogObject = z.object({
  id: squareId,
  is_deleted: z.boolean().optional(),
  present_at_all_locations: z.boolean().optional(),
  absent_at_location_ids: z.array(squareId).optional(),
  present_at_location_ids: z.array(squareId).optional(),
})
const catalogParent = catalogObject.extend({
  type: z.literal('ITEM'),
  item_data: z.object({
    name: displayName,
    is_archived: z.boolean().optional(),
    product_type: z.enum(['REGULAR', 'FOOD_AND_BEV']).optional(),
    modifier_list_info: z.array(z.object({
      enabled: z.boolean().optional(),
      min_selected_modifiers: z.number().int().optional(),
    })).optional(),
  }),
})
const catalogVariation = catalogObject.extend({
  type: z.literal('ITEM_VARIATION'),
  version: versionValue,
  item_variation_data: z.object({
    item_id: squareId,
    name: z.string().trim().max(1024).optional(),
    sellable: z.boolean().optional(),
    measurement_unit_id: squareId.optional(),
    pricing_type: z.string().optional(),
    price_money: money.optional(),
    location_overrides: z.array(z.object({
      location_id: squareId,
      pricing_type: z.string().optional(),
      price_money: money.optional(),
    })).optional(),
  }),
})
const catalogResponse = z.object({
  objects: z.array(z.unknown()).max(catalogPageLimit).default([]),
  related_objects: z.array(z.unknown()).max(catalogPageLimit).default([]),
  cursor: cursorValue.optional(),
})
const orderInput = z.object({
  idempotencyKey: squareId,
  reference: orderReference,
  items: z.array(z.object({
    variationId: squareId,
    version: versionValue,
    quantity: z.number().int().min(1).max(99),
  })).min(1).max(20),
})
const orderData = z.object({
  id: squareId,
  location_id: squareId,
  reference_id: orderReference.optional(),
  state: z.enum(['OPEN', 'COMPLETED', 'CANCELED']),
  source: z.object({ name: z.string().optional() }).optional(),
  creation_source: z.object({ name: z.string().optional() }).optional(),
  total_money: money.optional(),
  net_amount_due_money: money.optional(),
  tenders: z.array(z.object({ payment_id: squareId.optional() })).max(10).default([]),
  fulfillments: z.tuple([z.object({
    type: z.literal('PICKUP'),
    state: z.enum(['PROPOSED', 'RESERVED', 'PREPARED', 'COMPLETED', 'CANCELED', 'FAILED']),
    uid: squareId.optional(),
    pickup_details: z.object({ recipient: z.object({ display_name: z.string().optional() }).optional() }).optional(),
  })]),
})
const paymentInput = z.object({
  externalId: squareId,
  reference: orderReference,
  idempotencyKey: squareId.max(45),
  amountMinor: z.number().int().positive(),
  currency: currencyValue,
})
const paymentData = z.object({
  id: squareId,
  location_id: squareId,
  order_id: squareId,
  reference_id: orderReference,
  amount_money: money,
  source_type: z.literal('EXTERNAL'),
  external_details: z.object({ type: z.literal('OTHER'), source: z.literal(sandboxSource), source_id: squareId }),
  status: z.enum(['APPROVED', 'COMPLETED']),
})
const responseObject = z.object({ errors: z.array(z.unknown()).length(0).optional() }).catchall(z.unknown())
type ParsedOrder = z.infer<typeof orderData>
type PaymentExpected = z.infer<typeof paymentInput>

function invalidResponse() {
  return new PosError(502, 'square_invalid_response', 'Square Sandbox returned an invalid response.')
}

function squareHttpError(status: number) {
  switch (status) {
    case 400:
    case 422:
      return new PosError(422, 'square_request_rejected', 'Square Sandbox rejected the request.')
    case 401:
    case 403:
      return new PosError(422, 'square_credentials_rejected', 'Square Sandbox rejected the credentials or permissions.')
    case 404:
      return new PosError(404, 'square_resource_not_found', 'Square Sandbox could not find the requested resource.')
    case 409:
      return new PosError(409, 'square_conflict', 'Square Sandbox reported a conflict.')
    case 429:
      return new PosError(503, 'square_rate_limited', 'Square Sandbox is rate limiting requests.')
    default:
      return new PosError(502, 'square_unavailable', 'Square Sandbox is unavailable.')
  }
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw invalidResponse()
  if (Number(response.headers.get('content-length')) > responseLimitBytes) {
    void response.body.cancel().catch(() => {})
    throw invalidResponse()
  }

  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let json = ''
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > responseLimitBytes) throw invalidResponse()
      json += decoder.decode(value, { stream: true })
    }
    return JSON.parse(json + decoder.decode())
  } catch {
    cancel()
    throw invalidResponse()
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function isAvailable(item: z.infer<typeof catalogObject>, locationId: string) {
  if (item.is_deleted) return false
  return item.present_at_all_locations === false
    ? item.present_at_location_ids?.includes(locationId) === true
    : item.absent_at_location_ids?.includes(locationId) !== true
}

function orderResult(order: ParsedOrder): SandboxOrderResult & { totalMinor?: number; currency?: string } {
  return {
    externalId: order.id,
    state: order.state,
    fulfillmentState: order.fulfillments[0].state,
    ...(order.total_money && { totalMinor: order.total_money.amount, currency: order.total_money.currency }),
  }
}

function matchesAmount(value: z.infer<typeof money> | undefined, expected: PaymentExpected) {
  return value?.amount === expected.amountMinor && value.currency === expected.currency
}

export class SquareSandboxAdapter {
  readonly #accessToken: string

  constructor(
    accessToken: string,
    private readonly locationId: string,
    private readonly fetcher: PosFetch = fetch,
  ) {
    if (!/^[A-Za-z0-9._~+/-]{1,4096}={0,2}$/.test(accessToken) || !squareId.safeParse(locationId).success) {
      throw new PosError(422, 'square_invalid_credentials', 'Square Sandbox requires a valid access token and location ID.')
    }
    this.#accessToken = accessToken
  }

  private async request(path: string, body?: object) {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new PosError(504, 'square_timeout', 'Square Sandbox timed out.'))
        controller.abort()
      }, requestTimeoutMs)
    })
    const send = async () => {
      const url = new URL(sandboxOrigin)
      url.pathname = path
      const response = await this.fetcher(url, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${this.#accessToken}`,
          'Square-Version': squareVersion,
          Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      })
      if (controller.signal.aborted || response.redirected || !response.ok) {
        void response.body?.cancel().catch(() => {})
        throw squareHttpError(response.status)
      }

      const decoded = responseObject.safeParse(await readJson(response, controller.signal))
      if (!decoded.success) throw invalidResponse()
      return decoded.data
    }
    try {
      return await Promise.race([send(), deadline])
    } catch (error) {
      if (error instanceof PosError) throw error
      throw new PosError(502, 'square_unavailable', 'Square Sandbox is unavailable.')
    } finally {
      clearTimeout(timer)
    }
  }

  async verifyConnection() {
    const [merchantResponse, locationResponse] = await Promise.all([
      this.request('/v2/merchants'),
      this.request(`/v2/locations/${this.locationId}`),
    ])
    const merchants = z.tuple([merchantData]).safeParse(merchantResponse.merchant)
    const location = locationData.safeParse(locationResponse.location)
    if (!merchants.success || !location.success) throw invalidResponse()
    const [merchant] = merchants.data
    const selected = location.data
    if (selected.id !== this.locationId || selected.merchant_id !== merchant.id || selected.currency !== merchant.currency) {
      throw new PosError(422, 'square_location_mismatch', 'The location does not match the Square Sandbox merchant.')
    }
    return { merchantId: merchant.id, locationId: selected.id, name: selected.name, currency: selected.currency }
  }

  async listCatalog(cursor?: string): Promise<SandboxCatalogPage> {
    if (cursor !== undefined && !cursorValue.safeParse(cursor).success) {
      throw new PosError(400, 'square_invalid_cursor', 'The Square Sandbox catalog cursor is invalid.')
    }
    const response = await this.request('/v2/catalog/search', {
      object_types: ['ITEM_VARIATION'],
      include_related_objects: true,
      limit: catalogPageSize,
      cursor,
    })
    const parsed = catalogResponse.safeParse(response)
    if (!parsed.success || (cursor && cursor === parsed.data.cursor)) throw invalidResponse()

    const parents = new Map<string, string>()
    for (const object of parsed.data.related_objects) {
      const parent = catalogParent.safeParse(object)
      if (!parent.success || !isAvailable(parent.data, this.locationId)) continue
      const details = parent.data.item_data
      if (details.is_archived || details.modifier_list_info?.some(list => list.enabled !== false && list.min_selected_modifiers !== 0)) continue
      parents.set(parent.data.id, details.name)
    }

    const items = new Map<string, SandboxCatalogItem>()
    for (const object of parsed.data.objects) {
      const parsedVariation = catalogVariation.safeParse(object)
      if (!parsedVariation.success || !isAvailable(parsedVariation.data, this.locationId)) continue
      const variation = parsedVariation.data
      const details = variation.item_variation_data
      const parentName = parents.get(details.item_id)
      if (!parentName || details.sellable === false || details.measurement_unit_id) continue

      const override = details.location_overrides?.find(entry => entry.location_id === this.locationId)
      const pricingType = override?.pricing_type ?? details.pricing_type
      const price = override?.price_money ?? details.price_money
      if (pricingType !== 'FIXED_PRICING' || !price) continue

      const name = details.name && details.name !== 'Regular' ? `${parentName} · ${details.name}` : parentName
      items.set(variation.id, { id: variation.id, name, priceMinor: price.amount, currency: price.currency, version: variation.version })
    }
    return { items: [...items.values()], cursor: parsed.data.cursor ?? null }
  }

  async createOrder(input: SandboxOrderInput): Promise<SandboxOrderResult> {
    const parsed = orderInput.safeParse(input)
    if (!parsed.success) throw new PosError(400, 'square_invalid_order', 'The Square Sandbox order is invalid.')
    const { idempotencyKey, reference, items } = parsed.data
    const response = await this.request('/v2/orders', {
      idempotency_key: idempotencyKey,
      order: {
        location_id: this.locationId,
        reference_id: reference,
        source: { name: sandboxSource },
        state: 'OPEN',
        line_items: items.map((item, index) => ({
          uid: `line-${index + 1}`,
          quantity: String(item.quantity),
          catalog_object_id: item.variationId,
          catalog_version: item.version,
        })),
        fulfillments: [{
          uid: pickupUid,
          type: 'PICKUP',
          state: 'PROPOSED',
          pickup_details: {
            schedule_type: 'ASAP',
            prep_time_duration: 'PT15M',
            recipient: { display_name: pickupName },
          },
        }],
      },
    })
    return orderResult(this.readOrder(response.order, undefined, reference))
  }

  async getOrder(externalId: string, reference?: string) {
    if (!squareId.safeParse(externalId).success || (reference !== undefined && !orderReference.safeParse(reference).success)) {
      throw new PosError(400, 'square_invalid_order', 'The Square Sandbox order ID or reference is invalid.')
    }
    return orderResult(await this.retrieveOrder(externalId, reference))
  }

  async recordSandboxPayment(externalId: string, reference: string, idempotencyKey: string, amountMinor: number, currency: string): Promise<{ externalId: string; state: string }> {
    const parsed = paymentInput.safeParse({ externalId, reference, idempotencyKey, amountMinor, currency })
    if (!parsed.success) throw new PosError(400, 'square_invalid_payment', 'The Square Sandbox test payment is invalid.')
    const order = await this.retrieveOrder(externalId, reference)
    const pickup = order.fulfillments[0]
    const sandboxOrder = order.creation_source?.name === sandboxSource || order.source?.name === sandboxSource
    if (!sandboxOrder || pickup.uid !== pickupUid
      || pickup.pickup_details?.recipient?.display_name !== pickupName || order.state === 'CANCELED'
      || pickup.state === 'CANCELED' || pickup.state === 'FAILED') {
      throw new PosError(409, 'square_order_not_payable', 'The Square order is unavailable for Xprout Sandbox payment.')
    }
    if (!matchesAmount(order.total_money, parsed.data)) {
      throw new PosError(409, 'square_order_total_mismatch', 'The Square Sandbox order total differs from the expected amount or currency.')
    }

    let payment
    if (order.tenders.length) {
      const paymentId = order.tenders[0].payment_id
      if (order.tenders.length !== 1 || !paymentId) {
        throw new PosError(409, 'square_order_not_payable', 'The Square order already has unrelated payment activity.')
      }
      const response = await this.request(`/v2/payments/${paymentId}`)
      payment = this.readPayment(response.payment, parsed.data, paymentId)
    } else {
      if (order.state !== 'OPEN' || (order.net_amount_due_money && !matchesAmount(order.net_amount_due_money, parsed.data))) {
        throw new PosError(409, 'square_order_not_payable', 'The Square order is unavailable for Xprout Sandbox payment.')
      }
      // Square records EXTERNAL as bookkeeping. OTHER and the source describe the synthetic tender.
      // A delayed external payment must be approved here and settled through PayOrder below.
      const response = await this.request('/v2/payments', {
        source_id: 'EXTERNAL',
        idempotency_key: idempotencyKey,
        reference_id: reference,
        order_id: externalId,
        location_id: this.locationId,
        amount_money: { amount: amountMinor, currency },
        autocomplete: false,
        external_details: { type: 'OTHER', source: sandboxSource, source_id: idempotencyKey },
      })
      payment = this.readPayment(response.payment, parsed.data)
    }

    if (payment.status === 'APPROVED') {
      if (order.state !== 'OPEN') throw invalidResponse()
      const settled = await this.request(`/v2/orders/${externalId}/pay`, {
        idempotency_key: `xprout-pay-${idempotencyKey}`,
        payment_ids: [payment.id],
      })
      const paidOrder = this.readOrder(settled.order, externalId, reference)
      if (!matchesAmount(paidOrder.total_money, parsed.data) || paidOrder.state === 'CANCELED') throw invalidResponse()
      // PayOrder can return before GetPayment reflects its terminal state.
      // Read only the same verified payment; never create another tender here.
      for (let attempt = 0; attempt < 4; attempt++) {
        const response = await this.request(`/v2/payments/${payment.id}`)
        payment = this.readPayment(response.payment, parsed.data, payment.id)
        if (payment.status === 'COMPLETED') break
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)))
      }
    }

    if (payment.status !== 'COMPLETED') {
      throw new PosError(503, 'square_payment_incomplete', 'Square Sandbox has not completed the test payment; retry the same delivery.')
    }
    return { externalId: payment.id, state: payment.status }
  }

  private async retrieveOrder(externalId: string, reference?: string) {
    const response = await this.request(`/v2/orders/${externalId}`)
    return this.readOrder(response.order, externalId, reference)
  }

  private readOrder(input: unknown, externalId?: string, reference?: string): ParsedOrder {
    const parsed = orderData.safeParse(input)
    if (!parsed.success) throw invalidResponse()
    const order = parsed.data
    if (order.location_id !== this.locationId || (externalId !== undefined && order.id !== externalId)
      || (reference !== undefined && order.reference_id !== reference)) {
      throw invalidResponse()
    }
    return order
  }

  private readPayment(input: unknown, expected: PaymentExpected, paymentId?: string) {
    const parsed = paymentData.safeParse(input)
    if (!parsed.success) throw invalidResponse()
    const payment = parsed.data
    if (payment.location_id !== this.locationId || payment.order_id !== expected.externalId || payment.reference_id !== expected.reference
      || payment.external_details.source_id !== expected.idempotencyKey || !matchesAmount(payment.amount_money, expected)
      || (paymentId !== undefined && payment.id !== paymentId)) {
      throw invalidResponse()
    }
    return payment
  }
}
