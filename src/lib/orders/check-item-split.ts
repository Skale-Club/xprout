export const CHECK_ITEM_SELECTION_LIMIT = 100
export const CHECK_ITEM_UNIT_LIMIT = 500

export type CheckItemSelection = { itemId: string; unit: number }
export type CheckItemUnit = CheckItemSelection & { amountMinor: number }
export type CheckItemLine = {
  itemId: string
  name: string
  units: { unit: number; amountMinor: number; paid: boolean }[]
}

export type CheckItemSplit = {
  enabled: boolean
  reason?: 'unallocated' | 'capacity'
  lines: CheckItemLine[]
}

export type RegisterCheckItemSplit = CheckItemSplit & { checkId: string }

export type CheckItemReceiptLine = { itemId: string; name: string; quantity: number; amountMinor: number }
