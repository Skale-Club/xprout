import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { formatMoney } from '@/components/menu/menu-i18n'
import { cashCurrencyDigits } from '@/lib/orders/cash-money'
import { idempotencyKeyFor } from '@/lib/orders/idempotency-client'
import { startVisiblePolling } from '@/lib/visible-polling'
import type { waiterPresentation } from './waiter-copy'

interface TableCheck {
  id: string
  tableId: string
  locationId: string
  currency: string
  totalMinor: number
  paidMinor: number
  dueMinor: number
  closedAt: string | null
  token: string | null
}

type Copy = ReturnType<typeof waiterPresentation>['copy']

interface Snapshot {
  scope: string
  check: TableCheck | null
  failed: boolean
}

interface TransferTable {
  id: string
  name: string
  location_id?: string | null
  is_active?: boolean
}

type CheckChange = { type: 'open' | 'close' } | { type: 'transfer'; destinationTableId: string; destinationName: string }
type ChangeResult = {
  selection: number
  type: 'failed' | 'transfer-failed'
} | {
  selection: number
  type: 'transferred'
  destinationName: string
}

export function guestTableCheckPath(slug: string, tableId: string, locationId: string, token: string) {
  const query = new URLSearchParams({ table: tableId, location: locationId })
  return `/${encodeURIComponent(slug)}?${query}#table-check=${encodeURIComponent(token)}`
}

export function useWaiterTableCheck(locationId: string, tableId: string | undefined, selection: number, onTransferSettled: () => void) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [reload, setReload] = useState(0)
  const [operation, setOperation] = useState<CheckChange['type'] | null>(null)
  const [result, setResult] = useState<ChangeResult | null>(null)
  const version = useRef(0)
  const changing = useRef(false)
  const openAttempts = useRef(new Map<string, string>())
  const endpoint = tableId ? `/api/admin/pos-table-checks?${new URLSearchParams({ location: locationId, table: tableId })}` : null
  const scope = `${selection}:${reload}:${endpoint}`
  const current = snapshot?.scope === scope ? snapshot : null

  useEffect(() => {
    if (!endpoint) return

    let active = true
    const stop = startVisiblePolling(async signal => {
      if (changing.current) return true
      const startedAt = version.current
      try {
        const response = await fetch(endpoint, { signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Table check unavailable')
        const { check } = await response.json() as { check: TableCheck | null }
        if (check !== null && (check.tableId !== tableId || check.locationId !== locationId)) {
          throw new Error('Unexpected table check scope')
        }
        if (signal.aborted || startedAt !== version.current) return false
        const open = check && !check.closedAt ? check : null
        if (open) openAttempts.current.delete(endpoint)
        setSnapshot({ scope, check: open, failed: false })
        return true
      } catch {
        if (active && !document.hidden && startedAt === version.current) {
          setSnapshot(previous => ({ scope, check: previous?.scope === scope ? previous.check : null, failed: true }))
        }
        return false
      }
    })
    return () => {
      active = false
      stop()
    }
  }, [endpoint, locationId, scope, tableId])

  function refresh() {
    version.current++
    setReload(previous => previous + 1)
  }

  async function change(command: CheckChange) {
    if (!endpoint || !current || current.failed || changing.current) return
    const check = current.check
    const { type } = command
    if (type === 'open' ? check : !check) return
    if (type === 'close' && check?.dueMinor !== 0) return
    if (type === 'transfer' && command.destinationTableId === tableId) return

    changing.current = true
    version.current++
    setOperation(type)
    setResult(null)
    try {
      let body: object
      if (type === 'open') {
        const key = openAttempts.current.get(endpoint) ?? idempotencyKeyFor(null, { type, tableId }).key
        openAttempts.current.set(endpoint, key)
        body = { type, key }
      } else if (type === 'transfer') {
        body = { type, checkId: check?.id, destinationTableId: command.destinationTableId }
      } else {
        body = { type, checkId: check?.id }
      }
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error('Table check change unavailable')
      openAttempts.current.delete(endpoint)
      if (type === 'transfer') setResult({ type: 'transferred', selection, destinationName: command.destinationName })
    } catch {
      setResult({ type: type === 'transfer' ? 'transfer-failed' : 'failed', selection })
    } finally {
      changing.current = false
      setOperation(null)
      refresh()
      if (type === 'transfer') onTransferSettled()
    }
  }

  return {
    busy: operation !== null,
    operation,
    check: current?.check ?? null,
    ready: Boolean(current && !current.failed && !operation),
    failed: Boolean(current?.failed),
    result: result?.selection === selection ? result : null,
    changing,
    refresh,
    change,
  }
}

const quietButton = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-zinc-300 px-3 text-sm font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-50'

function GuestQr({ href, copy }: { href: string; copy: Copy }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void import('qrcode').then(({ default: qr }) => {
      if (!active || !canvasRef.current) return
      return qr.toCanvas(canvasRef.current, new URL(href, window.location.origin).href, {
        width: 224, margin: 3, errorCorrectionLevel: 'M',
      })
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [href])

  return failed ? <p role="status" className="text-sm text-amber-800">{copy.guestQrFailed}</p>
    : <canvas ref={canvasRef} role="img" aria-label={copy.guestQr} className="max-w-full rounded-lg border border-zinc-200 bg-white" />
}

function GuestCheckLinks({ href, copy }: { href: string; copy: Copy }) {
  const [feedback, setFeedback] = useState<string | null>(null)
  const [showQr, setShowQr] = useState(false)

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href)
      setFeedback(copy.guestLinkCopied)
    } catch {
      setFeedback(copy.guestLinkCopyFailed)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={quietButton} onClick={() => void copyLink()}>{copy.copyGuestLink}</button>
        <button type="button" className={quietButton} aria-expanded={showQr} onClick={() => setShowQr(value => !value)}>
          {showQr ? copy.hideGuestQr : copy.showGuestQr}
        </button>
        <a href={href} target="_blank" rel="noopener noreferrer" className={quietButton}>{copy.openGuestLink}</a>
      </div>
      {feedback && <p role="status" className="text-sm text-zinc-700">{feedback}</p>}
      {showQr && <GuestQr href={href} copy={copy} />}
    </div>
  )
}

function TransferCheckForm({ destinations, disabled, hasDraft, copy, change }: {
  destinations: TransferTable[]
  disabled: boolean
  hasDraft: boolean
  copy: Copy
  change: ReturnType<typeof useWaiterTableCheck>['change']
}) {
  const [destinationId, setDestinationId] = useState('')
  const destination = destinations.find(table => table.id === destinationId)

  return (
    <form className="space-y-2" onSubmit={event => {
      event.preventDefault()
      if (!disabled && !hasDraft && destination) {
        void change({ type: 'transfer', destinationTableId: destination.id, destinationName: destination.name })
      }
    }}>
      <fieldset disabled={disabled || hasDraft} className="flex flex-wrap items-end gap-2 border-0 p-0">
        <label className="min-w-44 flex-1 text-sm font-semibold">
          {copy.transferDestination}
          <select value={destinationId} onChange={event => setDestinationId(event.target.value)}
            className="mt-1 block min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium disabled:opacity-50">
            <option value="">{copy.selectTransferDestination}</option>
            {destinations.map(table => <option key={table.id} value={table.id}>{table.name}</option>)}
          </select>
        </label>
        <button type="submit" className={quietButton} disabled={!destination}>{copy.transferSharedCheck}</button>
      </fieldset>
      {hasDraft && <p className="text-sm text-zinc-700">{copy.transferDraftOrder}</p>}
    </form>
  )
}

export function WaiterTableCheck({ slug, lang, copy, state, orderBusy, hasDraft, registerEnabled, tables }: {
  slug: string
  lang: string
  copy: Copy
  state: ReturnType<typeof useWaiterTableCheck>
  orderBusy: boolean
  hasDraft: boolean
  registerEnabled: boolean
  tables: TransferTable[]
}) {
  const { check, ready, failed, result, operation, change, refresh } = state
  const price = (minor: number, currency: string) => formatMoney(minor / 10 ** cashCurrencyDigits(currency), currency, lang)
  const guestPath = check?.token ? guestTableCheckPath(slug, check.tableId, check.locationId, check.token) : null
  const destinations = check ? tables.filter(table => table.location_id === check.locationId && table.id !== check.tableId && table.is_active !== false) : []
  const progress = operation === 'transfer' ? copy.transferringSharedCheck : operation ? copy.changingSharedCheck
    : failed ? copy.sharedCheckUnavailable : copy.checkingSharedCheck

  return (
    <section aria-label={copy.sharedCheck} className="mt-3 space-y-3 rounded-xl border border-zinc-200 bg-white p-4 text-zinc-900">
      <h3 className="text-sm font-semibold">{copy.sharedCheck}</h3>
      {!ready && <p role="status" className="text-sm text-zinc-700">{progress}</p>}
      {result?.type === 'failed' && <p role="alert" className="text-sm text-amber-800">{copy.sharedCheckActionFailed}</p>}
      {result?.type === 'transfer-failed' && <p role="alert" className="text-sm text-amber-800">{copy.sharedCheckTransferFailed}</p>}
      {result?.type === 'transferred' && <p role="status" className="text-sm text-green-800">{copy.sharedCheckTransferred(result.destinationName)}</p>}
      {failed && <button type="button" className={quietButton} onClick={refresh}>{copy.retry}</button>}
      {ready && !check && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={quietButton} disabled={orderBusy} onClick={() => void change({ type: 'open' })}>{copy.openSharedCheck}</button>
          <p className="text-sm text-zinc-700">{copy.noSharedCheck}</p>
        </div>
      )}
      {check && (
        <>
          <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {([
              [copy.checkTotal, check.totalMinor], [copy.checkPaid, check.paidMinor], [copy.checkDue, check.dueMinor],
            ] as const).map(([label, value]) => (
              <div key={label}>
                <dt className="text-zinc-600">{label}</dt>
                <dd className="font-semibold tabular-nums">{price(value, check.currency)}</dd>
              </div>
            ))}
          </dl>
          {ready && guestPath && <GuestCheckLinks key={guestPath} href={guestPath} copy={copy} />}
          {ready && (
            <div className="flex flex-wrap gap-2">
              {registerEnabled && <Link href={`/orders/register?${new URLSearchParams({ location: check.locationId, check: check.id })}`} className={quietButton}>{copy.openRegister}</Link>}
              {check.dueMinor === 0 && <button type="button" className={quietButton} disabled={orderBusy} onClick={() => void change({ type: 'close' })}>{copy.closeSharedCheck}</button>}
            </div>
          )}
          {ready && destinations.length > 0 && <TransferCheckForm key={check.id} destinations={destinations} disabled={orderBusy} hasDraft={hasDraft} copy={copy} change={change} />}
        </>
      )}
    </section>
  )
}
