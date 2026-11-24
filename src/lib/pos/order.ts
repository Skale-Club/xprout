import { PosError, type SandboxOrderInput } from './types'

export type MappedOrderLine = {
  quantity: number; unitPrice: number; variationId: string | null; version: number | null;
  priceMinor: number | null; currency: string | null; selectedOptions: unknown; ingredientModifications: unknown; notes: string | null;
}
export type MappedOrder = {
  id: string; jobId: string; type: string; status: string; currency: string; total: number;
  taxCents: number; discountCents: number; tipCents: number; deliveryFeeCents: number; scheduledFor: unknown; lines: MappedOrderLine[];
}
function nonempty(value: unknown): boolean {
  if (value == null) return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.values(value).some(nonempty)
  return value !== ''
}
/** Fail closed on unsupported semantics: never silently drop an option or a cent. */
export function buildMappedSandboxOrder(order: MappedOrder): SandboxOrderInput {
  const refuse = (code: string, message: string): never => { throw new PosError(422, code, message) }
  if (order.type !== 'pickup' || order.scheduledFor) refuse('unsupported_order_type', 'This sandbox connector currently supports immediate pickup orders only')
  if (!['pending', 'paid', 'preparing', 'ready', 'done'].includes(order.status)) refuse('order_not_releasable', 'The order is waiting for payment or has been cancelled')
  if (![order.taxCents, order.discountCents, order.tipCents, order.deliveryFeeCents].every(amount => amount === 0)) refuse('unsupported_adjustments', 'Tax, discounts, tips and delivery fees need connector acceptance before export')
  if (!['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'BRL'].includes(order.currency)) refuse('unsupported_currency', 'This currency has not been validated for export')
  if (!order.lines.length || order.lines.length > 20) refuse('unsupported_line_count', 'Choose an order with 1–20 mapped items')
  let totalMinor = 0
  const items = order.lines.map(line => {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 99) refuse('invalid_quantity', 'Order quantity cannot be exported')
    if (!line.variationId || !Number.isSafeInteger(line.version) || line.version! < 0 || !Number.isSafeInteger(line.priceMinor) || line.priceMinor! < 0 || line.currency !== order.currency) refuse('mapping_required', 'Map every product to the current POS catalog first')
    if (nonempty(line.selectedOptions) || nonempty(line.ingredientModifications) || line.notes?.trim()) refuse('unsupported_modifiers', 'Modifiers, ingredient changes and notes need connector acceptance before export')
    const unitMinor = Math.round(line.unitPrice * 100)
    if (!Number.isFinite(line.unitPrice) || !Number.isSafeInteger(unitMinor) || unitMinor !== line.priceMinor) refuse('price_mismatch', 'Order prices differ from the mapped POS catalog')
    totalMinor += unitMinor * line.quantity
    return { variationId: line.variationId!, version: line.version!, quantity: line.quantity }
  })
  if (!Number.isSafeInteger(totalMinor) || !Number.isFinite(order.total) || Math.round(order.total * 100) !== totalMinor) refuse('total_mismatch', 'The order total does not match the POS item total')
  return { idempotencyKey: `xprout-pos-${order.jobId}`, reference: order.id, totalMinor, currency: order.currency, items }
}
