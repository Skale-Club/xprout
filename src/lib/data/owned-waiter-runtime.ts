import { ownedAdminTransaction } from './admin-menus-runtime'
import { readOwnedWaiterData, readWaiterTableOrders } from './owned-waiter'

export const readOwnedWaiter = (slug: string) => ownedAdminTransaction(false, query => readOwnedWaiterData(query, slug))

export const readOwnedWaiterTableOrders = (tenantId: string) =>
  ownedAdminTransaction(false, query => readWaiterTableOrders(query, tenantId))

export const findOwnedWaiterOrderAttempt = (tenantId: string, attempt: string) =>
  ownedAdminTransaction(false, async query => (await query(
    'SELECT id,status FROM public.orders WHERE tenant_id=$1 AND idempotency_key=$2 LIMIT 1',
    [tenantId, attempt],
  )).rows[0] ?? null)
