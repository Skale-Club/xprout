'use client'

import { useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { publicLocale } from '@/lib/marketing/public-locale'

const copy = {
  en: {
    merchant: 'Report restaurant', menu: 'Report menu', assistant: 'Report answer', reason: 'Reason',
    harmful: 'Harmful content', misleading: 'Misleading content', other: 'Other concern',
    send: 'Send report', sent: 'Report received.', error: 'Could not send the report. Try again.',
    hide: 'Hide this restaurant', hidden: 'This restaurant is hidden in this browser.', show: 'Show restaurant',
  },
  pt: {
    merchant: 'Denunciar restaurante', menu: 'Denunciar cardápio', assistant: 'Denunciar resposta', reason: 'Motivo',
    harmful: 'Conteúdo nocivo', misleading: 'Conteúdo enganoso', other: 'Outro problema',
    send: 'Enviar denúncia', sent: 'Denúncia recebida.', error: 'Não foi possível enviar. Tente novamente.',
    hide: 'Ocultar este restaurante', hidden: 'Este restaurante está oculto neste navegador.', show: 'Mostrar restaurante',
  },
  es: {
    merchant: 'Denunciar restaurante', menu: 'Denunciar menú', assistant: 'Denunciar respuesta', reason: 'Motivo',
    harmful: 'Contenido perjudicial', misleading: 'Contenido engañoso', other: 'Otro problema',
    send: 'Enviar denuncia', sent: 'Denuncia recibida.', error: 'No pudimos enviarla. Inténtalo de nuevo.',
    hide: 'Ocultar este restaurante', hidden: 'Este restaurante está oculto en este navegador.', show: 'Mostrar restaurante',
  },
}

type ReportTarget =
  | { kind: 'merchant'; target?: never }
  | { kind: 'menu' | 'assistant'; target: string }

export function ReportContent({ kind, target, tenantSlug, language }: ReportTarget & { tenantSlug: string; language?: string }) {
  const text = copy[publicLocale(language) ?? 'en']
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (status === 'sending' || status === 'sent') return
    const reason = new FormData(event.currentTarget).get('reason')
    setStatus('sending')
    try {
      const response = await fetch('/api/public/content-reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, target, tenantSlug, reason }),
      })
      if (!response.ok) throw new Error('Report unavailable')
      setStatus('sent')
    } catch { setStatus('error') }
  }

  return <details className="max-w-full text-sm text-zinc-700">
    <summary className="flex min-h-10 cursor-pointer list-none items-center underline decoration-zinc-400 underline-offset-4">
      {text[kind]}
    </summary>
    {status === 'sent' ? <p role="status">{text.sent}</p> : <form className="my-2 flex flex-wrap items-end gap-2" onSubmit={submit}>
      <label className="grid gap-1">
        {text.reason}
        <select name="reason" className="min-h-10 rounded-md border border-zinc-300 bg-white px-2">
          <option value="harmful">{text.harmful}</option>
          <option value="misleading">{text.misleading}</option>
          <option value="other">{text.other}</option>
        </select>
      </label>
      <button type="submit" className="min-h-10 rounded-md border border-zinc-300 bg-white px-3 disabled:opacity-50" disabled={status === 'sending'}>{text.send}</button>
      {status === 'error' && <p role="status" className="w-full text-red-700">{text.error}</p>}
    </form>}
  </details>
}

const hideEvent = 'xprout:merchant-visibility'
const temporaryHidden = new Set<string>()
const storageKey = (id: string) => `xprout:merchant-hidden:${id}`

function subscribe(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(hideEvent, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(hideEvent, listener)
  }
}

function isHidden(id: string) {
  try { return localStorage.getItem(storageKey(id)) === '1' }
  catch { return temporaryHidden.has(id) }
}

function setHidden(id: string, hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(storageKey(id), '1')
    else localStorage.removeItem(storageKey(id))
  } catch {
    if (hidden) temporaryHidden.add(id)
    else temporaryHidden.delete(id)
  }
  window.dispatchEvent(new Event(hideEvent))
}

export function HideMerchant({ id, language }: { id: string; language?: string }) {
  const text = copy[publicLocale(language) ?? 'en']
  return <button type="button" className="min-h-10 text-sm text-zinc-700 underline decoration-zinc-400 underline-offset-4" onClick={() => setHidden(id, true)}>
    {text.hide}
  </button>
}

export function MerchantVisibilityGate({ id, language, children }: { id: string; language?: string; children: ReactNode }) {
  const hidden = useSyncExternalStore(subscribe, () => isHidden(id), () => false)
  const text = copy[publicLocale(language) ?? 'en']
  if (!hidden) return children
  return <main className="grid min-h-dvh place-content-center gap-4 px-6 text-center text-zinc-800">
    <p role="status">{text.hidden}</p>
    <button type="button" className="min-h-11 rounded-lg border border-zinc-300 bg-white px-4" onClick={() => setHidden(id, false)}>{text.show}</button>
  </main>
}
