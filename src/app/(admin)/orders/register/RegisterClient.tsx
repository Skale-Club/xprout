'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { cashCurrencyDigits } from '@/lib/orders/cash-money'
import type { CheckItemSelection, CheckItemUnit, RegisterCheckItemSplit } from '@/lib/orders/check-item-split'
import { cashReceiptAmounts, cashReceiptReference, PrintCashReceipt, type Receipt } from './CashReceipt'
import { CheckItemPicker, selectedCheckItemTotal } from './CheckItemPicker'
import PixRegister from './PixRegister'
import TerminalRegister from './TerminalRegister'
import { formatRegisterAmount, REGISTER_COPY, registerErrorMessage, selectRegisterLocale, type RegisterLocale } from './register-copy'

type Location = { id: string; name: string }
type OrderOption = { id: string; totalMinor: number; label: string }
type TableCheckOption = { id: string; tableName: string; dueMinor: number }
type RefundOption = { id: string; label: string; remainingMinor: number }
type CheckRefundOption = { id: string; checkId: string; tableName: string; remainingMinor: number; fullRefundOnly?: boolean }
type CheckPaymentMode = 'full' | 'partial' | 'items'
type EntryType = 'open' | 'cash_in' | 'cash_out' | 'collect' | 'check_collect' | 'refund' | 'check_refund' | 'close'
type Entry = { id: string; type: EntryType; amountMinor: number; reason?: string | null; tableCheckId?: string; createdAt: string }

type Register = {
  shift: { id: string; openingMinor: number; expectedMinor: number; currency: string } | null
  recent: Entry[]
  eligible: OrderOption[]
  tableChecks?: TableCheckOption[]
  checkItemSplit?: RegisterCheckItemSplit
  refundable?: RefundOption[]
  refundableCheckReceipts?: CheckRefundOption[]
  lastClose?: { countedMinor: number; varianceMinor: number; closedAt: string; currency: string } | null
}

type Command =
  | { type: 'open'; openingMinor: number }
  | { type: 'cash_in' | 'cash_out'; drawerId: string; amountMinor: number; reason: string }
  | { type: 'collect'; drawerId: string; orderId: string; receivedMinor: number }
  | { type: 'check_collect'; drawerId: string; checkId: string; amountMinor: number; receivedMinor: number; itemUnits?: CheckItemSelection[] }
  | { type: 'refund'; drawerId: string; orderId: string; amountMinor: number; reason: string }
  | { type: 'check_refund'; drawerId: string; checkId: string; receiptId: string; amountMinor: number; reason: string }
  | { type: 'close'; drawerId: string; countedMinor: number; reason?: string }
type PendingCommand = Command & { key: string }

type RegisterClientProps = {
  locations: Location[]
  currency: string
  canManage: boolean
  recoveryScope: string
  locale?: RegisterLocale
  restaurantName?: string | null
  initialLocationId?: string
  initialOrderId?: string
  initialCheckId?: string
  terminalLocationIds?: string[]
  pixLocationIds?: string[]
}

const FIELD = 'min-h-12 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-base text-zinc-950 outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary'
const PRIMARY = 'min-h-12 rounded-xl bg-zinc-950 px-4 py-2 text-sm font-bold text-white hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'
const SECONDARY = 'min-h-12 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-sm font-bold text-zinc-900 hover:border-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'
const PANEL = 'space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 sm:p-6'
const MANAGER_ACTIONS = new Set<EntryType>(['cash_out', 'close', 'refund', 'check_refund'])
const MAX_SPLIT_PEOPLE = 20

export function parseRegisterAmount(input: string, factor: number): number | null {
  const value = input.trim().replace(',', '.')
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null
  const [whole, fraction] = value.split('.')
  const digits = Math.log10(factor)
  if (fraction !== undefined && (digits === 0 || fraction.length > digits)) return null
  const minor = Number(whole) * factor + Number((fraction ?? '').padEnd(digits, '0'))
  return Number.isSafeInteger(minor) ? minor : null
}

export function validateCashRefund(amountMinor: number, reason: string, order?: { remainingMinor: number; fullRefundOnly?: boolean }, locale: RegisterLocale = 'en-US'): string | null {
  const { error } = REGISTER_COPY[locale]
  if (!order) return error.refundOrder
  if (amountMinor <= 0) return error.refundZero
  if (amountMinor > order.remainingMinor) return error.refundLimit
  if (order.fullRefundOnly && amountMinor !== order.remainingMinor) return error.refundFullReceipt
  if (!reason.trim()) return error.refundReason
  return null
}

export function splitTableCheck(dueMinor: number, people: number) {
  if (!Number.isSafeInteger(dueMinor) || !Number.isInteger(people) || people < 2 || people > MAX_SPLIT_PEOPLE || people > dueMinor) return null
  const firstMinor = Math.floor(dueMinor / people)
  return { firstMinor, lastMinor: dueMinor - firstMinor * (people - 1) }
}

function amountInput(minor: number, digits: number, locale: RegisterLocale) {
  return new Intl.NumberFormat(locale, { useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits)
}

export default function RegisterClient({ locations, currency, canManage, recoveryScope, initialLocationId, initialOrderId, initialCheckId, terminalLocationIds, pixLocationIds, locale: requestedLocale, restaurantName }: RegisterClientProps) {
  const [locationId, setLocationId] = useState(() => locations.find(item => item.id === initialLocationId)?.id ?? locations[0]?.id ?? '')
  const location = locations.find(item => item.id === locationId) ?? locations[0]
  const locale = selectRegisterLocale(currency, requestedLocale)
  const copy = REGISTER_COPY[locale]

  return (
    <main lang={locale} className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-black tracking-tight text-zinc-950 sm:text-4xl">{copy.title}</h1>
        {location && (
          <label className="block w-full space-y-1 text-sm font-semibold text-zinc-700 sm:w-64">
            {copy.location}
            <select className={FIELD} value={location.id} onChange={event => setLocationId(event.target.value)}>
              {locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        )}
      </header>
      {location && terminalLocationIds?.includes(location.id) && (
        <TerminalRegister key={`terminal:${recoveryScope}:${location.id}`} locationId={location.id}
          initialOrderId={location.id === initialLocationId ? initialOrderId : undefined} locale={locale} />
      )}
      {location && pixLocationIds?.includes(location.id) && (
        <PixRegister key={`pix:${recoveryScope}:${location.id}`} locationId={location.id}
          initialOrderId={location.id === initialLocationId ? initialOrderId : undefined} locale={locale} />
      )}
      {location
        ? <RegisterPanel key={`${recoveryScope}:${location.id}`} location={location} initialOrderId={location.id === initialLocationId ? initialOrderId : undefined}
          initialCheckId={location.id === initialLocationId ? initialCheckId : undefined}
          {...{ currency, canManage, recoveryScope, locale, restaurantName }} />
        : <p className={PANEL}>{copy.noLocation}</p>}
    </main>
  )
}

function RegisterPanel({ location, currency: configuredCurrency, canManage, recoveryScope, initialOrderId, initialCheckId, locale, restaurantName }: Omit<RegisterClientProps, 'locations' | 'initialLocationId' | 'locale' | 'terminalLocationIds' | 'pixLocationIds'> & { location: Location; locale: RegisterLocale }) {
  const copy = REGISTER_COPY[locale]
  const storageKey = `xprout-register:${recoveryScope}:${location.id}`
  const [register, setRegister] = useState<Register | null>(null)
  const currency = register?.shift?.currency ?? configuredCurrency
  const digits = cashCurrencyDigits(currency)
  const factor = 10 ** digits
  const format = (minor: number) => formatRegisterAmount(minor, currency, locale)
  const [refresh, setRefresh] = useState(0)
  const appliedCommandVersion = useRef(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [pending, setPending] = useState<PendingCommand | null>(null)
  const [recoveryReady, setRecoveryReady] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [storageError, setStorageError] = useState('')
  const [actionError, setActionError] = useState('')
  const alertRef = useRef<HTMLDivElement>(null)
  const [notice, setNotice] = useState('')
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [printReceipt, setPrintReceipt] = useState<Receipt | null>(null)
  const dismissPrint = useCallback(() => setPrintReceipt(null), [])
  const failPrint = useCallback(() => {
    setPrintReceipt(null)
    setActionError(copy.error.print)
  }, [copy])
  const [movementVersion, setMovementVersion] = useState(0)
  const [refundVersion, setRefundVersion] = useState(0)
  const [checkRefundVersion, setCheckRefundVersion] = useState(0)
  const [checkRefundReceiptId, setCheckRefundReceiptId] = useState('')
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [selectedCheckId, setSelectedCheckId] = useState('')
  const [paymentMode, setPaymentMode] = useState<CheckPaymentMode>('full')
  const [selectedItemUnits, setSelectedItemUnits] = useState<CheckItemUnit[]>([])
  const [paymentAmount, setPaymentAmount] = useState('')
  const [splitPeopleInput, setSplitPeopleInput] = useState('')
  const [received, setReceived] = useState('')
  const prefilledRef = useRef(false)
  const params = new URLSearchParams({ location: location.id })
  if (initialOrderId) params.set('order', initialOrderId)
  const focusCheckId = selectedCheckId || initialCheckId
  if (focusCheckId) params.set('check', focusCheckId)
  const endpoint = `/api/admin/pos-register?${params}`

  const applySnapshot = useCallback((snapshot: Register) => {
    setRegister(snapshot)
    if (prefilledRef.current) return
    const check = snapshot.tableChecks?.find(item => item.id === initialCheckId?.toLowerCase())
    const order = snapshot.eligible.find(item => item.id === initialOrderId)
    if (!check && !order) return
    prefilledRef.current = true
    const digits = cashCurrencyDigits(snapshot.shift?.currency ?? configuredCurrency)
    if (check) {
      setSelectedCheckId(check.id)
      setReceived(amountInput(check.dueMinor, digits, locale))
    } else if (order) {
      setSelectedOrderId(order.id)
      setReceived(amountInput(order.totalMinor, digits, locale))
    }
  }, [configuredCurrency, initialCheckId, initialOrderId, locale])

  useEffect(() => {
    if (actionError) alertRef.current?.focus()
  }, [actionError])

  function refreshRegister() {
    setLoading(true)
    setRefresh(version => version + 1)
  }

  useEffect(() => {
    let mounted = true
    void Promise.resolve().then(() => {
      if (!mounted) return
      try {
        const saved = sessionStorage.getItem(storageKey)
        if (saved) {
          const command = JSON.parse(saved) as PendingCommand
          if (typeof command?.key !== 'string' || !Object.hasOwn(copy.entry, command.type)) throw new Error()
          setPending(command)
        }
        setRecoveryReady(true)
      } catch {
        setStorageError(copy.error.restore)
      }
    })
    return () => { mounted = false }
  }, [copy, storageKey])

  useEffect(() => {
    let mounted = true
    const commandVersion = appliedCommandVersion.current
    const current = () => mounted && commandVersion === appliedCommandVersion.current
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    async function load() {
      try {
        const res = await fetch(endpoint, { cache: 'no-store', signal: controller.signal })
        const body = await res.json().catch(() => null)
        if (!res.ok || !body?.register) {
          if (current()) setLoadError(registerErrorMessage(body, copy.error.load, locale))
          return
        }
        if (!current()) return
        applySnapshot(body.register)
        setLoadError('')
      } catch {
        if (current()) setLoadError(copy.error.load)
      } finally {
        clearTimeout(timeout)
        if (mounted) setLoading(false)
      }
    }
    void load()
    return () => { mounted = false; clearTimeout(timeout); controller.abort() }
  }, [applySnapshot, copy, endpoint, locale, refresh])

  async function send(command: PendingCommand, retry = false) {
    if (busyRef.current || (!canManage && MANAGER_ACTIONS.has(command.type))) return
    busyRef.current = true
    setBusy(true)
    setActionError('')
    setNotice('')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)

    function acknowledge() {
      try {
        const current = sessionStorage.getItem(storageKey)
        if (current && JSON.parse(current)?.key === command.key) sessionStorage.removeItem(storageKey)
      } catch { /* The idempotency key remains valid on reload. */ }
      setPending(null)
    }

    try {
      const res = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal: controller.signal,
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        if (res.status >= 500 || [401, 403, 408, 425, 429].includes(res.status) || (retry && res.status === 404) || !body) throw new Error()
        acknowledge()
        setActionError(registerErrorMessage(body, copy.error.rejected, locale))
        if (command.type === 'check_collect' && command.itemUnits) {
          setSelectedItemUnits([])
          setReceived('')
        }
        refreshRegister()
        return
      }
      if (!body?.register) throw new Error()

      appliedCommandVersion.current += 1
      acknowledge()
      applySnapshot(body.register)
      setLoadError('')
      if (command.type === 'collect' || command.type === 'check_collect') {
        const result = body.result
        const check = command.type === 'check_collect'
          ? (body.register as Register).tableChecks?.find(item => item.id === command.checkId) : undefined
        const nextMode = !check ? 'full' : command.type === 'check_collect' && command.itemUnits ? 'items' : paymentMode
        const resultCurrency: string = result?.currency ?? body.register.shift?.currency ?? currency
        setSelectedOrderId('')
        setSelectedCheckId(check?.id ?? '')
        setPaymentMode(nextMode)
        setSelectedItemUnits([])
        setPaymentAmount('')
        setSplitPeopleInput('')
        setReceived(check && nextMode === 'full' ? amountInput(check.dueMinor, cashCurrencyDigits(resultCurrency), locale) : '')
        setNotice(command.type === 'check_collect' && typeof result?.remainingMinor === 'number'
          ? copy.checkPaymentRecorded(formatRegisterAmount(result.remainingMinor, resultCurrency, locale))
          : copy.paymentRecorded)
        if (typeof result?.entryId === 'string' && typeof result.appliedMinor === 'number' && typeof result.receivedMinor === 'number' && typeof result.changeMinor === 'number') {
          const itemLines = Array.isArray(result.itemLines) && result.itemLines.length ? result.itemLines : undefined
          setReceipt({ entryId: result.entryId, appliedMinor: result.appliedMinor, receivedMinor: result.receivedMinor,
            changeMinor: result.changeMinor, currency: resultCurrency, createdAt: result.createdAt, itemLines,
            ...(command.type === 'collect' ? { orderId: command.orderId } : { tableCheckId: command.checkId }) })
        }
      } else if (command.type === 'close' && typeof body.result?.varianceMinor === 'number') {
        const variance = body.result.varianceMinor
        const difference = formatRegisterAmount(Math.abs(variance), body.result.currency ?? body.register.lastClose?.currency ?? currency, locale)
        setNotice(variance === 0 ? copy.shiftBalanced : copy.closeDifference(difference, variance < 0))
      } else if (command.type === 'refund') {
        const refunded = formatRegisterAmount(command.amountMinor, body.result?.currency ?? currency, locale)
        setNotice(copy.refundRecorded(refunded, command.orderId.slice(0, 8).toUpperCase()))
        setRefundVersion(version => version + 1)
      } else if (command.type === 'check_refund') {
        const resultCurrency = body.result?.currency ?? currency
        const refunded = formatRegisterAmount(command.amountMinor, resultCurrency, locale)
        const remainingMinor = body.result?.remainingMinor
        setNotice(typeof remainingMinor === 'number'
          ? copy.checkRefundRecorded(refunded, formatRegisterAmount(remainingMinor, resultCurrency, locale))
          : `${copy.entry.check_refund}.`)
        setCheckRefundReceiptId('')
        if (selectedCheckId && selectedCheckId !== command.checkId) refreshRegister()
        setCheckRefundVersion(version => version + 1)
      } else {
        setNotice(`${copy.entry[command.type]}.`)
        if (command.type === 'cash_in' || command.type === 'cash_out') setMovementVersion(version => version + 1)
      }
    } catch {
      setActionError(copy.error.uncertain)
    } finally {
      clearTimeout(timeout)
      busyRef.current = false
      setBusy(false)
    }
  }

  const canWrite = recoveryReady && !loading && !busy && !pending && !loadError

  function submit(command: Command) {
    if (!canWrite || busyRef.current || (!canManage && MANAGER_ACTIONS.has(command.type))) return
    try {
      const saved = { ...command, key: crypto.randomUUID() }
      sessionStorage.setItem(storageKey, JSON.stringify(saved))
      setPending(saved)
      void send(saved)
    } catch {
      setActionError(copy.error.save)
    }
  }

  function submitAmount(event: FormEvent<HTMLFormElement>, handler: (minor: number, data: FormData) => void) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const minor = parseRegisterAmount(String(data.get('amount') ?? ''), factor)
    if (minor === null) {
      setActionError(digits === 0 ? copy.error.whole : copy.error.decimals(digits))
      return
    }
    handler(minor, data)
  }

  const shift = register?.shift
  const selected = register?.eligible.find(order => order.id === selectedOrderId)
  const tableChecks = register?.tableChecks ?? []
  const selectedCheck = tableChecks.find(check => check.id === selectedCheckId)
  const itemSplit = register?.checkItemSplit?.checkId === selectedCheck?.id ? register?.checkItemSplit : undefined
  const itemTotal = paymentMode === 'items' ? selectedCheckItemTotal(itemSplit, selectedItemUnits) : null
  const partialPayment = paymentMode === 'partial'
  const checkAmountMinor = paymentMode === 'items' ? itemTotal
    : partialPayment ? parseRegisterAmount(paymentAmount, factor) : selectedCheck?.dueMinor ?? null
  const validCheckAmount = selectedCheck !== undefined && checkAmountMinor !== null && checkAmountMinor > 0 && checkAmountMinor <= selectedCheck.dueMinor
  const amountDue = selectedCheck ? (validCheckAmount ? checkAmountMinor : null) : selected?.totalMinor ?? null
  const splitPeople = /^\d{1,2}$/.test(splitPeopleInput) ? Number(splitPeopleInput) : 0
  const split = selectedCheck && splitTableCheck(selectedCheck.dueMinor, splitPeople)
  const receivedMinor = parseRegisterAmount(received, factor)
  const refundable = register?.refundable ?? []
  const refundableCheckReceipts = register?.refundableCheckReceipts
  const selectedCheckReceipt = refundableCheckReceipts?.find(receipt => receipt.id === checkRefundReceiptId)

  return (
    <>
      <section aria-label={copy.drawer} className={`${PANEL} flex flex-wrap items-center justify-between gap-4`}>
        <div aria-live="polite">
          <h2 className="text-xl font-bold text-zinc-950">{shift ? copy.shiftOpen : register ? copy.drawerClosed : copy.drawer}</h2>
          {shift && <p className="mt-1 text-sm text-zinc-600">{copy.openingCash} {format(shift.openingMinor)} · {copy.expectedCash} <strong className="text-zinc-950">{format(shift.expectedMinor)}</strong></p>}
          {loading && <p className="mt-1 text-sm text-zinc-600">{copy.refreshing}</p>}
        </div>
        <button type="button" className={SECONDARY} disabled={loading || busy} onClick={refreshRegister}>{copy.refresh}</button>
      </section>

      {(loadError || storageError || actionError) && (
        <div ref={alertRef} tabIndex={-1} role="alert" className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-medium text-red-900">
          {loadError && <p>{loadError}{register ? copy.stale : ''}</p>}
          {storageError && <p>{storageError}</p>}
          {actionError && <p>{actionError}</p>}
        </div>
      )}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 font-semibold text-emerald-900">{notice}</p>}
      {receipt && (
        <section aria-label={copy.receipt} className={PANEL}>
          <h2 className="text-lg font-bold text-zinc-950">{copy.receipt}</h2>
          <p className="text-sm text-zinc-700">{cashReceiptReference(receipt, locale)} · {copy.receiptNumber} #{receipt.entryId}</p>
          {receipt.itemLines && <div className="space-y-1 text-sm">
            <h3 className="font-semibold text-zinc-950">{copy.receiptItems}</h3>
            <dl className="divide-y divide-zinc-100">
              {receipt.itemLines.map(item => <div key={item.itemId} className="flex justify-between gap-2 py-1">
                <dt>{item.quantity} × {item.name}</dt><dd className="shrink-0 tabular-nums">{formatRegisterAmount(item.amountMinor, receipt.currency, locale)}</dd>
              </div>)}
            </dl>
          </div>}
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            {cashReceiptAmounts(receipt, locale).map(({ label, amount }) => (
              <div key={label}><dt className="text-zinc-600">{label}</dt><dd className="font-bold tabular-nums text-zinc-950">{amount}</dd></div>
            ))}
          </dl>
          <button type="button" className={SECONDARY} disabled={printReceipt !== null} onClick={() => setPrintReceipt(receipt)}>{copy.print}</button>
          <p className="text-sm text-zinc-600">{copy.printHint}</p>
        </section>
      )}
      {printReceipt && <PrintCashReceipt receipt={printReceipt} locale={locale} restaurantName={restaurantName} locationName={location.name} onDone={dismissPrint} onError={failPrint} />}
      {pending && (
        <section aria-label={copy.savedAction} className={`${PANEL} border-amber-200 bg-amber-50`}>
          <p className="font-semibold text-amber-950">{busy ? copy.recording : copy.awaiting}</p>
          <button type="button" className={SECONDARY} disabled={busy || loading || (!canManage && MANAGER_ACTIONS.has(pending.type))} onClick={() => void send(pending, true)}>{copy.retry}</button>
        </section>
      )}

      {register && !shift && (
        <form className={PANEL} onSubmit={event => submitAmount(event, openingMinor => submit({ type: 'open', openingMinor }))}>
          <h2 className="text-lg font-bold text-zinc-950">{copy.openShift}</h2>
          <fieldset disabled={!canWrite} className="flex flex-wrap items-end gap-3 disabled:opacity-60">
            <AmountField label={copy.openingCash} currency={currency} />
            <button type="submit" className={PRIMARY}>{copy.openShift}</button>
          </fieldset>
        </form>
      )}

      {shift && (
        <div className="grid gap-4 lg:grid-cols-2">
          <form className={PANEL} onSubmit={event => {
            event.preventDefault()
            if (amountDue === null || receivedMinor === null || receivedMinor < amountDue) return
            if (selectedCheck) submit({ type: 'check_collect', drawerId: shift.id, checkId: selectedCheck.id, amountMinor: amountDue, receivedMinor,
              ...(paymentMode === 'items' ? { itemUnits: selectedItemUnits.map(({ itemId, unit }) => ({ itemId, unit })) } : {}),
            })
            else if (selected) submit({ type: 'collect', drawerId: shift.id, orderId: selected.id, receivedMinor })
          }}>
            <h2 className="text-lg font-bold text-zinc-950">{copy.collect}</h2>
            <fieldset disabled={!canWrite} className="space-y-4 disabled:opacity-60">
              {tableChecks.length > 0 && (
                <label className="block space-y-1 text-sm font-semibold text-zinc-700">
                  {copy.tableCheck}
                  <select className={FIELD} value={selectedCheck?.id ?? ''} onChange={event => {
                    const check = tableChecks.find(item => item.id === event.target.value)
                    prefilledRef.current = true
                    setSelectedOrderId('')
                    setSelectedCheckId(check?.id ?? '')
                    setPaymentMode('full')
                    setSelectedItemUnits([])
                    setPaymentAmount('')
                    setSplitPeopleInput('')
                    setReceived(check ? amountInput(check.dueMinor, digits, locale) : '')
                    setActionError('')
                  }}>
                    <option value="">{copy.chooseCheck}</option>
                    {tableChecks.map(check => <option key={check.id} value={check.id}>{check.tableName} · {format(check.dueMinor)}</option>)}
                  </select>
                </label>
              )}
              {register.eligible.length === 0 && tableChecks.length === 0 && <p className="text-sm text-zinc-600">{copy.noUnpaid}</p>}
              {register.eligible.length > 0 && <p className="text-sm font-medium text-zinc-600">{copy.chooseOrder}</p>}
              {register.eligible.length > 0 && <div className="flex max-h-64 flex-wrap gap-2 overflow-y-auto p-1">
                {register.eligible.map(order => (
                  <button type="button" key={order.id} aria-pressed={order.id === selectedOrderId}
                    className={`${SECONDARY} aria-pressed:border-zinc-950 aria-pressed:bg-zinc-100`} onClick={() => {
                      prefilledRef.current = true
                      setSelectedCheckId('')
                      setPaymentMode('full')
                      setSelectedItemUnits([])
                      setSelectedOrderId(order.id)
                      setReceived(amountInput(order.totalMinor, digits, locale))
                      setActionError('')
                    }}>
                    {order.label} · {format(order.totalMinor)}
                  </button>
                ))}
              </div>}
              {selectedCheck && (
                <>
                  <p className="text-sm text-zinc-700">{copy.checkBalance} <strong>{format(selectedCheck.dueMinor)}</strong></p>
                  <label className="block space-y-1 text-sm font-semibold text-zinc-700">
                    {copy.paymentAmount}
                    <select className={FIELD} value={paymentMode} onChange={event => {
                      const mode = event.target.value as CheckPaymentMode
                      setPaymentMode(mode)
                      setSelectedItemUnits([])
                      setPaymentAmount('')
                      setSplitPeopleInput('')
                      setReceived(mode === 'full' ? amountInput(selectedCheck.dueMinor, digits, locale) : '')
                    }}>
                      <option value="full">{copy.payBalance}</option>
                      <option value="partial">{copy.payPartial}</option>
                      {(itemSplit || paymentMode === 'items') && <option value="items">{copy.payByItem}</option>}
                    </select>
                  </label>
                  {partialPayment && selectedCheck.dueMinor >= 2 && (
                    <div className="space-y-2 rounded-xl border border-zinc-200 p-3">
                      <label className="block space-y-1 text-sm font-semibold text-zinc-700">
                        {copy.splitPeople}
                        <input className={`${FIELD} tabular-nums`} inputMode="numeric" autoComplete="off" value={splitPeopleInput}
                          onChange={event => setSplitPeopleInput(event.target.value)}
                          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
                          aria-describedby="register-split-details" aria-invalid={Boolean(splitPeopleInput && !split)} />
                      </label>
                      {split ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <output id="register-split-details" className="text-sm font-medium text-zinc-700">
                            {copy.splitShares(splitPeople, format(split.firstMinor), format(split.lastMinor))}
                          </output>
                          <button type="button" className={SECONDARY} onClick={() => setPaymentAmount(amountInput(split.firstMinor, digits, locale))}>
                            {copy.useFirstShare}
                          </button>
                        </div>
                      ) : <p id="register-split-details" className={`text-sm ${splitPeopleInput ? 'text-red-800' : 'text-zinc-600'}`}>
                        {copy.splitRange(Math.min(MAX_SPLIT_PEOPLE, selectedCheck.dueMinor))}
                      </p>}
                    </div>
                  )}
                  {partialPayment && <AmountField label={copy.payPartial} currency={currency} name="paymentAmount" value={paymentAmount} onChange={setPaymentAmount} />}
                  {partialPayment && paymentAmount.trim() && !validCheckAmount && <p className="text-sm font-medium text-red-800">{copy.checkAmountOutOfRange}</p>}
                  {paymentMode === 'items' && <CheckItemPicker split={itemSplit} selected={selectedItemUnits} onChange={setSelectedItemUnits} total={itemTotal} format={format} locale={locale} />}
                </>
              )}
              {(selected || selectedCheck) && (
                <>
                  <AmountField label={copy.received} currency={currency} value={received} onChange={setReceived} />
                  {amountDue !== null && receivedMinor !== null && receivedMinor < amountDue && <p className="text-sm font-medium text-red-800">{selectedCheck ? copy.checkReceivedTooLow : copy.receivedTooLow}</p>}
                  {amountDue !== null && receivedMinor !== null && receivedMinor >= amountDue && <p className="text-sm text-zinc-700">{copy.change} <strong>{format(receivedMinor - amountDue)}</strong></p>}
                  <button type="submit" className={PRIMARY} disabled={amountDue === null || receivedMinor === null || receivedMinor < amountDue}>{copy.recordPayment}</button>
                </>
              )}
            </fieldset>
          </form>

            <div className="space-y-4">
              <form key={`movement:${shift.id}:${movementVersion}`} className={PANEL} onSubmit={event => submitAmount(event, (amountMinor, data) => {
                const reason = String(data.get('reason') ?? '').trim()
                if (amountMinor === 0 || !reason) { setActionError(copy.error.movement); return }
                const type = data.get('direction') === 'cash_out' ? 'cash_out' : 'cash_in'
                submit({ type, drawerId: shift.id, amountMinor, reason })
              })}>
                <h2 className="text-lg font-bold text-zinc-950">{copy.movement}</h2>
                <fieldset disabled={!canWrite} className="space-y-3 disabled:opacity-60">
                  <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.movementDirection}
                    <select className={FIELD} name="direction"><option value="cash_in">{copy.cashIn}</option>{canManage && <option value="cash_out">{copy.cashOut}</option>}</select>
                  </label>
                  <AmountField label={copy.amount} currency={currency} />
                  <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.reason}<input className={FIELD} name="reason" required maxLength={200} /></label>
                  <button type="submit" className={PRIMARY}>{copy.recordMovement}</button>
                </fieldset>
              </form>

              {canManage && <form key={`refund:${shift.id}:${refundVersion}`} className={PANEL} onSubmit={event => submitAmount(event, (amountMinor, data) => {
                const order = refundable.find(item => item.id === data.get('orderId'))
                const reason = String(data.get('reason') ?? '').trim()
                const error = validateCashRefund(amountMinor, reason, order, locale)
                if (error) { setActionError(error); return }
                if (order) submit({ type: 'refund', drawerId: shift.id, orderId: order.id, amountMinor, reason })
              })}>
                <h2 className="text-lg font-bold text-zinc-950">{copy.refund}</h2>
                {refundable.length === 0 ? (
                  <p className="text-sm text-zinc-600">{copy.noRefundable}</p>
                ) : (
                  <fieldset disabled={!canWrite} className="space-y-3 disabled:opacity-60">
                    <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.orderToRefund}
                      <select className={FIELD} name="orderId" defaultValue="" required>
                        <option value="" disabled>{copy.selectOrder}</option>
                        {refundable.map(order => <option key={order.id} value={order.id}>{order.label} · {format(order.remainingMinor)} {copy.refundable}</option>)}
                      </select>
                    </label>
                    <AmountField label={copy.refundAmount} currency={currency} />
                    <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.refundReason}<input className={FIELD} name="reason" required maxLength={200} /></label>
                    <button type="submit" className={PRIMARY}>{copy.recordRefund}</button>
                  </fieldset>
                )}
              </form>}

              {canManage && refundableCheckReceipts && <form key={`check-refund:${shift.id}:${checkRefundVersion}`} className={PANEL}
                onSubmit={event => submitAmount(event, (amountMinor, data) => {
                  const receipt = refundableCheckReceipts.find(item => item.id === data.get('receiptId'))
                  if (!receipt) { setActionError(copy.error.refundReceipt); return }
                  const reason = String(data.get('reason') ?? '').trim()
                  const error = validateCashRefund(amountMinor, reason, receipt, locale)
                  if (error) { setActionError(error); return }
                  submit({ type: 'check_refund', drawerId: shift.id, checkId: receipt.checkId, receiptId: receipt.id, amountMinor, reason })
                })}>
                <h2 className="text-lg font-bold text-zinc-950">{copy.checkRefund}</h2>
                {refundableCheckReceipts.length === 0 ? (
                  <p className="text-sm text-zinc-600">{copy.noRefundableCheckReceipts}</p>
                ) : (
                  <fieldset disabled={!canWrite} className="space-y-3 disabled:opacity-60">
                    <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.checkReceiptToRefund}
                      <select className={FIELD} name="receiptId" value={selectedCheckReceipt?.id ?? ''} onChange={event => setCheckRefundReceiptId(event.target.value)} required>
                        <option value="" disabled>{copy.selectCheckReceipt}</option>
                        {refundableCheckReceipts.map(receipt => <option key={receipt.id} value={receipt.id}>
                          {receipt.tableName} · #{receipt.id.slice(0, 8).toUpperCase()} · {format(receipt.remainingMinor)} {copy.refundable}
                        </option>)}
                      </select>
                    </label>
                    <AmountField key={checkRefundReceiptId} label={copy.refundAmount} currency={currency}
                      readOnly={selectedCheckReceipt?.fullRefundOnly}
                      value={selectedCheckReceipt?.fullRefundOnly ? amountInput(selectedCheckReceipt.remainingMinor, digits, locale) : undefined} />
                    {selectedCheckReceipt?.fullRefundOnly && <p className="text-sm text-zinc-700">{copy.fullItemRefundHint}</p>}
                    <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.refundReason}<input className={FIELD} name="reason" required maxLength={200} /></label>
                    <button type="submit" className={PRIMARY}>{selectedCheckReceipt?.fullRefundOnly ? copy.recordFullItemRefund : copy.recordRefund}</button>
                  </fieldset>
                )}
              </form>}

              {canManage && <form key={`close:${shift.id}`} className={PANEL} onSubmit={event => submitAmount(event, (countedMinor, data) => {
                const reason = String(data.get('reason') ?? '').trim()
                if (countedMinor !== shift.expectedMinor && !reason) { setActionError(copy.error.closeReason); return }
                submit({ type: 'close', drawerId: shift.id, countedMinor, reason: reason || undefined })
              })}>
                <h2 className="text-lg font-bold text-zinc-950">{copy.closeShift}</h2>
                <fieldset disabled={!canWrite} className="space-y-3 disabled:opacity-60">
                  <AmountField label={copy.countedCash} currency={currency} />
                  <label className="block space-y-1 text-sm font-semibold text-zinc-700">{copy.closeNote} <span className="font-normal">{copy.noteRequired}</span><input className={FIELD} name="reason" maxLength={200} /></label>
                  <button type="submit" className={PRIMARY}>{copy.closeShift}</button>
                </fieldset>
              </form>}
            </div>
        </div>
      )}

      {register?.lastClose && (
        <section className={PANEL}>
          <h2 className="text-lg font-bold text-zinc-950">{copy.lastClose}</h2>
          <p className="text-sm text-zinc-700">{copy.countedCash} {formatRegisterAmount(register.lastClose.countedMinor, register.lastClose.currency, locale)} · {copy.difference} {formatRegisterAmount(register.lastClose.varianceMinor, register.lastClose.currency, locale)}</p>
          {canManage && <a className={`${SECONDARY} inline-flex items-center`} href={`/api/admin/pos-register?${new URLSearchParams({ location: location.id, export: 'close' })}`} download>{copy.downloadCloseCsv}</a>}
        </section>
      )}
      {!!register?.recent.length && (
        <section className={PANEL}>
          <h2 className="text-lg font-bold text-zinc-950">{copy.recent}</h2>
          <ul className="divide-y divide-zinc-100">
            {register.recent.map(entry => (
              <li key={entry.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                <div>
                  <p className="font-semibold text-zinc-950">{copy.entry[entry.type]}</p>
                  {entry.tableCheckId && <p className="text-zinc-600">{copy.tableCheck} #{entry.tableCheckId.slice(0, 8).toUpperCase()}</p>}
                  {entry.reason && <p className="text-zinc-600">{entry.reason}</p>}
                  <time dateTime={entry.createdAt} className="text-zinc-500">{new Date(entry.createdAt).toLocaleString(locale)}</time>
                </div>
                <span className="font-semibold tabular-nums text-zinc-950">{formatRegisterAmount(entry.amountMinor, shift?.currency ?? register.lastClose?.currency ?? currency, locale)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function AmountField({ label, currency, name = 'amount', value, onChange, readOnly }: { label: string; currency: string; name?: string; value?: string; onChange?: (value: string) => void; readOnly?: boolean }) {
  return (
    <label className="block space-y-1 text-sm font-semibold text-zinc-700">
      {label} ({currency})
      <input className={`${FIELD} tabular-nums`} name={name} inputMode="decimal" autoComplete="off" maxLength={18} required value={value} readOnly={readOnly} onChange={onChange ? event => onChange(event.target.value) : undefined} />
    </label>
  )
}
