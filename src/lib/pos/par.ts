import { createHash } from 'node:crypto'
import { z } from 'zod'
import { PosError, type PosFetch, type SandboxCatalogItem, type SandboxCatalogPage, type SandboxOrderInput, type SandboxOrderResult } from './types'

// PAR Cloud REST /rest/{settingsservice,orderservice}/openapi.json.
// The APIINT LocationToken scopes requests. The operator provisions its name
// and currency separately because PAR does not echo currency or a location ID.
const origin = 'https://apiint.api.parpos.com'
const timeoutMs = 12_000
const maxBytes = 2 * 1024 * 1024
const menuLimit = 500
const pageSize = 50
const maxLines = 100
const supportedCurrency = z.enum(['USD', 'CAD'])
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
const name = z.string().min(1).max(512)
const token = z.string().regex(/^[\x21-\x7e]{1,3500}$/)
const orderRef = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
const numeric = z.union([z.number().int().safe(), z.string().regex(/^(?:0|[1-9]\d{0,15})$/).transform(Number).pipe(z.number().int().safe())])
const positiveId = numeric.pipe(z.number().int().positive().max(2_147_483_647))
const legacyId = numeric.pipe(z.number().int().positive().safe()).transform(String)
const quoteOrLegacyId = numeric.pipe(z.number().int().nonnegative().safe()).transform(String)
const decimal = z.union([z.number().finite().nonnegative().transform(String), z.string()])
  .pipe(z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2}0{0,10})?$/))
  .transform(value => {
    const [whole, fraction = ''] = value.split('.')
    return Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'))
  })
const zeroAmount = decimal.pipe(z.literal(0))
const noEntries = z.array(z.never()).nullish()
const grant = z.object({ accessToken: token, locationToken: token, menuId: positiveId, destinationId: positiveId }).strict()
const sandbox = z.object({ key: fingerprint, name, currency: supportedCurrency })
type Sandbox = z.infer<typeof sandbox>
const remoteOptions = z.object({ location: z.object({ name }) })
const destination = z.object({ id: positiveId, isActive: z.boolean(), isDelivery: z.boolean() })
const onlineMenus = z.object({
  onlineOrderingMenuId: positiveId.nullish(),
  alternateMenus: z.array(z.object({ menuId: positiveId })).max(menuLimit).nullish(),
})
const menuItem = z.object({
  id: positiveId, itemId: positiveId, name: name.nullish(), price: z.unknown(),
  priceMethod: numeric.pipe(z.union([z.literal(0), z.literal(1)])),
  modifierMethod: numeric.pipe(z.union([z.literal(0), z.literal(1)])),
  itemOptions: z.array(z.unknown()).nullish(),
  modifierGroups: z.array(z.unknown()).nullish(),
})
const menu = z.object({
  id: positiveId,
  categories: z.array(z.object({ items: z.array(menuItem).max(menuLimit).nullish() })).max(menuLimit).nullish(),
})
const catalogItem = z.object({
  id: positiveId, name: name.nullish(), price: z.unknown(), type: numeric,
  isActive: z.boolean(), askName: z.boolean(), askPrice: z.boolean(), nonRevenueItem: z.boolean(),
  allowAutoCombo: z.boolean().nullish(), availableSelectDates: z.boolean().nullish(), availableSelectDays: z.boolean().nullish(),
  availableStartDate: z.string().nullish(), availableEndDate: z.string().nullish(),
  unitName: z.string().nullish(), unitPrecision: numeric.nullish(), tareId: numeric.nullish(), priceLevelId: numeric.nullish(),
  components: z.array(z.unknown()).nullish(), includedModifiers: z.array(z.unknown()).nullish(),
  modifierGroups: z.array(z.unknown()).nullish(),
  destinationAvailabilities: z.array(z.object({ destinationId: positiveId, isAvailable: z.boolean() })).nullish(),
})
const orderInput = z.object({
  reference: orderRef, totalMinor: z.number().int().positive().safe(), currency: supportedCurrency,
  items: z.array(z.object({
    variationId: z.string().regex(/^[1-9]\d{0,9}:[1-9]\d{0,9}$/),
    version: z.number().int().positive().safe(),
    quantity: z.number().int().min(1).max(maxLines),
  })).min(1).max(20),
}).refine(input => input.items.reduce((sum, item) => sum + item.quantity, 0) <= maxLines)
type OrderInput = z.infer<typeof orderInput>
const zeroTaxes = z.array(z.object({ amount: zeroAmount })).max(maxLines).nullish()
const line = z.object({
  type: z.literal('OrderItem'), id: positiveId, itemId: positiveId, destinationId: positiveId, price: decimal,
  denominator: numeric.pipe(z.union([z.literal(0), z.literal(1)])).nullish(),
  splitItemId: numeric.pipe(z.literal(0)).nullish(),
  comboItems: noEntries, modifiers: noEntries, discounts: noEntries, promotions: noEntries, taxes: zeroTaxes,
})
const receipt = z.object({
  id: quoteOrLegacyId.optional(), name, destinationId: positiveId,
  balance: decimal, subtotal: decimal, tax: zeroAmount, total: decimal,
  isClosed: z.literal(false), isSent: z.boolean(), isTaxExempt: z.literal(false).optional(),
  rounding: zeroAmount.nullish(),
  entries: z.array(line).min(1).max(maxLines),
  payments: noEntries, discounts: noEntries, promotions: noEntries, surcharges: noEntries, taxes: zeroTaxes,
})
const created = z.object({ id: z.string().uuid(), legacyId })
type Line = { Id: number; ItemId: number; MenuItemId: number; DestinationId: number; Quantity: 1 }

function error(code: string, message: string, status = 422) {
  return new PosError(status, `par_${code}`, message)
}

function invalidResponse() {
  return error('invalid_response', 'PAR Sandbox returned an unsupported response.', 502)
}

function mismatch() {
  return error('order_mismatch', 'The PAR Sandbox receipt does not match the original Xprout order.', 409)
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success) throw invalidResponse()
  return result.data
}

function getSandbox(): Sandbox {
  if (process.env.NODE_ENV === 'production' || process.env.PAR_SANDBOX_CONFIRMED !== 'true') {
    throw error('sandbox_disabled', 'An operator-confirmed PAR APIINT test location is required.', 403)
  }
  const result = sandbox.safeParse({
    key: process.env.PAR_SANDBOX_LOCATION_TOKEN_SHA256,
    name: process.env.PAR_SANDBOX_LOCATION_NAME,
    currency: process.env.PAR_SANDBOX_CURRENCY,
  })
  if (!result.success) throw error('configuration_required', 'Configure the PAR APIINT test location and attested currency.')
  return result.data
}

// Published examples use PascalCase but their schemas use camelCase. Both are
// supported. Reject ambiguity, including duplicate aliases of the same field.
function normalize(value: unknown, depth = 0): unknown {
  if (depth > 32) throw invalidResponse()
  if (Array.isArray(value)) return value.map(entry => normalize(entry, depth + 1))
  if (value === null || typeof value !== 'object') return value
  const entries = new Map<string, unknown>()
  for (const [key, entry] of Object.entries(value)) {
    const canonical = key.slice(0, 1).toLowerCase() + key.slice(1)
    if (entries.has(canonical)) throw invalidResponse()
    entries.set(canonical, normalize(entry, depth + 1))
  }
  return Object.fromEntries(entries)
}

async function responseJson(response: Response, signal: AbortSignal) {
  const length = response.headers.get('content-length')
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
    || !/^application\/(?:json|[a-z0-9.+-]+\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => undefined)
    throw invalidResponse()
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  let size = 0
  let body = ''
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) throw invalidResponse()
      body += decoder.decode(chunk.value, { stream: true })
    }
    return normalize(JSON.parse(body + decoder.decode()))
  } catch {
    throw invalidResponse()
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

function orderName(reference: string) {
  return `Xprout ${reference}`
}

function readInput(raw: SandboxOrderInput) {
  const result = orderInput.safeParse(raw)
  if (!result.success) throw error('invalid_order', 'Choose a simple frozen pickup order for PAR Sandbox.')
  return result.data
}

export class ParSandboxAdapter {
  private readonly config: z.infer<typeof grant>
  private readonly sandbox: Sandbox

  constructor(credential: string, locationId: string, private readonly fetcher: PosFetch = fetch) {
    this.sandbox = getSandbox()
    const invalid = () => error('invalid_credentials', 'Enter the issued PAR APIINT credentials and pickup mapping.')
    if (credential.length > 8000) throw invalid()
    let decoded: unknown
    try { decoded = JSON.parse(credential) } catch { throw invalid() }
    const config = grant.safeParse(decoded)
    if (!config.success) throw invalid()
    this.config = config.data
    const key = createHash('sha256').update(this.config.locationToken, 'utf8').digest('hex')
    if (key !== this.sandbox.key || locationId !== key) {
      throw error('location_mismatch', 'The location token does not match the pinned PAR APIINT test store.', 403)
    }
  }

  private async request<T extends z.ZodType>(path: string, schema: T, body?: object): Promise<z.output<T>> {
    const settings = getSandbox()
    if (settings.key !== this.sandbox.key || settings.name !== this.sandbox.name || settings.currency !== this.sandbox.currency) {
      throw error('configuration_changed', 'Reconnect after the PAR APIINT test location configuration changes.', 409)
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(error('timeout', 'PAR Sandbox timed out. Verify any existing attempt before taking further action.', 504))
        controller.abort()
      }, timeoutMs)
    })
    try {
      const response = await Promise.race([timeout, this.fetcher(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST', signal: controller.signal, redirect: 'error', cache: 'no-store',
        headers: {
          accept: 'application/json',
          'parpos-access-token': this.config.accessToken, 'parpos-location-token': this.config.locationToken,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })])
      if (response.redirected || !response.ok) {
        void response.body?.cancel().catch(() => undefined)
        if (response.redirected) throw invalidResponse()
        if (response.status === 401 || response.status === 403) throw error('credentials_rejected', 'PAR Sandbox rejected the credentials or permissions.')
        if (response.status === 404) throw error('resource_not_found', 'PAR Sandbox could not find the requested resource.', 404)
        throw error('request_rejected', 'PAR Sandbox could not complete this request.', response.status === 429 ? 503 : 502)
      }
      const envelope = await Promise.race([timeout, responseJson(response, controller.signal)])
      const wrapped = parse(z.object({ data: z.unknown() }), envelope)
      return parse(schema, wrapped.data)
    } catch (caught) {
      if (caught instanceof PosError) throw caught
      throw error('unavailable', 'PAR Sandbox is unavailable.', 502)
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  private async verifyLocation() {
    const result = await this.request('/settings/v1/options', remoteOptions)
    if (result.location.name !== this.sandbox.name) {
      throw error('location_mismatch', 'PAR Sandbox returned a different location name.', 409)
    }
  }

  private async verifyPickupMenu() {
    const [destinations, configuredMenus, selected] = await Promise.all([
      this.request('/settings/v1/destinations', z.array(destination).max(menuLimit)),
      this.request('/settings/v1/online-ordering-menu-options', onlineMenus),
      this.request(`/settings/v1/menus/${this.config.menuId}`, menu),
    ])
    const pickup = destinations.filter(entry => entry.id === this.config.destinationId)
    if (pickup.length !== 1 || !pickup[0].isActive || pickup[0].isDelivery) {
      throw error('pickup_unavailable', 'The confirmed PAR APIINT pickup destination is unavailable.')
    }
    if (selected.id !== this.config.menuId || (configuredMenus.onlineOrderingMenuId !== selected.id
      && !configuredMenus.alternateMenus?.some(entry => entry.menuId === selected.id))) {
      throw error('menu_mismatch', 'PAR Sandbox returned a different online ordering menu.', 409)
    }
    return selected
  }

  async verifyConnection() {
    await this.verifyLocation()
    await this.verifyPickupMenu()
    // The adapter's location and merchant identifiers are local scope keys.
    return { merchantId: this.sandbox.key, locationId: this.sandbox.key, name: this.sandbox.name, currency: this.sandbox.currency }
  }

  private async catalog() {
    await this.verifyLocation()
    const [selected, unavailable] = await Promise.all([
      this.verifyPickupMenu(),
      this.request(`/order/v1/items-unavailability?destinationId=${this.config.destinationId}`, z.array(positiveId).max(10_000)),
    ])
    const entries = (selected.categories ?? []).flatMap(category => category.items ?? [])
    if (entries.length > menuLimit) throw error('catalog_limit', 'Use a smaller PAR APIINT test menu.')
    if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw invalidResponse()
    const excluded = new Set(unavailable)
    const ids = [...new Set(entries.map(entry => entry.itemId))].sort((a, b) => a - b)
    const queries: string[] = []
    for (let offset = 0; offset < ids.length; offset += 100) {
      queries.push(new URLSearchParams(ids.slice(offset, offset + 100).map(id => ['itemIds', String(id)]) as [string, string][]).toString())
    }
    const groups = await Promise.all(queries.map(query => this.request(`/settings/v1/items?${query}`, z.array(catalogItem).max(100))))
    const inventory = new Map<number, z.output<typeof catalogItem>>()
    for (const item of groups.flat()) {
      if (inventory.has(item.id)) throw invalidResponse()
      inventory.set(item.id, item)
    }
    const eligible: Array<Omit<SandboxCatalogItem, 'version'>> = []
    for (const entry of entries) {
      const item = inventory.get(entry.itemId)
      if (!item || excluded.has(item.id) || item.type !== 0 || !item.isActive || item.nonRevenueItem || item.askName || item.askPrice
        || item.allowAutoCombo || item.components?.length || item.includedModifiers?.length || item.unitName?.trim()
        || item.unitPrecision || item.tareId || item.priceLevelId || item.availableSelectDates || item.availableSelectDays
        || item.availableStartDate || item.availableEndDate || entry.itemOptions?.length
        || (entry.modifierMethod === 0 ? entry.modifierGroups?.length : item.modifierGroups?.length)
        || item.destinationAvailabilities?.some(value => value.destinationId === this.config.destinationId && !value.isAvailable)) continue
      const price = decimal.safeParse(entry.priceMethod === 0 ? entry.price : item.price)
      const displayName = entry.name?.trim() || item.name?.trim()
      if (!price.success || price.data <= 0 || !displayName) continue
      eligible.push({ id: `${entry.id}:${item.id}`, name: displayName, priceMinor: price.data, currency: this.sandbox.currency })
    }
    eligible.sort((a, b) => a.id.localeCompare(b.id))
    const version = Number.parseInt(createHash('sha256').update(JSON.stringify({
      menu: this.config.menuId, destination: this.config.destinationId, eligible,
    })).digest('hex').slice(0, 12), 16) || 1
    return { items: eligible.map(item => ({ ...item, version })), version }
  }

  async listCatalog(cursor?: string): Promise<SandboxCatalogPage> {
    const current = await this.catalog()
    const parts = cursor?.match(/^([1-9]\d{0,14}):([1-9]\d{0,2})$/)
    if (cursor !== undefined && (!parts || Number(parts[1]) !== current.version
      || Number(parts[2]) % pageSize !== 0 || Number(parts[2]) >= current.items.length)) {
      throw error('catalog_changed', 'Reload the current PAR Sandbox catalog.', 409)
    }
    const start = parts ? Number(parts[2]) : 0
    return {
      items: current.items.slice(start, start + pageSize),
      cursor: start + pageSize < current.items.length ? `${current.version}:${start + pageSize}` : null,
    }
  }

  private expectedLines(input: OrderInput): Line[] {
    const lines: Line[] = []
    for (const row of input.items) {
      const [menuId, itemId] = row.variationId.split(':').map(Number)
      if (!positiveId.safeParse(menuId).success || !positiveId.safeParse(itemId).success) {
        throw error('invalid_order', 'The PAR Sandbox item mapping is invalid.')
      }
      for (let index = 0; index < row.quantity; index++) {
        lines.push({ Id: lines.length + 1, MenuItemId: menuId, ItemId: itemId, DestinationId: this.config.destinationId, Quantity: 1 })
      }
    }
    return lines
  }

  private checkReceipt(value: z.output<typeof receipt>, reference: string, input?: OrderInput, id?: string, prices?: Map<number, number>) {
    if (value.name !== orderName(reference) || value.destinationId !== this.config.destinationId
      || (id !== undefined && value.id !== id)) throw mismatch()
    const received = new Map<number, number>()
    let sum = 0
    for (const entry of value.entries) {
      if (entry.destinationId !== value.destinationId || received.has(entry.id)
        || (prices && prices.get(entry.id) !== entry.price)) throw mismatch()
      received.set(entry.id, entry.itemId)
      sum += entry.price
    }
    if (!Number.isSafeInteger(sum) || sum !== value.total || sum !== value.subtotal || sum !== value.balance || sum <= 0) throw mismatch()
    if (input && (input.currency !== this.sandbox.currency || input.totalMinor !== sum)) throw mismatch()
    if (input) {
      const lines = this.expectedLines(input)
      if (received.size !== lines.length || lines.some(entry => received.get(entry.Id) !== entry.ItemId)) throw mismatch()
    }
    return sum
  }

  async createOrder(raw: SandboxOrderInput): Promise<SandboxOrderResult> {
    const input = readInput(raw)
    if (input.currency !== this.sandbox.currency) throw mismatch()
    const lines = this.expectedLines(input)
    const catalog = await this.catalog()
    let amount = 0
    const prices = new Map<number, number>()
    for (const item of input.items) {
      const live = catalog.items.find(row => row.id === item.variationId && row.version === item.version)
      if (!live) throw error('catalog_changed', 'Reload and remap the current PAR Sandbox catalog.', 409)
      for (let quantity = 0; quantity < item.quantity; quantity++) prices.set(prices.size + 1, live.priceMinor)
      amount += live.priceMinor * item.quantity
    }
    if (!Number.isSafeInteger(amount) || amount !== input.totalMinor) throw mismatch()
    const body = {
      Options: { CalculateItemPrice: true },
      Order: { DestinationId: this.config.destinationId, Name: orderName(input.reference), IsTaxExempt: false, Items: lines },
    }
    const quote = await this.request('/order/v1/orders/calculate', receipt, body)
    if (quote.isSent || (quote.id !== undefined && quote.id !== '0')) throw invalidResponse()
    this.checkReceipt(quote, input.reference, input, undefined, prices)
    // No documented provider idempotency. The caller records a durable attempt
    // first and reconciles ambiguous mutations with a read-only remote lookup.
    const submitted = await this.request('/order/v1/orders', created, { ...body, SuppressConfirmationEmail: true })
    return this.readOrder(submitted.legacyId, input.reference, input, prices)
  }

  async getOrder(externalId: string, reference: string): Promise<SandboxOrderResult> {
    return this.readOrder(externalId, reference)
  }

  async reconcileOrder(externalId: string, raw: SandboxOrderInput): Promise<SandboxOrderResult> {
    const input = readInput(raw)
    if (input.currency !== this.sandbox.currency) throw mismatch()
    return this.readOrder(externalId, input.reference, input)
  }

  private async readOrder(externalId: string, reference: string, input?: OrderInput, prices?: Map<number, number>): Promise<SandboxOrderResult> {
    if (!legacyId.safeParse(externalId).success || !orderRef.safeParse(reference).success) {
      throw error('invalid_order', 'Choose the original PAR Sandbox legacy order ID and reference.')
    }
    await this.verifyLocation()
    const value = await this.request(`/order/v1/orders/${externalId}`, receipt)
    const totalMinor = this.checkReceipt(value, reference, input, externalId, prices)
    return { externalId, state: 'OPEN', fulfillmentState: value.isSent ? 'SENT_TO_KITCHEN' : 'NOT_VERIFIED', totalMinor, currency: this.sandbox.currency }
  }
}
