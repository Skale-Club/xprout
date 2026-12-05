'use client'

import { useEffect, useRef, useState } from 'react'
import { startVisiblePolling } from '@/lib/visible-polling'
import { browserStorage, readStored, removeStored, writeStored } from './menu-session'

const TOKEN = /^[A-Za-z0-9_-]{32}$/
const INVITE_TTL_MS = 24 * 60 * 60 * 1000
const FRAGMENT = 'table-check'

export type GuestCheckBalance = { currency: string; dueMinor: number; paidMinor: number; totalMinor: number }
type Invite = { key: string; token: string; balance: GuestCheckBalance | null; expired: boolean }
type PendingRound = { token: string; attemptKey: string; cartDigest?: string | null }

export function inviteInFragment(fragment: string): string | null {
  const token = new URLSearchParams(fragment.slice(1)).get(FRAGMENT)
  return token && TOKEN.test(token) ? token : null
}

export async function digestCheckoutCart(cart: { cartKey: string; quantity: number; unitPrice: number }[]) {
  if (!globalThis.crypto?.subtle) return null
  const lines = cart.map(({ cartKey, quantity, unitPrice }) => [cartKey, quantity, unitPrice])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(lines)))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function useTableCheckInvite(tenantId: string, tableId?: string) {
  const key = tableId ? `xprout:table-check:${tenantId}:${tableId}` : null
  const [invite, setInvite] = useState<Invite | null>(null)
  const lastInvite = useRef<{ key: string; token: string } | null>(null)
  const [revision, setRevision] = useState(0)
  const pendingKey = key ? `${key}:pending` : null
  const current = invite?.key === key ? invite : null

  useEffect(() => {
    if (!key) return
    const onHashChange = () => {
      if (inviteInFragment(window.location.hash)) setRevision(value => value + 1)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [key])

  useEffect(() => {
    if (!key || !tableId) return
    const session = browserStorage('session')
    const fragment = window.location.hash
    const incoming = inviteInFragment(fragment)
    if (incoming) {
      writeStored(session, key, incoming, Date.now())
      // Fragments stay on the device. Remove this one from the current address
      // after saving the invitation, so canonical/share URLs never carry it.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    }
    const stored = readStored<string>(session, key, Date.now(), INVITE_TTL_MS)
    const remembered = lastInvite.current?.key === key ? lastInvite.current.token : null
    const token = incoming ?? (stored && TOKEN.test(stored) ? stored : null) ?? remembered
    if (!token) return
    lastInvite.current = { key, token }
    let active = true
    const timer = setTimeout(() => {
      if (active) setInvite(previous => previous?.key === key && previous.token === token
        ? previous : { key, token, balance: null, expired: false })
    })
    const stop = startVisiblePolling(async signal => {
      const response = await fetch('/api/public/pos-table-check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', signal,
        body: JSON.stringify({ tenantId, tableId, token }),
      })
      if (!active || signal.aborted) return false
      if (response.status === 404) {
        setInvite({ key, token, balance: null, expired: true })
        return true
      }
      if (!response.ok) return false
      const balance = await response.json() as GuestCheckBalance
      if (!active || signal.aborted) return false
      setInvite({ key, token, balance, expired: false })
      return true
    }, document, 15_000)
    return () => {
      active = false
      clearTimeout(timer)
      stop()
    }
  }, [key, tenantId, tableId, revision])

  return {
    invite: current,
    pendingAttempt(): PendingRound | null {
      return pendingKey ? readStored<PendingRound>(browserStorage('session'), pendingKey, Date.now(), INVITE_TTL_MS) : null
    },
    rememberAttempt(token: string, attemptKey: string, cartDigest: string | null) {
      if (pendingKey) writeStored(browserStorage('session'), pendingKey, { token, attemptKey, cartDigest }, Date.now())
    },
    clearAttempt() {
      if (pendingKey) removeStored(browserStorage('session'), pendingKey)
    },
    async findAttempt(attempt: PendingRound): Promise<{ id: string; total: number } | null> {
      const response = await fetch('/api/public/pos-table-check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ tenantId, tableId, token: attempt.token, attemptKey: attempt.attemptKey }), signal: AbortSignal.timeout(12_000),
      })
      if (!response.ok) throw new Error('Previous order could not be verified')
      return (await response.json()).order
    },
    tokenForSubmit() {
      if (!key) return null
      const stored = readStored<string>(browserStorage('session'), key, Date.now(), INVITE_TTL_MS)
      return inviteInFragment(window.location.hash) ?? current?.token ?? (stored && TOKEN.test(stored) ? stored : null)
    },
    refresh() { setRevision(value => value + 1) },
    leave() {
      if (key) removeStored(browserStorage('session'), key)
      lastInvite.current = null
      setInvite(null)
      setRevision(value => value + 1)
    },
  }
}
