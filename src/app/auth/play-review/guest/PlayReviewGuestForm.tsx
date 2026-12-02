'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import PlatformSignature from '@/components/branding/PlatformSignature'
import { usePublicLocale } from '@/components/marketing/PublicLocale'
import { completePlayReviewGuestLogin } from '@/lib/auth/browser-owned-login'
import { startPlayReviewGuestProof } from '@/lib/auth/play-review-browser'
import { playReviewCopy, playReviewGuestCopy } from '../copy'

export default function PlayReviewGuestForm() {
  const { locale, href } = usePublicLocale()
  const copy = playReviewGuestCopy[locale]
  const attempt = useRef<Awaited<ReturnType<typeof startPlayReviewGuestProof>> | null>(null)
  const busy = useRef(false)
  const [awaitingCode, setAwaitingCode] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => () => { void attempt.current?.cancel() }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setPending(true)
    setFailed(false)
    const form = event.currentTarget
    const values = new FormData(form)
    try {
      if (attempt.current) {
        const token = await attempt.current.confirm(String(values.get('code') ?? ''))
        attempt.current = null
        setAwaitingCode(false)
        form.reset()
        await completePlayReviewGuestLogin(token)
        window.location.assign('/xprout-play-review')
      } else {
        const phone = String(values.get('phone') ?? '').trim().replace(/[ ()-]/g, '')
        attempt.current = await startPlayReviewGuestProof(phone)
        form.reset()
        setAwaitingCode(true)
      }
    } catch {
      setFailed(true)
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  async function restart() {
    if (busy.current) return
    busy.current = true
    setPending(true)
    await attempt.current?.cancel()
    attempt.current = null
    setAwaitingCode(false)
    setFailed(false)
    busy.current = false
    setPending(false)
  }

  const input = 'w-full rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-platform-ivory outline-none focus-visible:ring-2 focus-visible:ring-primary'
  return <main className="platform-dark grid min-h-screen place-items-center bg-zinc-950 px-5 py-10 text-platform-ivory">
    <section aria-labelledby="play-review-guest-title" className="w-full max-w-md rounded-3xl border border-white/10 bg-zinc-900 p-6 sm:p-8">
      <PlatformSignature tone="ivory" className="mb-6" />
      <h1 id="play-review-guest-title" className="text-2xl font-bold tracking-tight">{copy.title}</h1>
      <p className="mt-2 text-sm leading-6 text-zinc-300">{awaitingCode ? copy.codeHelp : copy.description}</p>
      <form onSubmit={submit} aria-busy={pending} className="mt-6 space-y-4">
        {awaitingCode ? <label className="block space-y-2 text-sm">
          <span>{copy.code}</span>
          <input key="code" className={input} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
        </label> : <label className="block space-y-2 text-sm">
          <span>{copy.phone}</span>
          <input key="phone" className={input} name="phone" type="tel" autoComplete="off" maxLength={28} required />
        </label>}
        {failed ? <p role="alert" className="text-sm text-red-300">{copy.failed}</p> : null}
        <button type="submit" className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-60" disabled={pending}>
          {pending ? copy.pending : awaitingCode ? copy.submit : copy.next}
        </button>
        {awaitingCode && <button type="button" disabled={pending} onClick={() => void restart()} className="text-sm font-semibold underline underline-offset-4">{copy.restart}</button>}
      </form>
      <Link href={href('/auth/play-review')} className="mt-6 inline-block text-sm font-semibold text-zinc-300 underline underline-offset-4">{playReviewCopy[locale].title}</Link>
    </section>
  </main>
}
