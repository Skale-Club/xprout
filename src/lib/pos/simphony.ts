import { createHash } from 'node:crypto'
import { z } from 'zod'
import { PosError, type PosFetch, type SandboxCatalogItem, type SandboxCatalogPage, type SandboxOrderInput, type SandboxOrderResult } from './types'

// Oracle STS Gen2: /api/v2/menus/{menuId}, /api/v1/checks/calculator,
// /api/v1/checks and /api/v1/checks/{checkRef}. See docs/product/pos-integrations.md.
// Oracle duplicate detection is workstation-local and time-bounded. The caller
// MUST persist one attempt before createOrder; uncertain attempts use GET only.
const reference = z.string().uuid().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
const ref = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const number = z.number().int().positive().max(2_147_483_647)
const sequence = z.number().int().nonnegative().max(2_147_483_647)
const text = z.string().trim().min(1).max(512)
const currency = z.enum(['USD', 'CAD'])
const configuration = z.object({
  idToken: z.string().regex(/^[\x21-\x7e]{1,7000}$/),
  orgShortName: ref, locRef: ref, rvcRef: number,
  menuId: z.string().regex(/^[A-Za-z0-9_:-]{1,192}$/),
  checkEmployeeRef: number, takeoutOrderTypeRef: number,
  pickupConfigurationVerified: z.literal(true),
}).strict()
const context = z.object({ orgShortName: ref, locRef: ref, rvcRef: number })
const location = z.object({ orgShortName: ref, locRef: ref, name: text, currency })
const revenueCenter = context.extend({ name: text, orderTypes: z.array(z.object({ orderTypeRef: number })).max(1000) })
const translations = z.record(z.string().max(32), z.string().max(512))
const definition = z.object({
  definitionSequence: sequence, name: translations,
  prices: z.array(z.object({ priceSequence: sequence, price: z.number().finite().nonnegative(), level: z.number().int().min(0).max(8) })).max(50),
  defaultCondiments: z.array(z.unknown()).max(1000).nullish(),
  condimentGroupRules: z.array(z.unknown()).max(1000).nullish(),
  options: z.array(z.string().max(100)).max(100).nullish(),
})
const menuItem = z.object({ menuItemId: number, name: translations, definitions: z.array(definition).max(100) })
const menu = context.extend({
  menuId: z.string().max(192), name: text, menuItems: z.array(menuItem).max(10000),
  comboMealsV2: z.array(z.object({ menuItemRef: number })).max(10000).nullish(),
})
const unavailable = context.extend({ items: z.array(z.object({
  menuItemId: number, definitions: z.array(z.object({ definitionSequence: sequence })).max(100).optional(),
})).max(10000) })
const variationId = z.string().regex(/^[1-9][0-9]{0,9}:(?:0|[1-9][0-9]{0,9}):(?:0|[1-9][0-9]{0,9})$/)
const inputSchema = z.object({ reference, totalMinor: z.number().int().nonnegative().safe(), currency,
  items: z.array(z.object({ variationId, version: z.number().int().positive().safe(), quantity: z.number().int().min(1).max(99) })).min(1).max(20),
})
const checkRef = z.string().regex(/^[A-Za-z0-9_-]{1,192}$/)
const header = context.extend({ checkRef: checkRef.optional(), checkName: text,
  idempotencyId: z.string().regex(/^[0-9a-f]{32}$/), checkEmployeeRef: number, orderTypeRef: number,
  isTrainingCheck: z.literal(true),
  status: z.enum(['open', 'closed']).optional(),
  preparationStatus: z.enum(['Uninitialized', 'Submitted', 'Prepared', 'AllPrepared', 'Packaged']).optional(),
})
const checkLine = z.object({
  menuItemId: number, definitionSequence: sequence, priceSequence: sequence,
  quantity: z.number().int().min(1).max(99), unitPrice: z.number().finite().nonnegative(), total: z.number().finite().nonnegative(),
  condiments: z.array(z.never()).nullish(), itemDiscounts: z.array(z.never()).nullish(), surcharge: z.literal(0).optional(),
})
const totals = z.object({ subtotal: z.number().finite().nonnegative(), totalDue: z.number().finite().nonnegative(),
  paymentTotal: z.literal(0), taxTotal: z.literal(0), subtotalDiscountTotal: z.literal(0),
  autoServiceChargeTotal: z.literal(0), serviceChargeTotal: z.literal(0),
})
const receipt = z.object({ header, totals, menuItems: z.array(checkLine).min(1).max(20),
  tenders: z.array(z.never()).nullish(),
  comboMeals: z.array(z.never()).nullish(), discounts: z.array(z.never()).nullish(), serviceCharges: z.array(z.never()).nullish(),
  taxes: z.array(z.object({ total: z.literal(0) })).max(100).nullish(),
})
type Input = z.infer<typeof inputSchema>
type Receipt = z.infer<typeof receipt>

function error(code: string, message: string, status = 422) { return new PosError(status, `simphony_${code}`, message) }
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw error('invalid_response', 'Simphony Sandbox returned an unsupported response.', 502)
  return result.data
}
function minor(amount: number) {
  const cents = Math.round(amount * 100)
  if (!Number.isSafeInteger(cents) || Math.abs(cents / 100 - amount) > 0.0000001) throw error('invalid_amount', 'Simphony returned an unsupported monetary amount.')
  return cents
}
function assertSandbox() {
  if (process.env.NODE_ENV === 'production' || process.env.SIMPHONY_SANDBOX_CONFIRMED !== 'true') throw error('sandbox_disabled', 'An operator-confirmed Simphony test environment is required.', 403)
}
function origin() {
  assertSandbox()
  const raw = process.env.SIMPHONY_SANDBOX_ORIGIN ?? ''
  // Operator-supplied exact lab origin, never a tenant-supplied endpoint.
  if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.oraclecloud\.com$/.test(raw)) throw error('origin_required', 'Configure the exact Oracle-issued Sandbox origin.')
  return raw
}
async function boundedJson(response: Response, signal: AbortSignal) {
  if (!/^(application\/json|application\/[a-z0-9.+-]+\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    || Number(response.headers.get('content-length')) > 4 * 1024 * 1024 || !response.body) throw error('invalid_response', 'Simphony returned an unsupported response.', 502)
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  let bytes = 0, raw = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > 4 * 1024 * 1024) throw error('invalid_response', 'Simphony response exceeded the allowed size.', 502)
      raw += decoder.decode(part.value, { stream: true })
    }
    return JSON.parse(raw + decoder.decode()) as unknown
  } finally {
    cancel(); reader.releaseLock(); signal.removeEventListener('abort', cancel)
  }
}

export class SimphonySandboxAdapter {
  private readonly config: z.infer<typeof configuration>
  private readonly base: string
  constructor(credential: string, private readonly locationId: string, private readonly fetcher: PosFetch = fetch) {
    this.base = origin()
    let decoded: unknown
    if (credential.length > 8000) throw error('invalid_credentials', 'Simphony Sandbox configuration is too large.')
    try { decoded = JSON.parse(credential) } catch { throw error('invalid_credentials', 'Enter the issued Simphony Sandbox configuration.') }
    const parsed = configuration.safeParse(decoded)
    if (!parsed.success) throw error('invalid_credentials', 'Enter the issued Simphony Sandbox configuration and confirmed pickup mapping.')
    this.config = parsed.data
    if (locationId !== `${this.config.locRef}:${this.config.rvcRef}`) throw error('location_mismatch', 'The Simphony revenue center does not match the connection.')
  }
  private async request(path: string, body?: object): Promise<unknown> {
    assertSandbox()
    if (origin() !== this.base) throw error('origin_changed', 'Reconnect after the Simphony lab origin changes.', 409)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => {
      reject(error('timeout', 'Simphony Sandbox timed out; verify the existing attempt before any further action.', 504)); controller.abort()
    }, 12_000) })
    try {
      const result = await Promise.race([timeout, this.fetcher(`${this.base}${path}`, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { accept: 'application/json', authorization: `Bearer ${this.config.idToken}`,
          'Simphony-OrgShortName': this.config.orgShortName, 'Simphony-LocRef': this.config.locRef,
          'Simphony-RvcRef': String(this.config.rvcRef), 'Accept-Language': 'en-US',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(path === '/api/v1/checks' && body !== undefined ? { 'Simphony-Features': 'detect-duplicate-request' } : {}),
        }, body: body === undefined ? undefined : JSON.stringify(body),
      })])
      if (result.redirected || !result.ok) {
        void result.body?.cancel().catch(() => undefined)
        if (result.status === 401 || result.status === 403) throw error('credentials_rejected', 'Simphony rejected the credentials or permissions.')
        throw error('request_rejected', 'Simphony Sandbox could not complete this request.', result.status === 429 ? 503 : 502)
      }
      return await Promise.race([timeout, boundedJson(result, controller.signal)])
    } catch (caught) {
      if (caught instanceof PosError) throw caught
      throw error('unavailable', 'Simphony Sandbox is unavailable.', 502)
    } finally { clearTimeout(timer); controller.abort() }
  }
  private assertContext(value: z.infer<typeof context>) {
    const c = this.config
    if (value.orgShortName !== c.orgShortName || value.locRef !== c.locRef || value.rvcRef !== c.rvcRef) throw error('location_mismatch', 'Simphony returned a different revenue center.', 409)
  }
  private async connection() {
    const c = this.config, path = `/api/v1/organizations/${c.orgShortName}/locations/${c.locRef}`
    const store = parse(location, await this.request(path))
    if (store.orgShortName !== c.orgShortName || store.locRef !== c.locRef) throw error('location_mismatch', 'Simphony returned a different location.', 409)
    const rvc = parse(revenueCenter, await this.request(`${path}/revenueCenters/${c.rvcRef}`))
    this.assertContext(rvc)
    if (rvc.orderTypes.filter(item => item.orderTypeRef === c.takeoutOrderTypeRef).length !== 1) throw error('pickup_unavailable', 'The confirmed takeout order type is unavailable.')
    return { merchantId: c.orgShortName, locationId: this.locationId, name: `${store.name} / ${rvc.name}`, currency: store.currency }
  }
  async verifyConnection() { return this.connection() }
  private async catalog() {
    const store = await this.connection()
    const selected = parse(menu, await this.request(`/api/v2/menus/${encodeURIComponent(this.config.menuId)}`))
    this.assertContext(selected)
    if (selected.menuId !== this.config.menuId) throw error('menu_mismatch', 'Simphony returned a different menu.', 409)
    const excluded = parse(unavailable, await this.request('/api/v1/menus/items/unavailable'))
    this.assertContext(excluded)
    const version = Number.parseInt(createHash('sha256').update(JSON.stringify({ selected, excluded, currency: store.currency })).digest('hex').slice(0, 12), 16) || 1
    const combos = new Set((selected.comboMealsV2 ?? []).map(item => item.menuItemRef))
    const items: SandboxCatalogItem[] = [], seen = new Set<number>()
    for (const item of selected.menuItems) {
      if (seen.has(item.menuItemId)) throw error('invalid_response', 'Simphony returned duplicate menu identities.', 502)
      seen.add(item.menuItemId)
      if (combos.has(item.menuItemId) || item.definitions.length !== 1) continue
      const def = item.definitions[0]
      if (def.prices.length !== 1 || def.defaultCondiments?.length || def.condimentGroupRules?.length || def.options?.includes('containsAlcohol')) continue
      if (excluded.items.some(row => row.menuItemId === item.menuItemId && (!row.definitions?.length || row.definitions.some(d => d.definitionSequence === def.definitionSequence)))) continue
      const name = def.name['en-US'] ?? item.name['en-US'] ?? Object.values(def.name)[0]
      if (!name?.trim()) continue
      items.push({ id: `${item.menuItemId}:${def.definitionSequence}:${def.prices[0].priceSequence}`, name, priceMinor: minor(def.prices[0].price), currency: store.currency, version })
    }
    return { items, version, store }
  }
  async listCatalog(cursor?: string): Promise<SandboxCatalogPage> {
    const current = await this.catalog()
    const parts = cursor?.match(/^([0-9]{1,15}):([0-9]{1,5})$/)
    if (cursor && (!parts || Number(parts[1]) !== current.version || Number(parts[2]) % 50 !== 0 || Number(parts[2]) >= current.items.length)) throw error('catalog_changed', 'Reload the current Simphony catalog.', 409)
    const offset = parts ? Number(parts[2]) : 0
    return { items: current.items.slice(offset, offset + 50), cursor: offset + 50 < current.items.length ? `${current.version}:${offset + 50}` : null }
  }
  private payload(input: Input) {
    return { header: { orgShortName: this.config.orgShortName, locRef: this.config.locRef, rvcRef: this.config.rvcRef,
      idempotencyId: input.reference.replaceAll('-', ''), checkName: `Xprout ${input.reference}`,
      checkEmployeeRef: this.config.checkEmployeeRef, orderTypeRef: this.config.takeoutOrderTypeRef, isTrainingCheck: true,
    }, menuItems: input.items.map(item => {
      const [menuItemId, definitionSequence, priceSequence] = item.variationId.split(':').map(Number)
      return { menuItemId, definitionSequence, priceSequence, quantity: item.quantity }
    }) }
  }
  private readReceipt(raw: unknown, refValue: string, currencyValue: string, externalId?: string, frozen?: Input): SandboxOrderResult {
    const value: Receipt = parse(receipt, raw)
    this.assertContext(value.header)
    if (value.header.checkName !== `Xprout ${refValue}` || value.header.idempotencyId !== refValue.replaceAll('-', '')
      || value.header.checkEmployeeRef !== this.config.checkEmployeeRef || value.header.orderTypeRef !== this.config.takeoutOrderTypeRef
      || (externalId !== undefined && (value.header.checkRef !== externalId || !value.header.status))) throw error('order_mismatch', 'The Simphony receipt does not match this Xprout order.', 409)
    const totalMinor = minor(value.totals.totalDue) + minor(value.totals.paymentTotal)
    const lines = new Map<string, number>()
    let sum = 0
    for (const line of value.menuItems) {
      const key = `${line.menuItemId}:${line.definitionSequence}:${line.priceSequence}`
      const amount = minor(line.unitPrice) * line.quantity
      if (amount !== minor(line.total)) throw error('total_mismatch', 'Simphony returned inconsistent line totals.', 409)
      sum += amount; lines.set(key, (lines.get(key) ?? 0) + line.quantity)
    }
    if (!Number.isSafeInteger(totalMinor) || sum !== totalMinor || minor(value.totals.subtotal) !== sum) throw error('total_mismatch', 'Simphony returned inconsistent check totals.', 409)
    if (frozen) {
      const expected = new Map<string, number>()
      for (const line of frozen.items) expected.set(line.variationId, (expected.get(line.variationId) ?? 0) + line.quantity)
      if (frozen.totalMinor !== totalMinor || frozen.currency !== currencyValue || expected.size !== lines.size
        || [...expected].some(([key, count]) => lines.get(key) !== count)) throw error('order_mismatch', 'The Simphony receipt differs from the frozen Xprout delivery.', 409)
    }
    return { externalId: value.header.checkRef ?? '', state: value.header.status?.toUpperCase() ?? 'QUOTED',
      fulfillmentState: value.header.preparationStatus ?? 'NOT_VERIFIED', totalMinor, currency: currencyValue }
  }
  async createOrder(raw: SandboxOrderInput): Promise<SandboxOrderResult> {
    const parsed = inputSchema.safeParse(raw)
    if (!parsed.success) throw error('unsupported_order', 'Choose a simple frozen pickup order for Simphony Sandbox.')
    const input = parsed.data, current = await this.catalog()
    let amount = 0
    for (const line of input.items) {
      const item = current.items.find(item => item.id === line.variationId && item.version === line.version)
      if (!item) throw error('catalog_changed', 'Reload and remap the current Simphony catalog.', 409)
      amount += item.priceMinor * line.quantity
    }
    if (amount !== input.totalMinor || current.store.currency !== input.currency || !Number.isSafeInteger(amount)) throw error('total_mismatch', 'The frozen order differs from the current Simphony menu.', 409)
    const body = this.payload(input)
    const quote = this.readReceipt(await this.request('/api/v1/checks/calculator', body), input.reference, input.currency, undefined, input)
    if (quote.state === 'CLOSED') throw error('payment_unverified', 'The Simphony quote unexpectedly contains a payment.')
    const created = parse(receipt, await this.request('/api/v1/checks', body))
    const externalId = parse(checkRef, created.header.checkRef)
    this.readReceipt(created, input.reference, input.currency, externalId, input)
    return this.readReceipt(await this.request(`/api/v1/checks/${externalId}`), input.reference, input.currency, externalId, input)
  }
  async getOrder(externalId: string, orderReference: string): Promise<SandboxOrderResult> {
    if (!checkRef.safeParse(externalId).success || !reference.safeParse(orderReference).success) throw error('invalid_order', 'Choose the original Simphony order reference.')
    const store = await this.connection()
    return this.readReceipt(await this.request(`/api/v1/checks/${externalId}`), orderReference, store.currency, externalId)
  }
  async reconcileOrder(externalId: string, raw: SandboxOrderInput): Promise<SandboxOrderResult> {
    const input = inputSchema.safeParse(raw)
    if (!input.success || !checkRef.safeParse(externalId).success) throw error('invalid_order', 'The original Simphony delivery evidence is required.')
    const store = await this.connection()
    return this.readReceipt(await this.request(`/api/v1/checks/${externalId}`), input.data.reference, store.currency, externalId, input.data)
  }
}
