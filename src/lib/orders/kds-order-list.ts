import type { Order } from '@/types/database'

export const KDS_WORK_STATUSES = ['pending', 'paid', 'preparing', 'ready', 'out_for_delivery'] as const
export const KDS_HISTORY_LIMIT = 500
export const KDS_WORK_LIMIT = 2000
export const KDS_WORK_LIMIT_MESSAGE = 'Too many open orders to load the complete kitchen queue. Contact support.'

export const kdsHistoryCutoff = () => new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()

export function sortKdsOrders<T extends Pick<Order, 'created_at' | 'id'>>(orders: T[]) {
  const time = (order: T) => Date.parse(order.created_at) || 0
  return orders.sort((a, b) => time(b) - time(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}
