'use client'

import { useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import PlatformSignature from '@/components/branding/PlatformSignature'
import { usePublicLocale } from '@/components/marketing/PublicLocale'
import { completePlayReviewLogin } from '@/lib/auth/browser-owned-login'
import { fetchPlayReviewProof } from '@/lib/auth/play-review-browser'
import { playReviewCopy, playReviewGuestCopy } from './copy'

export default function PlayReviewForm({ guestAvailable = false }: { guestAvailable?: boolean }) {
  const { locale, href } = usePublicLocale()
  const copy = playReviewCopy[locale]
  const submitted = useRef(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitted.current) return
    submitted.current = true
    setPending(true)
    setFailed(false)
    const form = event.currentTarget
    const data = new FormData(form)
    const email = String(data.get('email') ?? '').trim()
    const password = String(data.get('password') ?? '')
    try {
      const token = await fetchPlayReviewProof(email, password)
      form.reset()
      window.location.assign(await completePlayReviewLogin(token))
    } catch {
      setFailed(true)
      submitted.current = false
      setPending(false)
    }
  }

  const input = 'w-full rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-platform-ivory outline-none focus-visible:ring-2 focus-visible:ring-primary'
  return <main className="platform-dark grid min-h-screen place-items-center bg-zinc-950 px-5 py-10 text-platform-ivory">
    <section aria-labelledby="play-review-title" className="w-full max-w-md rounded-3xl border border-white/10 bg-zinc-900 p-6 sm:p-8">
      <PlatformSignature tone="ivory" className="mb-6" />
      <h1 id="play-review-title" className="text-2xl font-bold tracking-tight">{copy.title}</h1>
      <p className="mt-2 text-sm leading-6 text-zinc-300">{copy.description}</p>
      <form onSubmit={submit} aria-busy={pending} className="mt-6 space-y-4">
        <label className="block space-y-2 text-sm">
          <span>{copy.email}</span>
          <input className={input} name="email" type="email" autoComplete="username" autoCapitalize="none" maxLength={254} required />
        </label>
        <label className="block space-y-2 text-sm">
          <span>{copy.password}</span>
          <input className={input} name="password" type="password" autoComplete="current-password" maxLength={256} required />
        </label>
        {failed ? <p role="alert" className="text-sm text-red-300">{copy.failed}</p> : null}
        <button type="submit" className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-60" disabled={pending}>
          {pending ? copy.pending : copy.submit}
        </button>
      </form>
      {guestAvailable && <Link href={href('/auth/play-review/guest')} className="mt-6 block text-sm font-semibold text-zinc-300 underline underline-offset-4">
        {playReviewGuestCopy[locale].title}
      </Link>}
      <Link href={href('/auth/login')} className="mt-6 inline-block text-sm font-semibold text-zinc-300 underline underline-offset-4">{copy.back}</Link>
    </section>
  </main>
}
