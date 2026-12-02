import { isPlatformHost } from './lib/brand'
import { type NextRequest, NextResponse } from 'next/server'
import { updateSession } from './lib/supabase/middleware'
// Zero-import module — safe for the Edge bundle. See that file for the
// invariant (no entry may have a named route) and the regression history.
import { BLOCKED_TENANT_SLUGS } from './lib/marketing/blocked-tenant-slugs'
import { resolveFeedRewritePath } from './lib/feed-route'
import { resolveCustomDomainRoute } from './lib/custom-domain-routing'
import { REQUEST_ID_HEADER, resolveRequestId } from './lib/observability/request-id'
import { LegacyIdentityBoundaryUnavailable } from './lib/auth/owned-principal'
// Both zero-import: safe for the Edge bundle.
import { ownedModeActive } from './lib/data/owned-mode'
import { resolveOwnedDomainSlug, rememberDomain, type DomainCacheEntry } from './lib/custom-domain-lookup'
import { subdomainBase, subdomainLabelFromHost } from './lib/tenant-subdomain'
import { lookupRequestSite, type SiteCacheEntry } from './lib/site/request-lookup'
import { serializeRequestSite, SITE_CONTEXT_HEADER, SITE_PATH_HEADER } from './lib/site/request-contract'
import { anonymousPublicHtml, PUBLIC_HTML_CACHE, PRIVATE_HTML_CACHE } from './lib/site/cache-policy'
import { PLAY_COOKIE, PLAY_COOKIE_MAX_AGE, PLAY_ORIGIN, isPlayOrigin, isPlayRequest, playPageRedirect } from './lib/google-play/app-context'
import { PUBLIC_LOCALE_COOKIE, PUBLIC_LOCALE_HEADER, resolvePublicLocale, isPublicPlatformPath } from './lib/marketing/public-locale'

// Cache BOTH hits and misses. Without caching misses, every request carrying an
// unknown Host header (bots hitting the raw IP, preview hosts, misconfigured
// DNS) fires a fresh `tenants` query on the request critical path.
const customDomainCache = new Map<string, DomainCacheEntry>()
const CACHE_TTL_MS = 60_000
const CACHE_MISS_TTL_MS = 30_000
const siteContextCache = new Map<string, SiteCacheEntry>()

async function resolveTenantSlugFromHost(host: string): Promise<string | null> {
  const normalized = host.split(':')[0].toLowerCase()

  // The product's own addresses (current, legacy and the configured app URL)
  // are never tenant custom domains.
  if (isPlatformHost(normalized)) return null

  // Edge cannot load pg: owned mode asks the Node route on this same server,
  // which also answers restaurant subdomains (<label>.<TENANT_SUBDOMAIN_BASE>).
  if (ownedModeActive()) return resolveOwnedDomainSlug(normalized, customDomainCache)
  // Legacy (Supabase) mode has no restaurant subdomains: their setter is owned-only.
  if (subdomainLabelFromHost(normalized, subdomainBase())) return null

  const cached = customDomainCache.get(normalized)
  if (cached && cached.expires > Date.now()) return cached.slug

  const { createServiceClient } = await import('@/lib/supabase/server')
  const supabase = await createServiceClient()
  const { data } = await supabase
    .from('tenants')
    .select('slug, custom_domain, custom_domain_verified')
    .eq('custom_domain', normalized)
    .eq('is_active', true)
    .eq('custom_domain_verified', true)
    .single()

  if (!data) {
    rememberDomain(customDomainCache, normalized, { slug: null, expires: Date.now() + CACHE_MISS_TTL_MS })
    return null
  }

  rememberDomain(customDomainCache, normalized, { slug: data.slug, expires: Date.now() + CACHE_TTL_MS })
  return data.slug
}

// Every request gets an id (or keeps the proxy's): forwarded to the app in
// x-request-id — logs, Sentry and the audit trail carry it — and returned to
// the browser in the same header, so a user report leads to the exact logs.
export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === '/.well-known/assetlinks.json') {
    return isPlayOrigin(request)
      ? NextResponse.next()
      : NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const playMode = isPlayRequest(request)
  const markPlayMode = playMode && request.cookies.get(PLAY_COOKIE)?.value !== '1'
  if (markPlayMode) request.cookies.set(PLAY_COOKIE, '1')

  const requestId = resolveRequestId(request.headers)
  request.headers.set(REQUEST_ID_HEADER, requestId)
  request.headers.delete(SITE_CONTEXT_HEADER)
  request.headers.delete(PUBLIC_LOCALE_HEADER)
  request.headers.set(SITE_PATH_HEADER, request.nextUrl.pathname)
  // Internal lookup bypasses this branch and never forwards credentials/cookies.
  const publicSurface = !/^\/(?:api|_next)(?:\/|$)/.test(request.nextUrl.pathname)
  let site = publicSurface ? await lookupRequestSite(request.headers.get('host') ?? '', request.nextUrl.pathname, siteContextCache, fetch, Date.now, request.nextUrl.searchParams.get('brand') ?? undefined) : null
  if (site?.brand.id === '00000000-0000-4000-8000-000000000001' && !site.tenant && isPublicPlatformPath(request.nextUrl.pathname)) {
    const locale = resolvePublicLocale(request.nextUrl.searchParams.get('lang'), request.cookies.get(PUBLIC_LOCALE_COOKIE)?.value)
    request.headers.set(PUBLIC_LOCALE_HEADER, locale)
    // Copy the cache entry: a visitor preference must never mutate shared identity.
    site = { ...site, lang: locale }
  }
  if (site) request.headers.set(SITE_CONTEXT_HEADER, serializeRequestSite(site))
  let response: NextResponse
  try {
    const playDestination = playMode && ['GET', 'HEAD'].includes(request.method)
      ? playPageRedirect(request.nextUrl.pathname) : null
    if (playDestination) {
      response = NextResponse.redirect(new URL(playDestination, PLAY_ORIGIN))
    } else if (request.nextUrl.pathname.startsWith('/brand-site/')) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    } else if (site?.rewrite && !request.nextUrl.pathname.startsWith('/api/')) {
      const url = request.nextUrl.clone()
      url.pathname = site.rewrite
      const feed = resolveFeedRewritePath(url.pathname, site.tenant?.slug ?? null)
      if (feed) { url.pathname = feed; if (!url.searchParams.has('view')) url.searchParams.set('view', 'feed') }
      response = await updateSession(request, url)
    } else response = await route(request)
  }
  catch (error) {
    if (!(error instanceof LegacyIdentityBoundaryUnavailable)) throw error
    response = NextResponse.json({ error: error.message }, { status: 503 })
  }
  if (markPlayMode) response.cookies.set(PLAY_COOKIE, '1', {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: PLAY_COOKIE_MAX_AGE,
  })
  response.headers.set(REQUEST_ID_HEADER, requestId)
  if (publicSurface) {
    if (!site?.indexable) response.headers.set('X-Robots-Tag', 'noindex, nofollow')
    const cacheable = !playMode && anonymousPublicHtml(request, site) && !response.headers.has('set-cookie') && response.status === 200
    // Discovery/image routes supply their own precise policy; only HTML gets this contract.
    if (!/\.(?:xml|txt|webmanifest|png|jpg|jpeg|webp|svg|ico|js|css|woff2?)$/.test(request.nextUrl.pathname)
      && !request.nextUrl.pathname.includes('opengraph-image') && !request.nextUrl.pathname.includes('twitter-image')) {
      response.headers.set('Cache-Control', cacheable ? PUBLIC_HTML_CACHE : PRIVATE_HTML_CACHE)
      response.headers.set('Vary', 'Host, Cookie, RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch')
    }
  }
  return response
}

async function route(request: NextRequest) {
  const { pathname } = request.nextUrl

  // The opt-in pilot owns its cookies and validates its canonical host/origin.
  // It must not depend on or refresh a legacy session in middleware.
  if (pathname === '/identity' || pathname.startsWith('/api/identity/')) {
    return NextResponse.next({ request })
  }

  // Internal QStash worker routes authenticate by signature, not session.
  // Let /api/internal/* through untouched BEFORE any tenant-slug block,
  // custom-domain host rewrite, or updateSession()/getUser() so an
  // unauthenticated QStash POST always reaches the route handler (Pitfall 4f/10).
  if (pathname.startsWith('/api/internal/')) {
    return NextResponse.next()
  }

  // MCP server authenticates via OAuth Bearer token (not the Supabase session
  // cookie), and its OAuth metadata is a public discovery document. Both must
  // bypass updateSession()/getUser() AND the custom-domain host rewrite so the
  // endpoint resolves identically on every host and is never redirected.
  if (
    pathname.startsWith('/api/mcp') ||
    pathname.startsWith('/.well-known/oauth-protected-resource')
  ) {
    return NextResponse.next()
  }

  const firstSegment = pathname.split('/')[1]

  if (firstSegment && BLOCKED_TENANT_SLUGS.has(firstSegment)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const host = request.headers.get('host')?.split(':')[0]?.toLowerCase()

  if (host) {
    const tenantSlug = await resolveTenantSlugFromHost(host)

    const feedRewritePath = resolveFeedRewritePath(pathname, tenantSlug)
    if (feedRewritePath) {
      const url = request.nextUrl.clone()
      url.pathname = feedRewritePath
      // A /feed link opens the feed, unless the URL already says otherwise:
      // the customer switched to the list (?view=list) and then reloaded.
      if (!url.searchParams.has('view')) url.searchParams.set('view', 'feed')
      return await updateSession(request, url)
    }

    if (tenantSlug) {
      // Restaurant pages move into /<slug>/…; platform routes (API, checkout,
      // auth callbacks…) keep their path. See src/lib/custom-domain-routing.ts.
      const route = resolveCustomDomainRoute(pathname, tenantSlug)
      if (route.kind === 'rewrite') {
        const url = request.nextUrl.clone()
        url.pathname = route.pathname
        // Rewrite AND refresh the session in one pass. Returning a bare
        // NextResponse.rewrite() here (the old behavior) skipped updateSession, so
        // Supabase auth cookies were never refreshed on custom-domain requests and
        // customer sessions (e.g. /me) silently expired.
        return await updateSession(request, url)
      }
    }
  }

  return await updateSession(request)
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
