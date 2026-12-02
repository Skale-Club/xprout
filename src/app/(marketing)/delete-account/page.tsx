import Link from 'next/link'
import { redirect } from 'next/navigation'
import { BRAND_URL, isPlatformHost } from '@/lib/brand'
import { getOwnedPrincipal } from '@/lib/auth/owned-principal-runtime'
import { getMarketingChrome } from '@/lib/marketing/marketing-chrome'
import { publicAlternates, publicHref } from '@/lib/marketing/public-locale'
import { getPublicLocale } from '@/lib/marketing/public-locale-server'
import { headers } from 'next/headers'
import { Footer, Nav } from '@/components/marketing/MarketingChrome'
import { DELETION_PATH, DELETION_SUPPORT_EMAIL, deletionCopy } from '@/lib/account-deletion/copy'
import DeletionRequestButton from './DeletionRequestButton'

export async function generateMetadata() {
  const locale = await getPublicLocale()
  return { title: { absolute: `${deletionCopy[locale].title} — Xprout` }, alternates: publicAlternates(DELETION_PATH, locale, BRAND_URL) }
}

export default async function DeleteAccountPage() {
  const locale = await getPublicLocale()
  if (!isPlatformHost((await headers()).get('host') ?? '')) redirect(new URL(publicHref(DELETION_PATH, locale), BRAND_URL).href)

  const [chrome, principal] = await Promise.all([getMarketingChrome(), getOwnedPrincipal().catch(() => null)])
  const copy = deletionCopy[locale]
  const email = `mailto:${DELETION_SUPPORT_EMAIL}?subject=${encodeURIComponent(copy.emailSubject)}`

  return <div className="min-h-screen bg-[var(--mk-paper)] text-[var(--mk-ink)]">
    <Nav appName={chrome.appName} logoUrl={chrome.logoUrl} startHref="/?signin=1" />
    <main className="mk-legal">
      <header className="mk-legal-hero">
        <div className="mk-container">
          <h1 className="mk-display max-w-3xl">{copy.title}</h1>
          <p className="mk-lead mt-5 max-w-2xl">{copy.intro}</p>
        </div>
      </header>
      <div className="mk-container mk-legal-grid">
        <div aria-hidden="true" />
        <article className="mk-legal-body">
          <h2>{copy.requestTitle}</h2>
          {principal && !principal.mustChangePassword && <>
            <p>{copy.accountHelp}</p>
            <DeletionRequestButton action={copy.accountAction} sent={copy.sent} unavailable={copy.unavailable} />
          </>}
          <p>{copy.instructions}</p>
          <p><a href={email}>{copy.emailAction}</a> ({DELETION_SUPPORT_EMAIL})</p>
          <h2>{copy.scopeTitle}</h2>
          <p>{copy.scope}</p>
          <h2>{copy.retentionTitle}</h2>
          <p>{copy.retention}</p>
          <p>{copy.owner}</p>
          <p><Link href={publicHref('/privacy', locale)}>{copy.privacy}</Link></p>
        </article>
      </div>
    </main>
    <Footer data={chrome.footerData} appName={chrome.appName} logoUrl={chrome.logoUrl} />
  </div>
}
