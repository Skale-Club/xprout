import { isPlayMode } from '@/lib/google-play/request-context'
import { getPublicLocale } from '@/lib/marketing/public-locale-server'
import { translatePublic } from '@/lib/marketing/public-translate'
import { publicIntlLocale } from '@/lib/marketing/public-locale'
import { platformMetadataIcons } from '@/lib/platform-metadata'
import { PLATFORM_SOCIAL_IMAGE } from '@/lib/platform-brand'
import { BRAND_NAME, BRAND_URL } from '@/lib/brand'
import landingCopy from '@/lib/marketing/landing-copy.json'
import type { Metadata } from 'next'
import type { CSSProperties } from 'react'
import '../globals.css'
import { createServiceClient } from '@/lib/supabase/server'
import { platformColors } from '@/lib/platform-colors'
import { PlatformTagManager } from '@/components/tracking/PlatformTagManager'
import { platformSettingsOwned } from '@/lib/data/platform-settings'
import MarketingFrame from '@/components/marketing/MarketingFrame'

interface MarketingSettings {
  app_name: string | null; seo_title: string | null; seo_description: string | null
  cta_color: string | null; favicon_url: string | null; twitter_handle: string | null
}

export const revalidate = 60

// Single DB call shared by generateMetadata() and MarketingLayout().
// Avoids two platform_settings round-trips per request (see Phase 44 research Pitfall 5).
async function getPlatformSettings(): Promise<MarketingSettings | null> {
  try {
    if (platformSettingsOwned()) {
      // Own PostgreSQL only: a failure falls back to the defaults, never to Supabase.
      const { readOwnedPlatformSettings } = await import('@/lib/data/platform-settings-runtime')
      return await readOwnedPlatformSettings(['app_name', 'seo_title', 'seo_description', 'cta_color', 'favicon_url', 'twitter_handle']) as MarketingSettings | null
    }
    const service = createServiceClient()
    const { data } = await service
      .from('platform_settings')
      .select('app_name, seo_title, seo_description, cta_color, favicon_url, twitter_handle')
      .single()
    return data
  } catch {
    return null
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getPublicLocale()
  const t = (source: string) => translatePublic(locale, source)
  const ps = await getPlatformSettings()

  const appName = ps?.app_name ?? BRAND_NAME
  const title = ps?.seo_title ? t(ps.seo_title) : `${appName} | ${t(landingCopy.seo.titleSuffix)}`
  const description = t(ps?.seo_description ?? landingCopy.seo.description)
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || BRAND_URL

  return {
    // Absolute: this title already carries the brand, so the root layout's
    // '%s | Xprout' template must not append it a second time.
    title: { absolute: title },
    description,
    metadataBase: new URL(appUrl),
    openGraph: {
      title,
      description,
      url: appUrl,
      siteName: appName,
      locale: publicIntlLocale(locale).replace('-', '_'),
      type: 'website',
      images: [
        {
          url: PLATFORM_SOCIAL_IMAGE,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [PLATFORM_SOCIAL_IMAGE],
      ...(ps?.twitter_handle ? { site: ps.twitter_handle, creator: ps.twitter_handle } : {}),
    },
    icons: platformMetadataIcons(ps?.favicon_url),
  }
}

export default async function MarketingLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const [ps, playMode] = await Promise.all([getPlatformSettings(), isPlayMode()])
  const { primary, onPrimary } = platformColors(ps?.cta_color)

  return (
    <MarketingFrame
      style={{ '--primary': primary, '--primary-foreground': onPrimary } as CSSProperties}
    >
      {!playMode && <PlatformTagManager />}
      {children}
    </MarketingFrame>
  )
}
