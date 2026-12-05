import { CHECK_ITEM_SELECTION_LIMIT, type CheckItemSelection, type CheckItemSplit, type CheckItemUnit } from '@/lib/orders/check-item-split'
import { REGISTER_COPY, type RegisterLocale } from './register-copy'

const itemKey = ({ itemId, unit }: CheckItemSelection) => `${itemId}:${unit}`

export function selectedCheckItemTotal(split: CheckItemSplit | undefined, selected: CheckItemUnit[]) {
  if (!split?.enabled) return null
  const available = new Map(split.lines.flatMap(({ itemId, units }) => units.filter(unit => !unit.paid)
    .map(({ unit, amountMinor }) => [itemKey({ itemId, unit }), amountMinor] as const)))
  if (selected.some(item => available.get(itemKey(item)) !== item.amountMinor)) return null
  return selected.reduce((total, item) => total + item.amountMinor, 0)
}

export function CheckItemPicker({ split, selected, onChange, total, format, locale }: {
  split: CheckItemSplit | undefined
  selected: CheckItemUnit[]
  onChange: (selected: CheckItemUnit[]) => void
  total: number | null
  format: (amount: number) => string
  locale: RegisterLocale
}) {
  const copy = REGISTER_COPY[locale]
  if (!split?.enabled) {
    return <p role="status" className="rounded-xl border border-zinc-200 p-3 text-sm text-zinc-700">
      {split?.reason === 'unallocated' ? copy.itemSplitUnallocated
        : split?.reason === 'capacity' ? copy.itemSplitCapacity : copy.itemSplitUnavailable}
    </p>
  }

  const selectedKeys = new Set(selected.map(itemKey))
  return (
    <fieldset className="space-y-2 rounded-xl border border-zinc-200 p-3">
      <legend className="px-1 text-sm font-semibold text-zinc-900">{copy.itemsToPay}</legend>
      <ul className="max-h-72 divide-y divide-zinc-200 overflow-y-auto overscroll-contain px-1">
        {split.lines.map(({ itemId, name, units }) => (
          <li key={itemId} className="py-1">
            {units.map(({ unit, amountMinor, paid }) => {
              const choice = { itemId, unit, amountMinor }
              const key = itemKey(choice)
              const checked = selectedKeys.has(key)
              const label = units.length === 1 ? name : copy.itemUnit(name, unit)
              return paid ? (
                <p key={key} className="flex min-h-12 items-center justify-between gap-2 px-1 py-1 text-sm text-zinc-600">
                  <span>{label} · {copy.itemPaid}</span><span className="shrink-0 tabular-nums">{format(amountMinor)}</span>
                </p>
              ) : (
                <label key={key} className="flex min-h-12 cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-sm text-zinc-900 hover:bg-zinc-100">
                  <input type="checkbox" checked={checked} disabled={!checked && selected.length >= CHECK_ITEM_SELECTION_LIMIT}
                    className="size-5 shrink-0 accent-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    onChange={() => onChange(checked ? selected.filter(item => itemKey(item) !== key) : [...selected, choice])} />
                  <span className="grow">{label}</span><span className="shrink-0 tabular-nums">{format(amountMinor)}</span>
                </label>
              )
            })}
          </li>
        ))}
      </ul>
      {total === null ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm text-red-800">{copy.itemSelectionChanged}</p>
          <button type="button" className="min-h-12 rounded-xl border border-zinc-300 px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" onClick={() => onChange([])}>{copy.clearItemSelection}</button>
        </div>
      ) : (
        <output className="block text-sm text-zinc-700">{copy.itemSelectionTotal} <strong className="tabular-nums text-zinc-950">{format(total)}</strong></output>
      )}
      {selected.length >= CHECK_ITEM_SELECTION_LIMIT && <p role="status" className="text-sm text-zinc-600">{copy.itemSelectionLimit(CHECK_ITEM_SELECTION_LIMIT)}</p>}
    </fieldset>
  )
}
