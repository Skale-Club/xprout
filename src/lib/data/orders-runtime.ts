import pg from 'pg'
import type { createServiceClient } from '@/lib/supabase/server'
import { KDS_HISTORY_LIMIT, KDS_WORK_LIMIT, KDS_WORK_LIMIT_MESSAGE, KDS_WORK_STATUSES, kdsHistoryCutoff, sortKdsOrders } from '../orders/kds-order-list'
import { postgresRuntimeConfig } from './database-config'
import { sharedRuntimePool } from './shared-pool'
import { OrderDataError, OwnedOrderRepository, type KdsOrder, type OrderContext, type OrderQuery } from './orders'

let pool: pg.Pool | undefined, configuration: string | undefined
export function createOrdersPool(env: Record<string, string | undefined>) {
  const created = new pg.Pool({ ...postgresRuntimeConfig(env, 'ORDERS'), max: 2,
    connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000, statement_timeout: 5000, query_timeout: 6000,
    options: '-c default_transaction_read_only=on -c lock_timeout=2000', application_name: 'xprout-orders' })
  created.on('error', () => {})
  return created
}
function ownedPool() {
  const current = JSON.stringify(postgresRuntimeConfig(process.env, 'ORDERS'))
  if (configuration && configuration !== current) throw new OrderDataError(503, 'Order configuration changed; restart required')
  if (!pool) { pool = sharedRuntimePool('ORDERS'); configuration = current }
  return pool
}
/** READ COMMITTED preserves the restored function's concurrent idempotency conflict/replay semantics. */
export async function orderTransaction<T>(source: Pick<pg.Pool, 'connect'>, write: boolean, operation: (query: OrderQuery) => Promise<T>, timeoutMs = 8000): Promise<T> {
  let client: pg.PoolClient | undefined, released = false, expired = false
  const unavailable = () => new OrderDataError(503, 'Order service is unavailable')
  const destroy = () => { if (client && !released) { released = true; client.release(true) } }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { expired = true; destroy(); reject(unavailable()) }, Number.isFinite(timeoutMs) ? Math.max(1, Math.min(timeoutMs, 8000)) : 8000)
  })
  const transaction = async () => {
    try {
      const acquired = await source.connect(); client = acquired
      if (expired) { destroy(); throw unavailable() }
      const query: OrderQuery = (text, values) => { if (expired) throw unavailable(); return acquired.query(text, values) }
      await query(write ? 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const result = await operation(query)
      await query('COMMIT')
      return result
    } catch (error) {
      if (client && !released) await client.query('ROLLBACK').catch(() => {})
      if (error instanceof OrderDataError) throw error
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P0409') throw new OrderDataError(409, 'This checkout was already used for a different order')
      throw unavailable()
    }
  }
  try { return await Promise.race([transaction(), deadline]) }
  finally { clearTimeout(timer); if (client && !released) { released = true; client.release() } }
}
export const withOwnedOrders = <T>(tenantId: string, write: boolean, operation: (repository: OwnedOrderRepository) => Promise<T>) =>
  orderTransaction(ownedPool(), write, query => operation(new OwnedOrderRepository(query, tenantId)))

export function ownedOrderTransaction<T>(write: boolean, operation: (query: OrderQuery) => Promise<T>) {
  return orderTransaction(ownedPool(), write, operation)
}

/** One repeatable-read snapshot for the initial server-rendered kitchen board. */
export function readOwnedOrdersKdsPage(context: OrderContext) {
  return withOwnedOrders(context.tenantId, false, repository => repository.kdsBootstrap(context))
}

export async function readLegacyKdsOrders(client: ReturnType<typeof createServiceClient>, tenantId: string, cutoff = kdsHistoryCutoff()) {
  const work: KdsOrder[] = []
  const query = () => client.from('orders').select('*, order_items(*)').eq('tenant_id', tenantId)
    .order('id', { referencedTable: 'order_items' })

  // Page by the immutable ID. Pending work can be older than the recent history
  // window, and a server-side page cap can return fewer rows than requested.
  let cursor: string | undefined
  for (;;) {
    let page = query().in('status', KDS_WORK_STATUSES).order('id').limit(500)
    if (cursor) page = page.gt('id', cursor)
    const { data, error } = await page.overrideTypes<KdsOrder[], { merge: false }>()
    if (error || !data) throw new OrderDataError(503, 'Failed to load the kitchen queue')
    if (!data.length) break
    work.push(...data)
    if (work.length > KDS_WORK_LIMIT) throw new OrderDataError(503, KDS_WORK_LIMIT_MESSAGE)
    cursor = data[data.length - 1].id
  }

  const { data: history, error } = await query()
    .gte('created_at', cutoff)
    .or(`status.is.null,status.not.in.(${KDS_WORK_STATUSES.join(',')})`)
    .order('created_at', { ascending: false }).order('id', { ascending: false })
    .limit(KDS_HISTORY_LIMIT).overrideTypes<KdsOrder[], { merge: false }>()
  if (error || !history) throw new OrderDataError(503, 'Failed to load the kitchen queue')

  // A work order can become completed while the two legacy reads are in flight.
  // Prefer the later history read when it includes the same ID.
  const orders = new Map(work.map(order => [order.id, order]))
  for (const order of history) orders.set(order.id, order)
  return sortKdsOrders([...orders.values()])
}
