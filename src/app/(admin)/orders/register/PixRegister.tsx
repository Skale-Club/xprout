'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { PIX_COPY } from './pix-copy'
import { formatRegisterAmount, REGISTER_COPY, type RegisterLocale } from './register-copy'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SIMULATED_PAYLOAD = /^XPROUT-PIX-TEST:pxs_[0-9a-f]{32}$/
const STATES = ['reserved', 'creating', 'pending', 'paid', 'expired', 'canceled'] as const
const QR_EDGE = 240
const QUIET_ZONE = 4
const PRIMARY = 'min-h-12 rounded-xl bg-zinc-950 px-4 py-2 text-sm font-bold text-white hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'
const SECONDARY = 'min-h-12 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-sm font-bold text-zinc-900 hover:border-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50'

type PixAttempt = {
  orderId: string
  amountMinor: number
  state: (typeof STATES)[number]
  payload: string | null
  expiresAt: string | null
  confirmedAt: string | null
}
type PixAction = 'start' | 'refresh' | 'cancel'
type PixCommand = { orderId: string; action: PixAction }
type PixWarning = 'provider_pending' | 'reconciliation_required'
type PixSnapshot = { attempts: PixAttempt[]; warning?: PixWarning }

function validTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isPixAttempt(value: unknown): value is PixAttempt {
  if (!value || typeof value !== 'object') return false
  const { orderId, amountMinor, state, payload, expiresAt, confirmedAt } = value as Partial<PixAttempt>
  const hasPayload = typeof payload === 'string' && SIMULATED_PAYLOAD.test(payload)
  if (typeof orderId !== 'string' || !UUID.test(orderId) || typeof amountMinor !== 'number'
    || !Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > 99_999_999
    || state === undefined || !STATES.includes(state)) return false
  if (state === 'pending') return hasPayload && validTimestamp(expiresAt) && confirmedAt === null
  if (!(payload === null || hasPayload) || !(expiresAt === null || validTimestamp(expiresAt))) return false
  return state === 'paid' ? validTimestamp(confirmedAt) : confirmedAt === null
}

export function readPixSnapshot(value: unknown): PixSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const { attempts, warning } = value as { attempts?: unknown; warning?: unknown }
  if (!Array.isArray(attempts) || attempts.length > 100 || !attempts.every(isPixAttempt)) return null
  if (new Set(attempts.map(attempt => attempt.orderId.toLowerCase())).size !== attempts.length) return null
  return { attempts, warning: warning === 'provider_pending' || warning === 'reconciliation_required' ? warning : undefined }
}

export function pixActions(state: PixAttempt['state']): { action: PixAction; label: PixAction | 'resume' }[] {
  switch (state) {
    case 'reserved': return [{ action: 'start', label: 'start' }, { action: 'cancel', label: 'cancel' }]
    case 'creating': return [{ action: 'start', label: 'resume' }, { action: 'refresh', label: 'refresh' }]
    case 'pending': return [{ action: 'refresh', label: 'refresh' }]
    default: return []
  }
}

function PixCode({ payload, expiresAt, locale }: { payload: string; expiresAt: string; locale: RegisterLocale }) {
  const copy = PIX_COPY[locale]
  const canvas = useRef<HTMLCanvasElement>(null)
  const code = useRef<HTMLInputElement>(null)
  const [qrUnavailable, setQrUnavailable] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const [pastDisplayDeadline, setPastDisplayDeadline] = useState(() => Date.parse(expiresAt) <= Date.now())

  useEffect(() => {
    const remaining = Date.parse(expiresAt) - Date.now()
    const timer = window.setTimeout(() => setPastDisplayDeadline(true), Math.max(0, Math.min(remaining, 2_147_483_647)))
    return () => window.clearTimeout(timer)
  }, [expiresAt])

  useEffect(() => {
    let active = true
    if (pastDisplayDeadline) return
    void import('qrcode').then(({ default: qr }) => {
      if (!active) return
      const context = canvas.current?.getContext('2d')
      if (!context) throw new Error('Canvas unavailable')
      const { modules } = qr.create(payload, { errorCorrectionLevel: 'M' })
      const cell = Math.floor(QR_EDGE / (modules.size + 2 * QUIET_ZONE))
      const offset = Math.floor((QR_EDGE - modules.size * cell) / 2)

      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, QR_EDGE, QR_EDGE)
      context.fillStyle = '#000000'
      for (let row = 0; row < modules.size; row++) {
        for (let column = 0; column < modules.size; column++) {
          if (modules.get(row, column)) context.fillRect(offset + column * cell, offset + row * cell, cell, cell)
        }
      }
    }).catch(() => {
      if (active) setQrUnavailable(true)
    })
    return () => { active = false }
  }, [payload, pastDisplayDeadline])

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(payload)
      setCopyStatus(copy.copied)
    } catch {
      code.current?.focus()
      code.current?.select()
      setCopyStatus(copy.copyUnavailable)
    }
  }

  const expires = new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(expiresAt))

  if (pastDisplayDeadline) return <p role="status" className="mt-3 rounded-xl border border-zinc-200 p-4 text-sm text-zinc-700">
    {copy.checkAfterDeadline}
  </p>

  return (
    <div className="mt-3 grid gap-4 rounded-xl border border-zinc-200 bg-white p-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
      {qrUnavailable
        ? <p role="status" className="text-sm text-red-900">{copy.qrUnavailable}</p>
        : <canvas ref={canvas} role="img" aria-label={copy.qr} width={QR_EDGE} height={QR_EDGE}
            className="h-auto max-w-full rounded-lg border border-zinc-200 [image-rendering:pixelated]" />}
      <div className="min-w-0 space-y-2">
        <p className="text-sm font-medium text-zinc-700">{copy.expires} <time className="font-bold" dateTime={expiresAt}>{expires}</time></p>
        <label className="block space-y-1 text-sm font-medium text-zinc-700">
          {copy.paymentCode}
          <input ref={code} type="text" readOnly value={payload}
            className="min-h-12 w-full rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 font-mono text-sm text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
        </label>
        <button type="button" className={SECONDARY} onClick={() => void copyCode()}>{copy.copy}</button>
        <p role="status" className="text-sm text-zinc-700">{copyStatus}</p>
      </div>
    </div>
  )
}

export default function PixRegister({ locationId, initialOrderId, locale }: {
  locationId: string
  initialOrderId?: string
  locale: RegisterLocale
}) {
  const copy = PIX_COPY[locale]
  const focusOrder = initialOrderId?.toLowerCase()
  const params = new URLSearchParams({ location: locationId })
  if (focusOrder) params.set('order', focusOrder)
  const endpoint = `/api/admin/pos-pix?${params}`
  const [snapshot, setSnapshot] = useState<PixSnapshot | null>(null)
  const [expanded, setExpanded] = useState<string | undefined>(focusOrder)
  const [working, setWorking] = useState(true)
  const [error, setError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const requestRef = useRef<AbortController | null>(null)

  const request = useCallback(async (command?: PixCommand) => {
    if (requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    const timeout = setTimeout(() => controller.abort(), 20_000)
    setWorking(true)
    setAnnouncement('')
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        signal: controller.signal,
        ...(command && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }),
      })
      const updated = response.ok ? readPixSnapshot(await response.json()) : null
      if (!updated) throw new Error('Invalid Pix snapshot')
      if (requestRef.current !== controller) return
      setSnapshot(updated)
      setError('')
      const attempt = command && updated.attempts.find(row => row.orderId === command.orderId)
      if (attempt) setAnnouncement(copy[attempt.state])
      setExpanded(current => {
        const open = command?.action === 'start' && attempt?.state === 'pending' ? attempt.orderId : current
        return updated.attempts.some(row => row.orderId === open && row.state === 'pending') ? open : undefined
      })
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
    void Promise.resolve().then(() => { if (active) void request() })
    return () => {
      active = false
      requestRef.current?.abort()
      requestRef.current = null
    }
  }, [request])

  function perform(orderId: string, action: PixAction) {
    if (working || requestRef.current || error) return
    if (action === 'cancel' && !window.confirm(copy.confirmCancel)) return
    void request({ orderId, action })
  }

  const warning = snapshot?.warning
  return (
    <section aria-label={copy.title} className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-zinc-950">{copy.title}</h2>
          <p className="mt-1 text-sm text-zinc-600">{copy.simulation}</p>
        </div>
        <button type="button" className={SECONDARY} disabled={working} onClick={() => void request()}>{copy.reload}</button>
      </header>
      <p role="status" className={working ? 'text-sm text-zinc-600' : 'sr-only'}>{working ? copy.loading : announcement}</p>
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-900">{error}</p>}
      {!error && warning && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{copy.warning[warning]}</p>}
      {snapshot?.attempts.length === 0 && <p className="text-sm text-zinc-600">{copy.empty}</p>}
      {!!snapshot?.attempts.length && (
        <ul className="grid gap-2">
          {snapshot.attempts.map(attempt => {
            const order = `${REGISTER_COPY[locale].order} #${attempt.orderId.slice(0, 8).toUpperCase()}`
            const isExpanded = !error && !warning && attempt.state === 'pending' && expanded === attempt.orderId
            return (
              <li key={attempt.orderId} className={`rounded-xl border p-3 ${
                attempt.orderId.toLowerCase() === focusOrder ? 'border-zinc-500 bg-zinc-50' : 'border-zinc-200'
              }`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-zinc-950">{order} · {formatRegisterAmount(attempt.amountMinor, 'BRL', locale)}</h3>
                    <p className={`mt-1 text-sm ${attempt.state === 'paid' ? 'font-semibold text-emerald-800' : 'text-zinc-600'}`}>
                      {copy[attempt.state]}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {attempt.state === 'pending' && (
                      <button type="button" className={SECONDARY} disabled={Boolean(error || warning)} aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? copy.hideQr : copy.showQr} · ${order}`}
                        onClick={() => setExpanded(current => current === attempt.orderId ? undefined : attempt.orderId)}>
                        {isExpanded ? copy.hideQr : copy.showQr}
                      </button>
                    )}
                    {pixActions(attempt.state).map(({ action, label }, index) => (
                      <button key={action} type="button" disabled={working || Boolean(error)} aria-label={`${copy[label]} · ${order}`}
                        className={index === 0 && action === 'start' ? PRIMARY : SECONDARY} onClick={() => perform(attempt.orderId, action)}>
                        {copy[label]}
                      </button>
                    ))}
                  </div>
                </div>
                {isExpanded && attempt.payload && attempt.expiresAt && (
                  <PixCode key={attempt.payload} payload={attempt.payload} expiresAt={attempt.expiresAt} locale={locale} />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
