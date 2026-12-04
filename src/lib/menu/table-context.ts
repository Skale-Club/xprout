import { parseTableParam, TABLE_PARAM } from '@/lib/service-modes'

export const TABLE_LOCATION_PARAM = 'location'

/** Distinguish a missing hint from one that cannot identify an active branch. */
export function parseTableLocationParam(value: unknown): string | undefined {
  if (value === undefined) return undefined
  return typeof value === 'string' ? parseTableParam(value) ?? '' : ''
}

/** Carry only server-resolved table context on links inside the restaurant's menu. */
export function withTableContext(href: string, tableId?: string | null, locationId?: string | null): string {
  if (!tableId) return href
  const url = new URL(href, 'https://restaurant.invalid')
  url.searchParams.set(TABLE_PARAM, tableId)
  if (locationId) url.searchParams.set(TABLE_LOCATION_PARAM, locationId)
  return href.startsWith('/') ? `${url.pathname}${url.search}${url.hash}` : url.toString()
}
