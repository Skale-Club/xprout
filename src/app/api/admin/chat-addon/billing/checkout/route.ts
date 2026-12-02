/**
 * GET/POST /api/admin/chat-addon/billing/checkout
 *
 * Creates a Stripe Checkout session for the AI Chat Addon ($20/month). The
 * tenant_id is encoded in the session metadata so the webhook can flip
 * tenant_subscriptions.chat_addon_active on success.
 *
 * Required env:
 *   STRIPE_CHAT_ADDON_PRICE_ID — the Stripe Price ID for the $20/month addon
 *   NEXT_PUBLIC_APP_URL        — used to build success/cancel URLs
 */
import { NextResponse } from 'next/server'
import { blockedDigitalPurchase, isPlayRequest } from '@/lib/google-play/app-context'
import { isPlayReviewTenantId } from '@/lib/google-play/review-policy'
import { getEffectiveTenant } from '@/lib/get-effective-tenant'
import { stripe } from '@/lib/stripe'
import { createServiceClient } from '@/lib/supabase/server'
import { getChatAddonStatus } from '@/lib/chat-addon'
import { withApi } from '@/lib/observability/with-api'
import { adminMenusOwned, AdminMenuError } from '@/lib/data/admin-menus'
import { adminChatContext, adminChatError } from '@/lib/admin/chat-context'
import { createOwnedChatAddonCheckout } from '@/lib/billing/chat-addon-native'

async function createSession(request: Request) {
  if (isPlayRequest(request)) return blockedDigitalPurchase()
  const effective = await getEffectiveTenant()
  if (!effective) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (isPlayReviewTenantId(effective.tenantId)) return blockedDigitalPurchase('review')
  if (effective.role === 'store-staff') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (adminMenusOwned()) {
    try { return NextResponse.json(await createOwnedChatAddonCheckout(await adminChatContext(effective))) }
    catch (error) { if (error instanceof AdminMenuError) return adminChatError(error); throw error }
  }

  // Only plans that offer the add-on may buy it.
  const addon = await getChatAddonStatus(effective.tenantId)
  if (!addon.available) {
    return NextResponse.json({ error: 'The AI chat add-on is not available on your plan' }, { status: 403 })
  }

  const priceId = process.env.STRIPE_CHAT_ADDON_PRICE_ID
  if (!priceId) {
    return NextResponse.json({ error: 'Addon price not configured' }, { status: 503 })
  }

  const supabase = createServiceClient()
  const { data: sub } = await supabase
    .from('tenant_subscriptions')
    .select('stripe_customer_id, chat_addon_active')
    .eq('tenant_id', effective.tenantId)
    .maybeSingle()

  // Guard against double billing: if the addon is already active, do not mint a
  // second Checkout session (a duplicate $20/mo subscription the cancel flow
  // wouldn't fully stop). This also neutralizes link-prefetch on the GET route.
  if (sub?.chat_addon_active) {
    return NextResponse.json({ error: 'The AI Chat Addon is already active.' }, { status: 409 })
  }

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    customer: sub?.stripe_customer_id ?? undefined,
    metadata: {
      tenant_id: effective.tenantId,
      addon: 'chat',
    },
    subscription_data: {
      metadata: {
        tenant_id: effective.tenantId,
        addon: 'chat',
      },
    },
    success_url: `${baseUrl}/settings/chat?addon=success`,
    cancel_url: `${baseUrl}/settings/chat?addon=cancelled`,
  })

  return NextResponse.json({ url: session.url })
}

async function handlePOST(request: Request) {
  return createSession(request)
}

async function handleGET(request: Request) {
  // Convenience: redirect directly to the Checkout URL so the admin can link
  // <a href="/api/admin/chat-addon/billing/checkout"> in the upgrade banner.
  const r = await createSession(request)
  if (!(r instanceof Response)) return r
  const data = await r.clone().json().catch(() => null)
  if (data?.url) return NextResponse.redirect(data.url, { status: 303 })
  return r
}

export const POST = withApi('POST /api/admin/chat-addon/billing/checkout', handlePOST)
export const GET = withApi('GET /api/admin/chat-addon/billing/checkout', handleGET)
