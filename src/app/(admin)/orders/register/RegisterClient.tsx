'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { cashCurrencyDigits } from '@/lib/orders/cash-money'
import { cashReceiptAmounts, PrintCashReceipt, type Receipt } from './CashReceipt'
import { formatRegisterAmount, REGISTER_COPY, registerErrorMessage, selectRegisterLocale, type RegisterLocale } from './register-copy'

type Location = { id: string; name: string }
type OrderOption = { id: string; totalMinor: number; label: string }
type RefundOption = { id: string; label: string; remainingMinor: number }
type EntryType = 'open' | 'cash_in' | 'cash_out' | 'collect' | 'refund' | 'close'
type Entry = { id: string; type: EntryType; amountMinor: number; reason?: string | null; createdAt: string }

type Register = {
  shift: { id: string; openingMinor: number; expectedMinor: number; currency: string } | null
  recent: Entry[]
  eligible: OrderOption[]
  refundable?: RefundOption[]
  lastClose?: { countedMinor: number; varianceMinor: number; closedAt: string; currency: string } | null
}

type Command =
  | { type: 'open'; openingMinor: number }
  | { type: 'cash_in' | 'cash_out'; drawerId: string; amountMinor: number; reason: string }
  | { type: 'collect'; drawerId: string; orderId: string; receivedMinor: number }
  | { type: 'refund'; drawerId: string; orderId: string; amountMinor: number; reason: string }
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
}

const FIELD = 'min-h-12 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-base text-zinc-950 outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary'
const PRIMARY = 'min-h-12 rounded-xl bg-zinc-950 px-4 py-2 text-sm font-bold text-white hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'
const SECONDARY = 'min-h-12 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-sm font-bold text-zinc-900 hover:border-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'
const PANEL = 'space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 sm:p-6'
const MANAGER_ACTIONS = new Set<EntryType>(['cash_out', 'close', 'refund'])

export function parseRegisterAmount(input: string, factor: number): number | null {
  const value = input.trim().replace(',', '.')
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null
  const [whole, fraction] = value.split('.')
  const digits = Math.log10(factor)
  if (fraction !== undefined && (digits === 0 || fraction.length > digits)) return null
  const minor = Number(whole) * factor + Number((fraction ?? '').padEnd(digits, '0'))
  return Number.isSafeInteger(minor) ? minor : null
}

export function validateCashRefund(amountMinor: number, reason: string, order?: RefundOption, locale: RegisterLocale = 'en-US'): string | null {
  const { error } = REGISTER_COPY[locale]
  if (!order) return error.refundOrder
  if (amountMinor <= 0) return error.refundZero
  if (amountMinor > order.remainingMinor) return error.refundLimit
  if (!reason.trim()) return error.refundReason
  return null
}

function amountInput(minor: number, digits: number, locale: RegisterLocale) {
  return new Intl.NumberFormat(locale, { useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits)
}

export default function RegisterClient({ locations, currency, canManage, recoveryScope, initialLocationId, initialOrderId, locale: requestedLocale, restaurantName }: RegisterClientProps) {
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
      {location
        ? <RegisterPanel key={`${recoveryScope}:${location.id}`} location={location} initialOrderId={location.id === initialLocationId ? initialOrderId : undefined}
          {...{ currency, canManage, recoveryScope, locale, restaurantName }} />
        : <p className={PANEL}>{copy.noLocation}</p>}
    </main>
  )
}

function RegisterPanel({ location, currency: configuredCurrency, canManage, recoveryScope, initialOrderId, locale, restaurantName }: Omit<RegisterClientProps, 'locations' | 'initialLocationId' | 'locale'> & { location: Location; locale: RegisterLocale }) {
  const copy = REGISTER_COPY[locale]
  const params = new URLSearchParams({ location: location.id })
  if (initialOrderId) params.set('order', initialOrderId)
  const endpoint = `/api/admin/pos-register?${params}`
  const storageKey = `xprout-register:${recoveryScope}:${location.id}`
  const [register, setRegister] = useState<Register | null>(null)
  const currency = register?.shift?.currency ?? configuredCurrency
  const digits = cashCurrencyDigits(currency)
  const factor = 10 ** digits
  const format = (minor: number) => formatRegisterAmount(minor, currency, locale)
  const [refresh, setRefresh] = useState(0)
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
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [received, setReceived] = useState('')
  const prefilledRef = useRef(false)

  const applySnapshot = useCallback((snapshot: Register) => {
    setRegister(snapshot)
    if (!initialOrderId || prefilledRef.current) return
    const order = snapshot.eligible.find(item => item.id === initialOrderId)
    if (!order) return
    prefilledRef.current = true
    const digits = cashCurrencyDigits(snapshot.shift?.currency ?? configuredCurrency)
    setSelectedOrderId(order.id)
    setReceived(amountInput(order.totalMinor, digits, locale))
  }, [configuredCurrency, initialOrderId, locale])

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
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    async function load() {
      try {
        const res = await fetch(endpoint, { cache: 'no-store', signal: controller.signal })
        const body = await res.json().catch(() => null)
        if (!res.ok || !body?.register) {
          if (mounted) setLoadError(registerErrorMessage(body, copy.error.load, locale))
          return
        }
        if (!mounted) return
        applySnapshot(body.register)
        setLoadError('')
      } catch {
        if (mounted) setLoadError(copy.error.load)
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
        refreshRegister()
        return
      }
      if (!body?.register) throw new Error()

      acknowledge()
      applySnapshot(body.register)
      setLoadError('')
      if (command.type === 'collect') {
        setReceived('')
        setSelectedOrderId('')
        setNotice(copy.paymentRecorded)
        const result = body.result
        if (typeof result?.entryId === 'string' && typeof result.appliedMinor === 'number' && typeof result.receivedMinor === 'number' && typeof result.changeMinor === 'number') {
          setReceipt({ entryId: result.entryId, orderId: command.orderId, appliedMinor: result.appliedMinor, receivedMinor: result.receivedMinor,
            changeMinor: result.changeMinor, currency: result.currency ?? body.register.shift?.currency ?? currency, createdAt: result.createdAt })
        }
      } else if (command.type === 'close' && typeof body.result?.varianceMinor === 'number') {
        const variance = body.result.varianceMinor
        const difference = formatRegisterAmount(Math.abs(variance), body.result.currency ?? body.register.lastClose?.currency ?? currency, locale)
        setNotice(variance === 0 ? copy.shiftBalanced : copy.closeDifference(difference, variance < 0))
      } else if (command.type === 'refund') {
        const refunded = formatRegisterAmount(command.amountMinor, body.result?.currency ?? currency, locale)
        setNotice(copy.refundRecorded(refunded, command.orderId.slice(0, 8).toUpperCase()))
        setRefundVersion(version => version + 1)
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
  const receivedMinor = parseRegisterAmount(received, factor)
  const refundable = register?.refundable ?? []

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
          <p className="text-sm text-zinc-700">{copy.order} #{receipt.orderId.slice(0, 8).toUpperCase()} · {copy.receiptNumber} #{receipt.entryId}</p>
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
          <form className={PANEL} onSubmit={event => submitAmount(event, receivedMinor => {
            if (!selected || receivedMinor < selected.totalMinor) return
            submit({ type: 'collect', drawerId: shift.id, orderId: selected.id, receivedMinor })
          })}>
            <h2 className="text-lg font-bold text-zinc-950">{copy.collect}</h2>
            <fieldset disabled={!canWrite} className="space-y-4 disabled:opacity-60">
              <legend className="mb-2 text-sm font-medium text-zinc-600">{copy.chooseOrder}</legend>
              {register.eligible.length === 0 && <p className="text-sm text-zinc-600">{copy.noUnpaid}</p>}
              <div className="flex max-h-64 flex-wrap gap-2 overflow-y-auto p-1">
                {register.eligible.map(order => (
                  <button type="button" key={order.id} aria-pressed={order.id === selectedOrderId}
                    className={`${SECONDARY} aria-pressed:border-zinc-950 aria-pressed:bg-zinc-100`} onClick={() => {
                      prefilledRef.current = true
                      setSelectedOrderId(order.id)
                      setReceived(amountInput(order.totalMinor, digits, locale))
                      setActionError('')
                    }}>
                    {order.label} · {format(order.totalMinor)}
                  </button>
                ))}
              </div>
              {selected && (
                <>
                  <AmountField label={copy.received} currency={currency} value={received} onChange={setReceived} />
                  {receivedMinor !== null && receivedMinor < selected.totalMinor && <p className="text-sm font-medium text-red-800">{copy.receivedTooLow}</p>}
                  {receivedMinor !== null && receivedMinor >= selected.totalMinor && <p className="text-sm text-zinc-700">{copy.change} <strong>{format(receivedMinor - selected.totalMinor)}</strong></p>}
                  <button type="submit" className={PRIMARY} disabled={receivedMinor === null || receivedMinor < selected.totalMinor}>{copy.recordPayment}</button>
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

function AmountField({ label, currency, value, onChange }: { label: string; currency: string; value?: string; onChange?: (value: string) => void }) {
  return (
    <label className="block space-y-1 text-sm font-semibold text-zinc-700">
      {label} ({currency})
      <input className={`${FIELD} tabular-nums`} name="amount" inputMode="decimal" autoComplete="off" maxLength={18} required value={value} onChange={onChange ? event => onChange(event.target.value) : undefined} />
    </label>
  )
}
