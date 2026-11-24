import { describe, expect, it } from 'vitest'
import { buildMappedSandboxOrder, type MappedOrder } from '@/lib/pos/order'

const fixture = (): MappedOrder => ({
  id: '11111111-1111-4111-8111-111111111111', jobId: '22222222-2222-4222-8222-222222222222', type: 'pickup', status: 'pending', currency: 'USD', total: 20,
  taxCents: 0, discountCents: 0, tipCents: 0, deliveryFeeCents: 0, scheduledFor: null,
  lines: [{ quantity: 2, unitPrice: 10, variationId: 'VARIATION', version: 123, priceMinor: 1000, currency: 'USD', selectedOptions: {}, ingredientModifications: null, notes: null }],
})
describe('Xprout to POS order contract', () => {
  it('exports the mapped product, exact quantity and a stable retry identity without customer data', () => {
    const order = fixture(), payload = buildMappedSandboxOrder(order)
    expect(payload.items).toEqual([{ variationId: 'VARIATION', version: 123, quantity: 2 }])
    expect(payload.reference).toBe(order.id)
    expect(buildMappedSandboxOrder(fixture())).toEqual(payload)
    expect(payload.totalMinor).toBe(2000)
    expect(payload.currency).toBe('USD')
    expect(Object.keys(payload).sort()).toEqual(['currency', 'idempotencyKey', 'items', 'reference', 'totalMinor'])
  })
  it.each(['awaiting_payment', 'cancelled', 'payment_failed'])('holds %s orders', status => {
    expect(() => buildMappedSandboxOrder({ ...fixture(), status })).toThrow('waiting for payment')
  })
  it.each(['dine_in', 'delivery'])('does not misrepresent %s as pickup', type => {
    expect(() => buildMappedSandboxOrder({ ...fixture(), type })).toThrow('immediate pickup')
  })
  it('holds unsupported adjustments and schedules instead of losing money or timing', () => {
    for (const key of ['taxCents', 'discountCents', 'tipCents', 'deliveryFeeCents'] as const) expect(() => buildMappedSandboxOrder({ ...fixture(), [key]: 1 })).toThrow('acceptance')
    expect(() => buildMappedSandboxOrder({ ...fixture(), scheduledFor: '2026-12-01' })).toThrow('immediate pickup')
  })
  it('holds unmapped, stale-price and inconsistent total orders', () => {
    const order = fixture()
    expect(() => buildMappedSandboxOrder({ ...order, lines: [{ ...order.lines[0], variationId: null }] })).toThrow('Map every product')
    expect(() => buildMappedSandboxOrder({ ...order, lines: [{ ...order.lines[0], priceMinor: 900 }] })).toThrow('prices differ')
    expect(() => buildMappedSandboxOrder({ ...order, total: 19.99 })).toThrow('total does not match')
    expect(() => buildMappedSandboxOrder({ ...order, total: NaN })).toThrow('total does not match')
  })
  it('never drops modifiers, ingredient requests or preparation notes', () => {
    const order = fixture()
    for (const change of [{ selectedOptions: { size: 'large' } }, { ingredientModifications: ['no nuts'] }, { notes: 'allergy' }]) expect(() => buildMappedSandboxOrder({ ...order, lines: [{ ...order.lines[0], ...change }] })).toThrow('Modifiers')
  })
  it('accepts empty ingredient containers emitted by the checkout', () => {
    const order = fixture()
    expect(buildMappedSandboxOrder({ ...order, lines: [{ ...order.lines[0], ingredientModifications: { removed: [], extras: [], added: [] } }] })).toEqual(buildMappedSandboxOrder(order))
  })
  it.each([0, -1, 1.5, 100, NaN])('rejects invalid quantity %s', quantity => {
    const order = fixture()
    expect(() => buildMappedSandboxOrder({ ...order, lines: [{ ...order.lines[0], quantity }] })).toThrow('quantity')
  })
})
