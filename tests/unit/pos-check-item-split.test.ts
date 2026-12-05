import { describe, expect, it } from 'vitest'
import { normalizeCheckItemSelection } from '../../src/lib/data/pos-check-item-split'
import { CHECK_ITEM_SELECTION_LIMIT, CHECK_ITEM_UNIT_LIMIT } from '../../src/lib/orders/check-item-split'

const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

describe('table check unit selection', () => {
  it('normalizes case and selection order without accepting client pricing', () => {
    expect(normalizeCheckItemSelection([
      { itemId: second, unit: 1 },
      { itemId: first, unit: 2 },
      { itemId: first.toUpperCase(), unit: 1, amountMinor: 9999 },
    ])).toEqual([{ itemId: first, unit: 1 }, { itemId: first, unit: 2 }, { itemId: second, unit: 1 }])
  })

  it('rejects duplicates even when the same item UUID uses different casing', () => {
    expect(() => normalizeCheckItemSelection([{ itemId: first, unit: 1 }, { itemId: first.toUpperCase(), unit: 1 }]))
      .toThrow('Table check item units must be unique')
  })

  it('bounds the request and validates every unit index', () => {
    expect(() => normalizeCheckItemSelection([])).toThrow('Select between 1 and 100 table check units')
    const selection = Array.from({ length: CHECK_ITEM_SELECTION_LIMIT + 1 }, (_, unit) => ({ itemId: first, unit: unit + 1 }))
    expect(() => normalizeCheckItemSelection(selection)).toThrow('Select between 1 and 100 table check units')
    for (const unit of [0, 1.5, CHECK_ITEM_UNIT_LIMIT + 1, '1']) {
      expect(() => normalizeCheckItemSelection([{ itemId: first, unit }])).toThrow('Invalid table check item unit')
    }
    expect(normalizeCheckItemSelection([{ itemId: first, unit: CHECK_ITEM_UNIT_LIMIT }]))
      .toEqual([{ itemId: first, unit: CHECK_ITEM_UNIT_LIMIT }])
  })
})
