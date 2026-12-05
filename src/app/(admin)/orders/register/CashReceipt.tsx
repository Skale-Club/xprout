'use client'

import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { CheckItemReceiptLine } from '@/lib/orders/check-item-split'
import { formatRegisterAmount, REGISTER_COPY, type RegisterLocale } from './register-copy'

export type Receipt = ({ orderId: string; tableCheckId?: never } | { orderId?: never; tableCheckId: string }) & {
  entryId: string
  appliedMinor: number
  receivedMinor: number
  changeMinor: number
  currency: string
  createdAt?: string
  itemLines?: CheckItemReceiptLine[]
}

export function cashReceiptReference(receipt: Receipt, locale: RegisterLocale) {
  const copy = REGISTER_COPY[locale]
  const id = receipt.tableCheckId ?? receipt.orderId
  return `${receipt.tableCheckId ? copy.tableCheck : copy.order} #${id.slice(0, 8).toUpperCase()}`
}

type ReceiptProps = {
  receipt: Receipt
  locale: RegisterLocale
  restaurantName?: string | null
  locationName?: string | null
}

export function cashReceiptAmounts(receipt: Receipt, locale: RegisterLocale) {
  const copy = REGISTER_COPY[locale]
  return [
    { label: copy.paid, amount: formatRegisterAmount(receipt.appliedMinor, receipt.currency, locale) },
    { label: copy.received, amount: formatRegisterAmount(receipt.receivedMinor, receipt.currency, locale) },
    { label: copy.change, amount: formatRegisterAmount(receipt.changeMinor, receipt.currency, locale) },
  ]
}

export function CashReceipt({ receipt, locale, restaurantName, locationName }: ReceiptProps) {
  const copy = REGISTER_COPY[locale]
  const date = receipt.createdAt && Number.isFinite(Date.parse(receipt.createdAt)) ? new Date(receipt.createdAt) : null
  return (
    <article className="cash-receipt-paper" lang={locale}>
      {restaurantName && <p className="cash-receipt-restaurant">{restaurantName}</p>}
      {locationName && locationName !== restaurantName && <p className="cash-receipt-location">{locationName}</p>}
      <h1>{copy.receipt}</h1>
      <p className="cash-receipt-notice">{copy.nonFiscal}</p>
      <hr />
      <p>{cashReceiptReference(receipt, locale)}</p>
      <p>{copy.receiptNumber} #{receipt.entryId}</p>
      {date && <p><time dateTime={receipt.createdAt}>{date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}</time></p>}
      <hr />
      {receipt.itemLines && <>
        <h2>{copy.receiptItems}</h2>
        <dl>
          {receipt.itemLines.map(({ itemId, name, quantity, amountMinor }) => (
            <div key={itemId}><dt>{quantity} × {name}</dt><dd>{formatRegisterAmount(amountMinor, receipt.currency, locale)}</dd></div>
          ))}
        </dl>
        <hr />
      </>}
      <dl>
        {cashReceiptAmounts(receipt, locale).map(({ label, amount }) => (
          <div key={label}><dt>{label}</dt><dd>{amount}</dd></div>
        ))}
      </dl>
    </article>
  )
}

export const CASH_RECEIPT_PRINT_CSS = `
.cash-receipt-portal { display: none }
@media print {
  @page { size: auto; margin: 3mm }
  body { margin: 0 !important; min-height: 0 !important; background: #fff !important }
  body > *:not(.cash-receipt-portal) { display: none !important }
  .cash-receipt-portal { display: block !important }
  .cash-receipt-paper { width: 100%; max-width: 72mm; box-sizing: border-box; color: #000; background: #fff; font: 12px/1.35 ui-monospace, Menlo, Consolas, monospace; overflow-wrap: anywhere }
  .cash-receipt-paper h1 { margin: 2mm 0 0; font-size: 15px; text-align: center }
  .cash-receipt-paper h2 { margin: 0 0 1mm; font-size: 12px }
  .cash-receipt-paper p { margin: 0 0 1mm }
  .cash-receipt-paper hr { border: 0; border-top: 1px dashed #000; margin: 2mm 0 }
  .cash-receipt-paper dl { margin: 0 }
  .cash-receipt-paper dl div { display: flex; gap: 2mm; justify-content: space-between; margin-bottom: 1mm }
  .cash-receipt-paper dd { margin: 0; text-align: right; font-weight: 700 }
  .cash-receipt-restaurant { font-weight: 700 }
  .cash-receipt-restaurant, .cash-receipt-location, .cash-receipt-notice { text-align: center }
}`

export function PrintCashReceipt({ onDone, onError, ...props }: ReceiptProps & { onDone: () => void; onError: () => void }) {
  useEffect(() => {
    window.addEventListener('afterprint', onDone, { once: true })
    const frame = requestAnimationFrame(() => {
      try { window.print() } catch { onError() }
    })
    return () => {
      window.removeEventListener('afterprint', onDone)
      cancelAnimationFrame(frame)
    }
  }, [onDone, onError])

  return createPortal(
    <div className="cash-receipt-portal">
      <style>{CASH_RECEIPT_PRINT_CSS}</style>
      <CashReceipt {...props} />
    </div>,
    document.body,
  )
}
