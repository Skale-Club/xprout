'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { formatRegisterAmount, REGISTER_COPY, type RegisterLocale } from './register-copy'
import { TERMINAL_COPY } from './terminal-copy'

const STATES = ['reserved', 'starting', 'reader', 'declined', 'paid', 'canceled'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECONDARY = 'min-h-12 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-sm font-bold text-zinc-900 hover:border-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'
const PRIMARY = 'min-h-12 rounded-xl bg-zinc-950 px-4 py-2 text-sm font-bold text-white hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'

type TerminalAttempt = {
  orderId: string
  amountMinor: number
  state: (typeof STATES)[number]
  generation: number
  confirmedAt: string | null
  submitted: boolean
}
type TerminalAction = 'start' | 'refresh' | 'retry' | 'cancel'
type TerminalCommand = { orderId: string; action: TerminalAction; generation: number }
type TerminalSnapshot = { attempts: TerminalAttempt[]; warning?: string }

function isAttempt(value: unknown): value is TerminalAttempt {
  if (!value || typeof value !== 'object') return false
  const { orderId, amountMinor, state, generation, confirmedAt, submitted } = value as Partial<TerminalAttempt>
  return typeof orderId === 'string' && UUID.test(orderId)
    && typeof amountMinor === 'number' && Number.isSafeInteger(amountMinor) && amountMinor > 0
    && state !== undefined && STATES.includes(state)
    && typeof generation === 'number' && Number.isSafeInteger(generation) && generation >= 0
    && typeof submitted === 'boolean'
    && (state === 'paid' ? typeof confirmedAt === 'string' && Number.isFinite(Date.parse(confirmedAt)) : confirmedAt === null)
}

export function readTerminalSnapshot(value: unknown): TerminalSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const { attempts, warning } = value as { attempts?: unknown; warning?: unknown }
  if (!Array.isArray(attempts) || !attempts.every(isAttempt)) return null
  if (new Set(attempts.map(attempt => attempt.orderId)).size !== attempts.length) return null
  return { attempts, warning: typeof warning === 'string' ? warning : undefined }
}

export function terminalActions({ state, submitted }: Pick<TerminalAttempt, 'state' | 'submitted'>): Array<{ action: TerminalAction; label: TerminalAction | 'resume' }> {
  switch (state) {
    case 'reserved': return [{ action: 'start', label: 'start' }, { action: 'cancel', label: 'cancel' }]
    case 'starting': return [{ action: 'start', label: 'resume' }, { action: 'refresh', label: 'refresh' }]
    case 'reader': return submitted
      ? [{ action: 'refresh', label: 'refresh' }]
      : [{ action: 'refresh', label: 'refresh' }, { action: 'start', label: 'resume' }]
    case 'declined': return [{ action: 'retry', label: 'retry' }, { action: 'refresh', label: 'refresh' }]
    default: return []
  }
}

function attemptStatus(attempt: TerminalAttempt, copy: typeof TERMINAL_COPY[RegisterLocale]) {
  if (attempt.state === 'reserved') return copy.ready
  if (attempt.state === 'reader' && !attempt.submitted) return copy.handoff
  return copy[attempt.state]
}

export default function TerminalRegister({ locationId, initialOrderId, locale }: {
  locationId: string
  initialOrderId?: string
  locale: RegisterLocale
}) {
  const copy = TERMINAL_COPY[locale]
  const [snapshot, setSnapshot] = useState<TerminalSnapshot | null>(null)
  const [working, setWorking] = useState(true)
  const [error, setError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const requestRef = useRef<AbortController | null>(null)
  const params = new URLSearchParams({ location: locationId })
  if (initialOrderId) params.set('order', initialOrderId)
  const endpoint = `/api/admin/pos-terminal?${params}`

  const request = useCallback(async (command?: TerminalCommand) => {
    if (requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    const timeout = setTimeout(() => controller.abort(), 25_000)
    setWorking(true)
    setAnnouncement('')
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        signal: controller.signal,
        ...(command && {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        }),
      })
      const fresh = response.ok ? readTerminalSnapshot(await response.json()) : null
      if (!fresh) throw new Error()
      if (requestRef.current !== controller) return
      setSnapshot(fresh)
      setError('')
      const updated = command && fresh.attempts.find(attempt => attempt.orderId === command.orderId)
      if (updated) setAnnouncement(attemptStatus(updated, copy))
    } catch {
      if (requestRef.current === controller) setError(command ? copy.uncertain : copy.unavailable)
    } finally {
      clearTimeout(timeout)
      if (requestRef.current === controller) {
        requestRef.current = null
        setWorking(false)
      }
    }
  }, [copy, endpoint])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) void request()
    })
    return () => {
      active = false
      requestRef.current?.abort()
      requestRef.current = null
    }
  }, [request])

  function perform(attempt: TerminalAttempt, action: TerminalAction) {
    if (working || requestRef.current || error) return
    if (action === 'cancel' && !window.confirm(copy.confirmCancel)) return
    void request({ orderId: attempt.orderId, generation: attempt.generation, action })
  }

  const warning = snapshot?.warning
  const warningText = warning && Object.hasOwn(copy.warning, warning)
    ? copy.warning[warning as keyof typeof copy.warning] : copy.warning.fallback
  const focusOrder = initialOrderId?.toLowerCase()

  return (
    <section aria-label={copy.title} className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-zinc-950">{copy.title}</h2>
          <p className="mt-1 text-sm text-zinc-600">{copy.kitchen}</p>
        </div>
        <button type="button" className={SECONDARY} disabled={working} onClick={() => void request()}>{copy.reload}</button>
      </header>
      <p role="status" className={working ? 'text-sm text-zinc-600' : 'sr-only'}>{working ? copy.loading : announcement}</p>
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">{error}</p>}
      {!error && warning && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{warningText}</p>}
      {snapshot?.attempts.length === 0 && <p className="text-sm text-zinc-600">{copy.empty}</p>}
      {!!snapshot?.attempts.length && (
        <ul className="grid gap-2">
          {snapshot.attempts.map(attempt => {
            const order = `${REGISTER_COPY[locale].order} #${attempt.orderId.slice(0, 8).toUpperCase()}`
            return (
              <li key={attempt.orderId} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 ${
                attempt.orderId.toLowerCase() === focusOrder ? 'border-zinc-500 bg-zinc-50' : 'border-zinc-200'
              }`}>
                <div>
                  <h3 className="text-sm font-bold text-zinc-950">{order} · {formatRegisterAmount(attempt.amountMinor, 'USD', locale)}</h3>
                  <p className={`mt-1 text-sm ${attempt.state === 'paid' ? 'font-semibold text-emerald-800' : 'text-zinc-600'}`}>
                    {attemptStatus(attempt, copy)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {terminalActions(attempt).map(({ action, label }, index) => (
                    <button key={action} type="button" disabled={working || Boolean(error)} aria-label={`${copy[label]} · ${order}`}
                      className={index === 0 ? PRIMARY : SECONDARY} onClick={() => perform(attempt, action)}>{copy[label]}</button>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
