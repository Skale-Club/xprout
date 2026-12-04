'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { BellRing, Check, Footprints, Receipt } from 'lucide-react'
import { startVisiblePolling } from '@/lib/visible-polling'
import { activeCalls, CALL_REASON_LABELS, waitingFor, type WaiterCall } from '@/lib/waiter-calls'

// A call is "new" for each tap: id + when it was last called + status.
const keyOf = (c: WaiterCall) => `${c.id}:${c.last_called_at ?? c.created_at}:${c.status}`
const WAIT_TIME_PT = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto', style: 'short' })

const CALL_COPY = {
  'en-US': {
    panel: 'Tables calling',
    count: (count: number) => count === 1 ? '1 table is calling' : `${count} tables are calling`,
    reasons: CALL_REASON_LABELS,
    waiting: waitingFor,
    acknowledge: 'On my way', acknowledged: 'On the way', done: 'Done',
  },
  'pt-BR': {
    panel: 'Chamados das mesas',
    count: (count: number) => count === 1 ? '1 mesa está chamando' : `${count} mesas estão chamando`,
    reasons: { waiter: 'Chamou o garçom', bill: 'Pediu a conta' },
    waiting: (createdAt: string, now: number) => WAIT_TIME_PT.format(-Math.max(0, Math.floor((now - new Date(createdAt).getTime()) / 60_000)), 'minute'),
    acknowledge: 'A caminho', acknowledged: 'A caminho', done: 'Concluir',
  },
}

/**
 * Live list of tables calling a waiter or asking for the bill (waiter app and
 * orders screen). New calls beep and vibrate; staff mark "On my way" / "Done".
 * Authenticated API polling; tenant and plan access stay on the server.
 */
export default function WaiterCallsPanel({ tenantId, compact = false, locale = 'en-US' }: { tenantId: string; compact?: boolean; locale?: keyof typeof CALL_COPY }) {
  const copy = CALL_COPY[locale]
  const [calls, setCalls] = useState<WaiterCall[]>([])
  const [now, setNow] = useState(() => Date.now())
  const seen = useRef<Set<string>>(new Set())
  const ready = useRef(false)

  const alert = useCallback(() => {
    try {
      navigator.vibrate?.([200, 100, 200])
      const ctx = new AudioContext()
      for (const [i, freq] of [988, 1319].entries()) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.frequency.value = freq
        const t = ctx.currentTime + i * 0.18
        gain.gain.setValueAtTime(0.25, t)
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15)
        osc.start(t)
        osc.stop(t + 0.15)
      }
    } catch { /* no audio until the page has been touched */ }
  }, [])

  const apply = useCallback((next: WaiterCall[]) => {
    const fresh = next.some(c => c.status === 'open' && !seen.current.has(keyOf(c)))
    for (const c of next) seen.current.add(keyOf(c))
    if (fresh && ready.current) alert()
    ready.current = true
    setCalls(activeCalls(next))
  }, [alert])

  const load = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch('/api/admin/waiter-calls', { signal, cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return false
    const data = await res.json() as { calls: WaiterCall[] }
    if (signal?.aborted) return false
    apply(data.calls)
    return true
  }, [apply])

  useEffect(() => {
    seen.current.clear()
    ready.current = false
    const stop = startVisiblePolling(load)
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      stop()
      clearInterval(tick)
    }
  }, [tenantId, load])

  async function update(call: WaiterCall, status: 'acknowledged' | 'done') {
    setCalls(prev => activeCalls(prev.map(c => (c.id === call.id ? { ...c, status } : c))))
    const res = await fetch(`/api/admin/waiter-calls/${call.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch(() => null)
    if (!res?.ok) void load()
  }

  if (!calls.length) return null

  return (
    <section aria-label={copy.panel} className={`rounded-2xl border-2 border-amber-300 bg-amber-50 ${compact ? 'p-3' : 'p-4'} space-y-2`}>
      <p className="flex items-center gap-2 text-sm font-bold text-amber-900">
        <BellRing className="size-4 animate-pulse" />
        {copy.count(calls.length)}
      </p>
      <ul className="space-y-2">
        {calls.map(call => (
          <li key={call.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2 shadow-sm">
            {call.reason === 'bill' ? <Receipt className="size-4 text-amber-700" /> : <BellRing className="size-4 text-amber-700" />}
            <span className="font-bold text-zinc-900">{call.table_name}</span>
            <span className="text-sm text-zinc-600">{copy.reasons[call.reason]}</span>
            <span className="text-xs text-zinc-400">· {copy.waiting(call.created_at, now)}</span>
            <span className="ml-auto flex gap-2">
              {call.status === 'open' ? (
                <button type="button" onClick={() => void update(call, 'acknowledged')} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-bold text-white">
                  <Footprints className="size-3.5" />{copy.acknowledge}
                </button>
              ) : (
                <span className="inline-flex min-h-9 items-center px-2 text-xs font-semibold text-emerald-700">{copy.acknowledged}</span>
              )}
              <button type="button" onClick={() => void update(call, 'done')} aria-label={`${copy.done}: ${call.table_name}`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-bold text-zinc-700">
                <Check className="size-3.5" />{copy.done}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
