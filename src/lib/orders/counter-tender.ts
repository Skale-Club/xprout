export const COUNTER_TENDER_COLUMNS = ['pos_terminal_reserved', 'pos_pix_reserved'] as const

export type CounterTenderReservation = Partial<Record<(typeof COUNTER_TENDER_COLUMNS)[number], boolean>>

export function hasReservedCounterTender(order: CounterTenderReservation) {
  return COUNTER_TENDER_COLUMNS.some(column => order[column] === true)
}
