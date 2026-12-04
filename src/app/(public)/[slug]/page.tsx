import { siteLocale } from '@/lib/site/request-contract'
import { siteFooterBrand } from '@/lib/site/footer-brand'
import { BRAND_PRIMARY } from '@/lib/brand'
export const revalidate = 60

import { notFound, permanentRedirect, redirect } from 'next/navigation'
import { sanitizeTenantForClient } from '@/lib/tenant-public'
import MenuPage from '@/components/menu/MenuPage'
import BranchPicker from '@/components/menu/BranchPicker'
import { loadPublicPageNav } from '@/lib/data/tenant-pages-runtime'
import ScanRecorder from '@/components/menu/ScanRecorder'
import JsonLdScript from '@/components/seo/JsonLdScript'
import type { Metadata } from 'next'
import { getPublicMenuBase, loadPublicMenuData, withMenuPrices } from '@/lib/menu/public-menu-data'
import { loadTenantSite } from '@/lib/site/runtime'
import { siteRobots } from '@/lib/site/indexability'
import { loadLocalNavigation } from '@/lib/menu/local-navigation'
import { dishPath, isIndexableDish } from '@/lib/menu/dish-pages'
import type { Product } from '@/types/database'
import PrivateMenuWrapper from '@/components/menu/PrivateMenuWrapper'
import { parseTableParam } from '@/lib/service-modes'
import { parseTableLocationParam } from '@/lib/menu/table-context'
import { computePrimaryForeground, safeCssColor } from '@/lib/color-utils'
import {
  getCanonicalUrl,
  buildLocalBusinessJsonLd,
  buildMenuJsonLd,
  resolveSeoTitle,
  resolveSeoDescription,
  resolveSeoKeywords,
  resolveOgImageOverride,
} from '@/lib/seo'

interface Props {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ lang?: string; view?: string; table?: string; location?: string; dish?: string; preview?: string; feed_preview?: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const base = await getPublicMenuBase(slug, undefined)
  const tenant = base.kind === 'not_found' ? null : base.tenant

  if (!tenant) return { title: 'Menu', robots: { index: false, follow: false } }
  const site = await loadTenantSite(slug, `/${slug}`, { privatePage: base.kind === 'menu' && base.menu?.is_private === true })

  const settings = tenant.tenant_settings as any
  const title = resolveSeoTitle(tenant, settings)
  const description = resolveSeoDescription(tenant, settings)
  const keywords = resolveSeoKeywords(settings)
  const canonicalUrl = site?.canonicalUrl ?? getCanonicalUrl(tenant, '/')
  const ogOverride = resolveOgImageOverride(settings)

  return {
    title: { absolute: title },
    description,
    metadataBase: new URL(canonicalUrl),
    ...(keywords.length ? { keywords } : {}),
    alternates: { canonical: canonicalUrl },
    openGraph: {
      type: 'website',
      title,
      description,
      url: canonicalUrl,
      siteName: tenant.name,
      ...(site ? { locale: siteLocale(site.lang) } : {}),
      // When no override is set, the branded opengraph-image.tsx route supplies the image.
      ...(ogOverride ? { images: [{ url: ogOverride, alt: tenant.name }] } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      ...(ogOverride ? { images: [ogOverride] } : {}),
    },
    robots: siteRobots(site ?? { indexable: false }),
  }
}

export default async function PublicMenuPage({ params, searchParams }: Props) {
  const { slug } = await params
  const { lang, view, table: tableParam, location: tableLocationParam, dish, preview, feed_preview } = await searchParams

  // All queries in four parallel stages (src/lib/menu/public-menu-data.ts).
  const data = await loadPublicMenuData({
    slug,
    // The table this link belongs to (QR code / NFC tag: ?table=<id>): guests
    // order to it, or call a waiter / ask for the bill from it.
    tableId: parseTableParam(tableParam),
    tableLocationId: parseTableLocationParam(tableLocationParam),
  })
  if (data.kind === 'not_found') notFound()

  const { tenant } = data
  if (data.table?.location_id && data.tableLocation?.slug) {
    const site = await loadTenantSite(slug, `/${slug}`)
    const base = (site?.baseUrl ?? getCanonicalUrl(tenant, '/')).replace(/\/$/, '')
    const query = new URLSearchParams({ table: data.table.id })
    if (view === 'feed' || view === 'list') query.set('view', view)
    if (typeof lang === 'string') query.set('lang', lang)
    if (typeof dish === 'string') query.set('dish', dish)
    redirect(`${base}/${data.tableLocation.slug}?${query}`)
  }

  // LOC-03: 2+ active locations → branch picker
  if (data.kind === 'branches') {
    const site = await loadTenantSite(slug, `/${slug}`)
    const baseUrl = site?.baseUrl ?? getCanonicalUrl(tenant, '/')
    const [navigation, pageLinks] = await Promise.all([loadLocalNavigation(tenant.id, baseUrl), loadPublicPageNav(tenant)])
    const primaryColor = (tenant.tenant_settings as any)?.primary_color ?? BRAND_PRIMARY
    const accentColor = (tenant.tenant_settings as any)?.accent_color ?? '#09090b'
    const primaryForeground = computePrimaryForeground(primaryColor)
    return (
      <>
        <style>{`:root{--primary:${safeCssColor(primaryColor)};--primary-foreground:${primaryForeground};--accent:${safeCssColor(accentColor)};}`}</style>
        <JsonLdScript data={buildLocalBusinessJsonLd(tenant, tenant.tenant_settings, baseUrl, {
          menuUrls: navigation.filter(link => link.kind === 'menu').map(link => link.href),
          branches: navigation.filter(link => link.kind === 'branch').map(link => ({ name: link.title, url: link.href })),
        })} />
        <BranchPicker
          tenantName={tenant.name}
          tenantSlug={slug}
          locations={data.locations}
          initialView={view === 'feed' || view === 'list' ? view : undefined}
          initialLanguage={lang}
          tableId={data.table?.id}
          tableLocationId={data.tableLocation?.id}
          canonicalBaseUrl={baseUrl}
          navigationLinks={[...navigation, ...pageLinks.map(link => ({ title: link.title, href: `${baseUrl}/${link.slug}` }))]}
        />
      </>
    )
  }

  // Same prices and the same private-menu rule as /[slug]/[menuSlug]: the
  // default menu can be private or carry an in-store multiplier too.
  const priced = withMenuPrices(data)
  const pageLinks = await loadPublicPageNav(data.tenant)
  const { menu: resolvedMenu, categories, products, capabilities, table } = priced
  const isPrivate = resolvedMenu?.is_private === true

  // P0-08 round 2: this page is `revalidate=60` ISR. A server-side insert
  // here would fire at most once per cache window. Scan recording is done
  // from the client via <ScanRecorder /> below so each visit is captured.

  const primaryColor = (tenant.tenant_settings as any)?.primary_color ?? BRAND_PRIMARY
  const accentColor = (tenant.tenant_settings as any)?.accent_color ?? '#09090b'
  const primaryForeground = computePrimaryForeground(primaryColor)
  const site = await loadTenantSite(slug, `/${slug}`, { privatePage: isPrivate })
  const canonicalUrl = site?.canonicalUrl ?? getCanonicalUrl(tenant, '/')
  if (dish && !preview && !feed_preview && !tableParam && !isPrivate && site?.indexable && resolvedMenu?.slug) {
    const product = products.find((product: Product) => product.id === dish && isIndexableDish(product))
    if (product) permanentRedirect(`${site.baseUrl}${dishPath(resolvedMenu.slug, product)}`)
  }
  const navigation = await loadLocalNavigation(tenant.id, site?.baseUrl ?? canonicalUrl)
  const currency = (tenant.tenant_settings as any)?.currency ?? 'USD'

  const localBusinessLd = buildLocalBusinessJsonLd(tenant, tenant.tenant_settings as any, canonicalUrl, {
    menuUrls: navigation.filter(link => link.kind === 'menu').map(link => link.href),
    branches: navigation.filter(link => link.kind === 'branch').map(link => ({ name: link.title, url: link.href })),
    areaServed: data.deliveryZones.map(zone => zone.name),
  })
  const menuLd = resolvedMenu && !isPrivate
    ? buildMenuJsonLd(resolvedMenu.name, canonicalUrl, categories, products, currency)
    : null

  const menuPageEl = (
    <MenuPage
      tenant={sanitizeTenantForClient(tenant)}
      categories={categories}
      products={products}
      menu={resolvedMenu ?? null}
      dishDiscoveryEnabled={!preview && !feed_preview}
      initialLanguage={lang}
      initialView={view === 'feed' || view === 'list' ? view : undefined}
      footerBrand={siteFooterBrand(site, data.footerBrand)}
      optionGroupsByProductId={priced.optionGroupsByProductId}
      productIngredientsByProductId={priced.productIngredientsByProductId}
      deliveryZones={data.deliveryZones}
      productMediaByProductId={data.productMediaByProductId}
      productArModelByProductId={data.productArModelByProductId}
      chatAddonEnabled={data.chatAddonEnabled}
      chatAddonAudioEnabled={data.chatAddonAudioEnabled}
      chatAddonTextEnabled={data.chatAddonTextEnabled}
      chatAddonSuggestionsEnabled={data.chatAddonSuggestionsEnabled}
      chatAddonHistoryEnabled={data.chatAddonHistoryEnabled}
      capabilities={capabilities}
      pageLinks={pageLinks}
      navigationLinks={navigation}
      canonicalBaseUrl={site?.baseUrl ?? canonicalUrl}
      table={capabilities.guestOrdering ? table : null}
      waiterCallTable={capabilities.waiterCalls ? table : null}
      tableLocation={data.tableLocation}
    />
  )

  return (
    <>
      <style>{`:root{--primary:${safeCssColor(primaryColor)};--primary-foreground:${primaryForeground};--accent:${safeCssColor(accentColor)};}`}</style>
      <JsonLdScript data={localBusinessLd} />
      {menuLd && <JsonLdScript data={menuLd} />}
      <ScanRecorder tenantId={tenant.id} />
      {isPrivate ? (
        <PrivateMenuWrapper slug={slug} menuSlug={resolvedMenu.slug ?? ""} primaryColor={primaryColor} serverAuthed={data.privateAccess}>
          {data.privateAccess ? menuPageEl : null}
        </PrivateMenuWrapper>
      ) : menuPageEl}
    </>
  )
}
