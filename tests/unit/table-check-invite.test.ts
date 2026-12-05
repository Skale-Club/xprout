import { expect, it } from 'vitest'
import { digestCheckoutCart, inviteInFragment } from '@/components/menu/use-table-check-invite'
import { guestTableCheckCopy } from '@/components/menu/table-check-copy'
import { sharedCheckLocationIds } from '@/lib/orders/pos-pilot-locations'
import { createOrderSchema } from '@/lib/orders/order-input'

const tenantId = '6b143d84-ad42-4813-b2ee-7e3e98cf667b'
const locationId = 'fec8ef94-70fc-49c2-b3fc-93485aaf48bb'
const otherLocation = 'b77db931-e9e1-4ac5-8f2e-feb87f06b189'
const token = 'a'.repeat(32)

it('reads only invitations in the browser fragment', () => {
  expect(inviteInFragment(`#table-check=${token}`)).toBe(token)
  expect(inviteInFragment('#table-check=short')).toBeNull()
  expect(inviteInFragment(`#dish=${token}`)).toBeNull()
})

it('distinguishes a newly edited cart from the basket in a recovered attempt', async () => {
  const first = { cartKey: 'a', quantity: 2, unitPrice: 10 }
  const second = { cartKey: 'b', quantity: 1, unitPrice: 5 }
  const original = await digestCheckoutCart([first, second])
  expect(original).toMatch(/^[a-f0-9]{64}$/)
  expect(await digestCheckoutCart([second, first])).toBe(original)
  expect(await digestCheckoutCart([{ ...first, quantity: 1 }, second])).not.toBe(original)
})

it('requires the same location to be in both pilot configurations', () => {
  expect(sharedCheckLocationIds(tenantId, {
    POS_TABLE_CHECK_PILOTS: `${tenantId}:${locationId}, ${tenantId}:${otherLocation},${tenantId}:${locationId}`,
    POS_CASH_PILOTS: `${tenantId}:${locationId},${otherLocation}:${otherLocation}`,
  })).toEqual([locationId])
})

it('keeps guest invitation payloads bounded and receipt copy localized', () => {
  const order = { tenant_id: tenantId, customer_phone: '5555550100', items: [{ product_id: otherLocation, quantity: 1 }] }
  expect(createOrderSchema.safeParse({ ...order, table_check_token: token }).success).toBe(true)
  expect(createOrderSchema.safeParse({ ...order, table_check_token: token + 'x' }).success).toBe(false)
  expect(guestTableCheckCopy('pt-BR').added).toBe('Pedido incluído na conta da mesa.')
})
