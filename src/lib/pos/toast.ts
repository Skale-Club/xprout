import { createHash } from 'node:crypto'
import { z } from 'zod'
import { PosError, type PosFetch, type SandboxCatalogItem, type SandboxCatalogPage, type SandboxOrderInput, type SandboxOrderResult } from './types'

const requestTimeoutMs = 35_000
const responseLimitBytes = 4 * 1024 * 1024
const catalogPageSize = 50
const ordersEndpoint = '/orders/v2/orders'
const orderingChannel = 'ORDERING_PARTNERS'

const guid = z.string().uuid().transform(value => value.toLowerCase())
const description = z.string().trim().min(1).max(1024)
const credentialSchema = z.object({
  clientId: z.string().min(1).max(512),
  clientSecret: z.string().min(1).max(2048),
  diningOptionGuid: guid,
  namingAuthority: z.string().regex(/^[A-Za-z0-9_-]{1,16}$/),
  menuGuid: guid.optional(),
  menuApiVersion: z.enum(['v2', 'v3']).default('v3'),
}).strict()
const authentication = z.object({
  status: z.literal('SUCCESS'),
  token: z.object({
    accessToken: z.string().regex(/^[\x21-\x7e]+$/).max(8192),
    tokenType: z.literal('Bearer'),
    expiresIn: z.number().int().positive(),
  }),
})
const currency = z.enum(['USD', 'CAD', 'EUR', 'GBP', 'AUD'])
const restaurant = z.object({
  guid,
  general: z.object({ name: description, currencyCode: currency, archived: z.boolean().optional() }),
})
const diningOption = z.object({
  guid,
  behavior: z.literal('TAKE_OUT'),
  curbside: z.literal(false).optional(),
  driveThru: z.literal(false).optional(),
})
const visibility = z.array(z.string()).max(40).default([])
const menuGroup = z.object({
  guid,
  visibility,
  menuGroups: z.array(z.unknown()).max(1000).nullish(),
  menuItems: z.array(z.unknown()).max(5000).nullish(),
})
const menu = z.object({ guid, visibility, menuGroups: z.array(z.unknown()).max(1000) })
const menusResponse = z.object({ restaurantGuid: guid, menus: z.array(z.unknown()).max(1000) })
const menuItem = z.object({
  guid,
  name: description,
  visibility,
  price: z.number().finite().nonnegative(),
  pricingStrategy: z.literal('BASE_PRICE'),
  unitOfMeasure: z.literal('NONE'),
  modifierGroupReferences: z.array(z.never()).nullish(),
  portions: z.array(z.never()).nullish(),
  isComboParent: z.literal(false).nullish(),
})
const pairId = z.string().length(73).regex(/^[a-f0-9-]{36}_[a-f0-9-]{36}$/)
const orderInput = z.object({
  reference: guid,
  totalMinor: z.number().int().nonnegative(),
  currency,
  items: z.array(z.object({
    variationId: pairId,
    version: z.number().int().positive(),
    quantity: z.number().int().min(1).max(99),
  })).min(1).max(20),
})
const selection = z.object({
  item: z.object({ guid }),
  itemGroup: z.object({ guid }),
  quantity: z.number().int().min(1).max(99),
  fulfillmentStatus: z.enum(['NEW', 'HOLD', 'SENT', 'READY']).nullish(),
  voided: z.boolean().optional(),
})
const check = z.object({
  totalAmount: z.number().finite().nonnegative(),
  paymentStatus: z.enum(['OPEN', 'PAID', 'CLOSED']),
  selections: z.array(selection).min(1).max(20),
})
const order = z.object({
  guid,
  externalId: z.string(),
  approvalStatus: z.enum(['NEEDS_APPROVAL', 'APPROVED', 'FUTURE', 'NOT_APPROVED']),
  diningOption: z.object({ guid }),
  checks: z.tuple([check]),
  voided: z.boolean().optional(),
  deleted: z.boolean().optional(),
})
const quote = z.object({ checks: z.tuple([check.pick({ totalAmount: true })]) })
type ParsedOrder = z.infer<typeof order>
type Catalog = { items: SandboxCatalogItem[]; version: string }

function invalidResponse() {
  return new PosError(502, 'toast_invalid_response', 'Toast Sandbox returned an invalid response.')
}

function toastHttpError(status: number) {
  if (status === 401 || status === 403) return new PosError(422, 'toast_credentials_rejected', 'Toast Sandbox rejected the credentials or permissions.')
  if (status === 404) return new PosError(404, 'toast_resource_not_found', 'Toast Sandbox could not find the requested resource.')
  if (status === 409) return new PosError(409, 'toast_conflict', 'Toast Sandbox reported an order conflict.')
  if (status === 429) return new PosError(503, 'toast_rate_limited', 'Toast Sandbox is rate limiting requests.')
  if (status === 400 || status === 422) return new PosError(422, 'toast_request_rejected', 'Toast Sandbox rejected the request.')
  return new PosError(502, 'toast_unavailable', 'Toast Sandbox is unavailable.')
}

function sandboxOrigin(configured: string | undefined) {
  // Toast assigns the sandbox hostname during onboarding. Only the platform
  // operator can set it, and a tenant credential never supplies the origin.
  const raw = configured ?? ''
  const host = /^https:\/\/([a-z0-9.-]+\.toasttab\.com)(?::443)?\/?$/i.exec(raw)?.[1]
  if (!host || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
    || !/(?:^|[-.])sandbox(?:[-.]|$)/i.test(host)) {
    throw new PosError(503, 'toast_sandbox_unconfigured', 'Configure the Toast-issued Sandbox hostname on the server.')
  }
  return new URL(raw).origin
}

function parseCredential(credential: string) {
  try {
    if (credential.length > 4096) throw new Error()
    return credentialSchema.parse(JSON.parse(credential))
  } catch {
    throw new PosError(422, 'toast_invalid_credentials', 'Enter the Toast Sandbox credential configuration.')
  }
}

async function readJson(response: Response, signal: AbortSignal) {
  if (!response.body || Number(response.headers.get('content-length')) > responseLimitBytes) {
    void response.body?.cancel().catch(() => {})
    throw invalidResponse()
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let json = ''
  let bytes = 0
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > responseLimitBytes) throw invalidResponse()
      json += decoder.decode(value, { stream: true })
    }
    if (signal.aborted) throw invalidResponse()
    return JSON.parse(json + decoder.decode()) as unknown
  } catch {
    cancel()
    throw invalidResponse()
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function parsed<Schema extends z.ZodType>(schema: Schema, raw: unknown): z.output<Schema> {
  const result = schema.safeParse(raw)
  if (!result.success) throw invalidResponse()
  return result.data
}

function minor(amount: number) {
  const cents = Math.round(amount * 100)
  if (!Number.isSafeInteger(cents) || Math.abs(amount * 100 - cents) > 1e-6) throw invalidResponse()
  return cents
}

function lineId(groupGuid: string, itemGuid: string) {
  return `${groupGuid}_${itemGuid}`
}

function orderSelections(facts: ParsedOrder) {
  const units = new Map<string, number>()
  for (const item of facts.checks[0].selections) {
    if (item.voided) throw new PosError(409, 'toast_order_changed', 'A Toast Sandbox order item was voided.')
    const id = lineId(item.itemGroup.guid, item.item.guid)
    units.set(id, (units.get(id) ?? 0) + item.quantity)
  }
  return units
}

export class ToastSandboxAdapter {
  private readonly grant: ReturnType<typeof parseCredential>
  private readonly origin: string
  private readonly locationId: string
  private authorization?: { token: string; expiresAt: number }

  constructor(credential: string, locationId: string, private readonly fetcher: PosFetch = fetch) {
    if (process.env.NODE_ENV === 'production') {
      throw new PosError(503, 'sandbox_disabled', 'Toast Sandbox is unavailable in production.')
    }
    this.grant = parseCredential(credential)
    this.origin = sandboxOrigin(process.env.TOAST_SANDBOX_ORIGIN)
    const location = guid.safeParse(locationId)
    if (!location.success) throw new PosError(422, 'toast_invalid_location', 'Enter the Toast Sandbox restaurant GUID.')
    this.locationId = location.data
  }

  private async request(path: string, body?: unknown, token?: string): Promise<unknown> {
    const signal = AbortSignal.timeout(requestTimeoutMs)
    try {
      const headers = new Headers({ Accept: 'application/json' })
      if (token) {
        headers.set('Authorization', `Bearer ${token}`)
        headers.set('Toast-Restaurant-External-ID', this.locationId)
      }
      if (body !== undefined) headers.set('Content-Type', 'application/json')
      const response = await this.fetcher(new URL(path, this.origin), {
        method: body === undefined ? 'GET' : 'POST', headers, signal, redirect: 'error', cache: 'no-store',
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (response.redirected || signal.aborted) {
        void response.body?.cancel().catch(() => {})
        throw invalidResponse()
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        throw toastHttpError(response.status)
      }
      return await readJson(response, signal)
    } catch (error) {
      if (error instanceof PosError) throw error
      throw new PosError(502, 'toast_unavailable', 'Toast Sandbox is unavailable.')
    }
  }

  private async accessToken() {
    if (this.authorization && this.authorization.expiresAt > Date.now() + 60_000) return this.authorization.token
    const { clientId, clientSecret } = this.grant
    const auth = parsed(authentication, await this.request('/authentication/v1/authentication/login', {
      clientId, clientSecret, userAccessType: 'TOAST_MACHINE_CLIENT',
    }))
    this.authorization = { token: auth.token.accessToken, expiresAt: Date.now() + auth.token.expiresIn * 1000 }
    return this.authorization.token
  }

  private async restaurant(token: string) {
    const facts = parsed(restaurant, await this.request(`/restaurants/v1/restaurants/${this.locationId}?includeArchived=false`, undefined, token))
    if (facts.guid !== this.locationId || facts.general.archived) {
      throw new PosError(422, 'toast_location_mismatch', 'The credentials must belong to the selected active Toast Sandbox restaurant.')
    }
    return { merchantId: facts.guid, locationId: facts.guid, name: facts.general.name, currency: facts.general.currencyCode }
  }

  private async verifyPickup(token: string) {
    const selected = diningOption.safeParse(await this.request(`/config/v2/diningOptions/${this.grant.diningOptionGuid}`, undefined, token))
    if (!selected.success || selected.data.guid !== this.grant.diningOptionGuid) {
      throw new PosError(422, 'toast_pickup_unavailable', 'Choose an active Toast Sandbox takeout dining option without curbside or drive-thru.')
    }
  }

  async verifyConnection() {
    const token = await this.accessToken()
    const facts = await this.restaurant(token)
    await this.verifyPickup(token)
    await this.catalog(token, facts.currency)
    return facts
  }

  private async catalog(token: string, currency: string): Promise<Catalog> {
    // Ordering partners must use V3: Toast filters the authenticated channel.
    // V2 is an explicit custom-integration choice, never an access-error fallback.
    const raw = parsed(menusResponse, await this.request(`/menus/${this.grant.menuApiVersion}/menus`, undefined, token))
    if (raw.restaurantGuid !== this.locationId) throw invalidResponse()
    const menus = raw.menus.map(item => parsed(menu, item)).filter(item => !this.grant.menuGuid || item.guid === this.grant.menuGuid)
    if (this.grant.menuGuid && !menus.length) {
      throw new PosError(422, 'toast_menu_unavailable', 'The selected Toast Sandbox menu is unavailable.')
    }
    const visible = (item: { visibility: string[] }) => this.grant.menuApiVersion === 'v3' || item.visibility.includes(orderingChannel)
    const groups = menus.filter(visible).flatMap(item => item.menuGroups)
    const items = new Map<string, SandboxCatalogItem>()
    const ambiguous = new Set<string>()
    while (groups.length) {
      const group = parsed(menuGroup, groups.pop())
      if (!visible(group)) continue
      groups.push(...(group.menuGroups ?? []))
      for (const rawItem of group.menuItems ?? []) {
        const item = menuItem.safeParse(rawItem)
        if (!item.success || !visible(item.data)) continue
        const id = lineId(group.guid, item.data.guid)
        const priceMinor = minor(item.data.price)
        const hash = createHash('sha256').update(JSON.stringify([id, item.data.name, currency, priceMinor])).digest()
        const candidate = { id, name: item.data.name, priceMinor, currency, version: hash.readUIntBE(0, 6) + 1 }
        const existing = items.get(id)
        if (existing && existing.version !== candidate.version) ambiguous.add(id)
        items.set(id, candidate)
      }
    }
    const sorted = [...items.values()].filter(item => !ambiguous.has(item.id)).sort((first, second) => first.id.localeCompare(second.id))
    const version = createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 16)
    return { items: sorted, version }
  }

  async listCatalog(cursor?: string): Promise<SandboxCatalogPage> {
    const position = cursor === undefined ? null : /^([a-f0-9]{16})_([1-9][0-9]{0,5})$/.exec(cursor)
    if (cursor !== undefined && !position) throw new PosError(422, 'toast_invalid_cursor', 'Reload the Toast Sandbox catalog.')
    const token = await this.accessToken()
    const facts = await this.restaurant(token)
    const catalog = await this.catalog(token, facts.currency)
    const start = position ? Number(position[2]) : 0
    if (position && (position[1] !== catalog.version || start % catalogPageSize || start >= catalog.items.length)) {
      throw new PosError(409, 'toast_catalog_changed', 'Reload the Toast Sandbox catalog before continuing.')
    }
    const end = start + catalogPageSize
    return { items: catalog.items.slice(start, end), cursor: end < catalog.items.length ? `${catalog.version}_${end}` : null }
  }

  private externalReference(reference: string) {
    return `${this.grant.namingAuthority}:${reference}`
  }

  private checkedOrder(raw: unknown, externalReference: string, externalId?: string) {
    const facts = parsed(order, raw)
    if (facts.externalId !== externalReference || facts.diningOption.guid !== this.grant.diningOptionGuid
      || (externalId !== undefined && facts.guid !== externalId)) {
      throw new PosError(409, 'toast_order_mismatch', 'Toast Sandbox returned a different order.')
    }
    return facts
  }

  private result(facts: ParsedOrder, currency: string): SandboxOrderResult {
    const check = facts.checks[0]
    const voided = facts.voided || facts.deleted
    const activeSelections = check.selections.filter(item => !item.voided)
    let fulfillmentState: string = facts.approvalStatus
    if (voided) fulfillmentState = 'VOIDED'
    else if (activeSelections.length && activeSelections.every(item => item.fulfillmentStatus === 'READY')) fulfillmentState = 'READY'
    else if (activeSelections.length && activeSelections.every(item => item.fulfillmentStatus === 'SENT' || item.fulfillmentStatus === 'READY')) fulfillmentState = 'SENT'
    return { externalId: facts.guid, state: voided ? 'VOIDED' : check.paymentStatus, fulfillmentState, totalMinor: minor(check.totalAmount), currency }
  }

  private async recoverOrder(reference: string, token: string) {
    try {
      const raw = await this.request(`${ordersEndpoint}/${encodeURIComponent(reference)}`, undefined, token)
      return this.checkedOrder(raw, reference)
    } catch (error) {
      if (error instanceof PosError && error.code === 'toast_resource_not_found') return null
      throw error
    }
  }

  async createOrder(input: SandboxOrderInput): Promise<SandboxOrderResult> {
    const validated = orderInput.safeParse(input)
    if (!validated.success) throw new PosError(422, 'toast_invalid_order', 'The order cannot be sent to Toast Sandbox.')
    const { reference, items, totalMinor, currency } = validated.data
    const externalReference = this.externalReference(reference)
    const token = await this.accessToken()
    const restaurant = await this.restaurant(token)
    if (restaurant.currency !== currency) {
      throw new PosError(409, 'toast_currency_mismatch', 'The Toast Sandbox restaurant currency differs from the order.')
    }
    const expected = new Map<string, number>()
    for (const item of items) expected.set(item.variationId, (expected.get(item.variationId) ?? 0) + item.quantity)
    const validateResult = (facts: ParsedOrder) => {
      if (facts.voided || facts.deleted || facts.approvalStatus === 'NOT_APPROVED') {
        throw new PosError(409, 'toast_order_not_accepted', 'Toast Sandbox voided, deleted, or declined this order.')
      }
      const observed = orderSelections(facts)
      if (observed.size !== expected.size || [...expected].some(([id, quantity]) => observed.get(id) !== quantity)) {
        throw new PosError(409, 'toast_order_mismatch', 'Toast Sandbox returned a different set of items.')
      }
      const result = this.result(facts, currency)
      if (result.totalMinor !== totalMinor) {
        throw new PosError(409, 'toast_total_changed', 'The Toast Sandbox order total differs from the submitted order.')
      }
      return result
    }
    const recovered = await this.recoverOrder(externalReference, token)
    if (recovered) return validateResult(recovered)

    await this.verifyPickup(token)
    const catalog = await this.catalog(token, currency)
    const catalogItems = new Map(catalog.items.map(item => [item.id, item]))
    let expectedTotal = 0
    const selections = items.map(item => {
      const mapped = catalogItems.get(item.variationId)
      if (!mapped || mapped.version !== item.version) {
        throw new PosError(409, 'toast_catalog_changed', 'Reload the Toast Sandbox catalog and verify the product mapping.')
      }
      expectedTotal += mapped.priceMinor * item.quantity
      const [groupGuid, itemGuid] = item.variationId.split('_')
      return {
        entityType: 'MenuItemSelection', quantity: item.quantity,
        itemGroup: { guid: groupGuid, entityType: 'MenuGroup' }, item: { guid: itemGuid, entityType: 'MenuItem' },
      }
    })
    const syntheticEmail = `pickup_${reference.replaceAll('-', '').slice(0, 24)}@example.invalid`
    const body = {
      entityType: 'Order',
      externalId: externalReference,
      diningOption: { guid: this.grant.diningOptionGuid, entityType: 'DiningOption' },
      checks: [{
        entityType: 'Check', selections,
        customer: { entityType: 'Customer', firstName: 'Sandbox', lastName: 'Pickup', phone: '2025550100', email: syntheticEmail },
      }],
    }
    const priced = parsed(quote, await this.request('/orders/v2/prices', body, token))
    const total = minor(priced.checks[0].totalAmount)
    if (!Number.isSafeInteger(expectedTotal) || total !== expectedTotal || total !== totalMinor) {
      throw new PosError(422, 'toast_total_mismatch', 'Toast Sandbox pricing does not match the mapped order total.')
    }

    let raw: unknown
    try {
      raw = await this.request(ordersEndpoint, body, token)
    } catch (error) {
      if (!(error instanceof PosError) || (error.status < 500 && error.status !== 409)) throw error
      const after = await this.recoverOrder(externalReference, token)
      if (after) return validateResult(after)
      throw error
    }
    return validateResult(this.checkedOrder(raw, externalReference))
  }

  async getOrder(externalId: string, reference: string): Promise<SandboxOrderResult> {
    const id = guid.safeParse(externalId)
    const localReference = guid.safeParse(reference)
    if (!id.success || !localReference.success) throw new PosError(422, 'toast_invalid_order', 'The Toast Sandbox order identifier is invalid.')
    const token = await this.accessToken()
    const facts = await this.restaurant(token)
    const raw = await this.request(`${ordersEndpoint}/${id.data}`, undefined, token)
    return this.result(this.checkedOrder(raw, this.externalReference(localReference.data), id.data), facts.currency)
  }
}
