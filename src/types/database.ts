import type { DesignVariants } from '@/lib/design-variants'

export type UserRole = 'superadmin' | 'store-admin' | 'store-staff' | 'customer'

// ============================================================
// Plan types (SEED-009 Phase A - v2.0 Monetization)
// ============================================================

// Plan lookup table row
export interface Plan {
  id: string
  name: string
  slug: string
  description: string | null
  monthly_price: number
  annual_price: number
  transaction_fee_pct: number
  features: string[]
  is_active: boolean
  sort_order: number
  // SaaS billing (migration 052): Stripe Product + recurring Price IDs,
  // populated by `npm run stripe:setup-plans`. Null until the script runs.
  stripe_product_id: string | null
  stripe_price_monthly_id: string | null
  stripe_price_annual_id: string | null
  created_at: string
  updated_at: string
}

// Effective plan with resolved overrides (returned by getTenantPlan)
export interface EffectivePlan {
  id: string
  name: string
  slug: string
  description: string | null
  monthly_price: number
  annual_price: number
  transaction_fee_pct: number
  features: string[]
  billing_cycle: 'monthly' | 'annual'
  status: 'active' | 'cancelled' | 'trial' | 'past_due'
  is_grandfathered: boolean
}

// Per-tenant subscription with override support
export interface TenantSubscription {
  id: string
  tenant_id: string
  plan_id: string
  billing_cycle: 'monthly' | 'annual'
  status: 'active' | 'cancelled' | 'trial' | 'past_due'
  override_monthly_price: number | null
  override_annual_price: number | null
  override_transaction_fee_pct: number | null
  override_notes: string | null
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  current_period_start: string | null
  current_period_end: string | null
  cancel_at_period_end: boolean
  created_at: string
  updated_at: string
  // Joined fields
  plan?: Plan
}

// Per-tenant Stripe Connect account
export interface StripeConnection {
  id: string
  tenant_id: string
  stripe_account_id: string
  scope: string
  connected_at: string
  is_active: boolean
  disconnected_at: string | null
  created_at: string
  updated_at: string
}

// Webhook idempotency tracking
export interface ProcessedStripeEvent {
  event_id: string
  event_type: string
  processed_at: string
}

export interface Tenant {
  id: string
  slug: string
  name: string
  plan: Plan
  is_active: boolean
  created_at: string
  updated_at: string
  custom_domain: string | null
  custom_domain_verified: boolean
  /** <subdomain>.<TENANT_SUBDOMAIN_BASE>; null = none (src/lib/tenant-subdomain.ts). Absent before its schema step. */
  subdomain?: string | null
  // v2.4 FND-01: Xphere CRM sync state (migration 054). All nullable.
  // external_id = tenants.id is the idempotency key; these hold CRM-side ids.
  xphere_account_id: string | null
  xphere_contact_id: string | null
  xphere_opportunity_id: string | null
  xphere_synced_at: string | null
  xphere_sync_error: string | null
}

export interface TenantSettings {
  id: string
  tenant_id: string
  logo_url: string | null
  primary_color: string
  accent_color: string
  banner_url: string | null
  address: string | null
  phone: string | null
  instagram: string | null
  whatsapp: string | null
  business_hours: BusinessHours | null
  custom_tags: string[] | null
  currency: string
  language: string
  whatsapp_orders_enabled: boolean
  orders_enabled: boolean
  direct_orders_enabled: boolean
  item_notes_enabled: boolean  // NOTE-01: per-item notes feature flag (migration 025)
  ingredient_customization_enabled: boolean  // INGR-03: ingredient customization opt-in (migration 026)
  amber_threshold_minutes: number  // KDS-07: amber urgency threshold in minutes (default 10)
  red_threshold_minutes: number    // KDS-07: red urgency threshold in minutes (default 20)
  dine_in_enabled: boolean          // ORD-01: dine-in mode flag (migration 034, default true)
  pickup_enabled: boolean           // ORD-01: pick-up mode flag (migration 034, default false)
  delivery_enabled: boolean         // ORD-01: delivery mode flag (migration 034, default false)
  pickup_eta_minutes: number        // ORD-02: estimated pick-up time in minutes (default 20)
  delivery_fee_cents: number        // ORD-03: delivery fee in cents (default 0)
  tips_enabled: boolean             // SEED-017: tip feature flag (migration 038, default false)
  tip_percentage_1: number          // SEED-017: first tip preset % (default 15)
  tip_percentage_2: number          // SEED-017: second tip preset % (default 18)
  tip_percentage_3: number          // SEED-017: third tip preset % (default 20)
  table_management_enabled: boolean // SEED-023: table management feature flag (migration 043, default false)
  analytics_enabled: boolean        // First-party anonymous product analytics
  visual_feed_enabled: boolean      // Tenant rollout flag for the visual feed
  menu_default_view: 'list' | 'feed' // Initial public-menu presentation
  feed_autoplay_videos: boolean     // Muted viewport-aware direct video autoplay
  upsell_enabled?: boolean          // "Complete your order" after adding a dish (Settings › Menu display)
  hide_platform_brand?: boolean     // true hides "Powered by Xprout" on the public menu (docs/owned-schema/20261116120000)
  order_online_url?: string | null  // "Order online" button for menus without guest checkout (https, max 500)
  reservation_url?: string | null   // "Reserve a table" button (https, max 500)
  design_variants?: DesignVariants | null // Per-client design variant map (superadmin only); absent until docs/owned-schema/20261118100000 ran
  scheduled_orders_enabled?: boolean // Guests may schedule an order for later; absent until docs/owned-schema/20261116140000 ran
  delivery_zones_only?: boolean     // Own delivery only inside the zones; absent until docs/owned-schema/20261116160000 ran
  loyalty_enabled?: boolean         // Loyalty program on; absent until docs/owned-schema/20261116170000 ran
  loyalty_cents_per_point?: number  // Spend (cents) that earns 1 point (100-100000)
  loyalty_reward_points?: number    // Points the reward costs (1-100000)
  loyalty_reward_cents?: number     // Discount (cents) the reward gives (1-1000000)
  checkout_name_mode?: 'required' | 'optional' | 'hidden'  // Name at checkout; absent until docs/owned-schema/20261118120000 ran (= 'required')
  checkout_email_mode?: 'required' | 'optional' | 'hidden' // Receipt email at checkout; absent until that step ran (= 'optional')
  tax_rate_bps?: number             // Sales tax in basis points (625 = 6.25%); absent until docs/owned-schema/20261116130000 ran
  updated_at: string
  // AI-04: New fields added in migration 022
  business_type: string | null
  tagline: string | null
  about: string | null
  // SEED-014: per-tenant SEO overrides (migration 052). All optional —
  // public pages fall back to derived values when these are null/empty.
  seo_title: string | null
  seo_description: string | null
  seo_keywords: string | null
  seo_og_image_url: string | null
  seo_noindex: boolean
  google_business_url?: string | null
  google_review_url?: string | null
  facebook?: string | null
  tripadvisor?: string | null
  yelp?: string | null
  accepts_reservations?: boolean | null
  special_hours?: SpecialHours[] | null
  google_site_verification?: string | null
  bing_site_verification?: string | null
  /** Owner settings readiness marker; not a database column. */
  local_seo_available?: boolean
  // SEED-014 local SEO: structured address, geo & price range (migration 053)
  city: string | null
  region: string | null
  postal_code: string | null
  country: string | null
  latitude: number | null
  longitude: number | null
  price_range: string | null
}

export interface SpecialHours { date: string; closed: boolean; opens?: string; closes?: string }

export interface BusinessHours {
  mon?: string
  tue?: string
  wed?: string
  thu?: string
  fri?: string
  sat?: string
  sun?: string
}

export interface Profile {
  id: string
  tenant_id: string | null
  role: UserRole
  full_name: string | null
  must_change_password: boolean
  password_changed_at: string | null
  created_at: string
}

export interface Category {
  id: string
  tenant_id: string
  menu_id: string | null
  name: string
  translations?: Record<string, { name?: string; description?: string }>
  /** Client-only: the base-language name when `name` shows a translation. */
  base_name?: string
  /** Its place in a meal, for "Complete your order" (null = not part of it). */
  course?: 'main' | 'side' | 'drink' | 'dessert' | null
  description: string | null
  position: number
  is_active: boolean
  created_at: string
}

export interface Product {
  id: string
  tenant_id: string
  menu_id: string | null
  category_id: string | null
  name: string
  translations?: Record<string, { name?: string; description?: string }>
  /** Client-only: the base-language name when `name` shows a translation. */
  base_name?: string
  description: string | null
  price: number
  original_price: number | null
  min_notice_minutes?: number // Notice this dish needs, in minutes (0 = none); absent until the scheduled-orders schema ran
  image_url: string | null
  image_urls: string[]
  /** Optional portrait scene used only by the visual feed. */
  feed_image_url?: string | null
  is_available: boolean
  is_featured: boolean
  /** Dishes suggested with this one in "Complete your order", in order. */
  upsell_product_ids?: string[]
  show_in_feed: boolean
  tags: string[]
  position: number
  created_at: string
  updated_at: string
}

export interface QRCode {
  id: string
  tenant_id: string
  label: string | null
  target_url: string
  scans: number
  created_at: string
}

export interface ScanEvent {
  id: string
  tenant_id: string
  qr_code_id: string | null
  scanned_at: string
  user_agent: string | null
  country: string | null
}

export type MenuAnalyticsEventName =
  | 'menu_session_started'
  | 'product_impression'
  | 'product_engagement'
  | 'product_detail_opened'
  | 'media_started'
  | 'media_completed'
  | 'media_swiped'
  | 'category_selected'
  | 'search_performed'
  | 'product_customization_started'
  | 'add_to_cart'
  | 'remove_from_cart'
  | 'checkout_started'
  | 'upsell_shown'
  | 'upsell_accepted'
  | 'upsell_skipped'
  | 'model_viewer_opened'
  | 'ar_launched'
  | 'order_created'
  | 'order_completed'
  | 'order_cancelled'

export interface MenuSession {
  id: string
  tenant_id: string
  menu_id: string
  location_id: string | null
  qr_code_id: string | null
  started_at: string
  last_seen_at: string
  ended_at: string | null
  entry_source: 'qr' | 'direct' | 'custom_domain' | 'unknown'
  device_class: 'mobile' | 'tablet' | 'desktop' | 'unknown'
  language: string | null
  is_test: boolean
  created_at: string
}

export interface MenuEvent {
  id: string
  client_event_id: string
  server_event_key: string | null
  tenant_id: string
  session_id: string
  menu_id: string
  location_id: string | null
  product_id: string | null
  category_id: string | null
  order_id: string | null
  event_name: MenuAnalyticsEventName
  occurred_at: string
  duration_ms: number | null
  quantity: number | null
  source: 'grid' | 'featured' | 'detail' | 'cart' | 'checkout' | 'feed' | 'search' | 'upsell' | 'ar' | 'unknown' | null
  media_type: 'image' | 'video' | null
  media_index: number | null
  query_length: number | null
  amount: number | null
  created_at: string
}

// Joined types
export interface ProductWithCategory extends Product {
  category: Category | null
}

export interface TenantWithSettings extends Tenant {
  tenant_settings: TenantSettings | null
}

export interface Menu {
  id: string
  tenant_id: string
  name: string
  slug: string
  description: string | null
  language: string
  supported_languages: string[]
  translations: Record<string, { name?: string; description?: string }>
  purpose: string
  is_active: boolean
  is_default: boolean
  is_private: boolean        // SEED-019: private menu requires customer OTP login (migration 040)
  price_multiplier: number   // SEED-019: multiply product prices (1.0 = base, 1.15 = +15%)
  position: number
  created_at: string
}

export interface Location {
  id: string
  tenant_id: string
  name: string
  slug: string
  address: string | null
  city: string | null
  phone: string | null
  business_hours: Record<string, string> | null
  // SEED-014 local SEO: branch structured address + geo (migration 053)
  region: string | null
  postal_code: string | null
  country: string | null
  latitude: number | null
  longitude: number | null
  menu_id: string | null           // LOC-05: null = shared/default menu (migration 037)
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface Order {
  id: string
  tenant_id: string
  customer_name: string
  customer_phone: string
  status: 'awaiting_payment' | 'pending' | 'paid' | 'payment_failed' | 'preparing' | 'ready' | 'out_for_delivery' | 'done' | 'cancelled'
  total: number
  payment_intent_id: string | null
  payment_confirmed_at?: string | null
  cash_collection_id?: string | null
  cash_refunded_minor?: number
  pos_table_check_id?: string | null
  pos_terminal_reserved?: boolean
  pos_pix_reserved?: boolean
  /** Current table for kitchen delivery after a check transfers. */
  check_table_name?: string | null
  order_type: 'dine_in' | 'pickup' | 'delivery'   // ORD-06 (migration 035, default 'dine_in')
  delivery_address: string | null                   // ORD-05 (migration 035, null for non-delivery)
  location_id: string | null                        // LOC-06 (migration 037, null = no branch)
  tip_cents: number                                  // SEED-017 (migration 038, always 0 when no tip)
  scheduled_for?: string | null                      // Time the guest asked for (ISO); null = as soon as possible (absent until the scheduled-orders schema ran)
  discount_cents?: number                            // Promo discount on the items subtotal (absent until the tax/promo schema ran)
  tax_cents?: number                                 // Sales tax on subtotal - discount
  promo_code?: string | null                         // Code used (snapshot)
  loyalty_points_redeemed?: number                   // Points spent on this order's reward (the discount sits in discount_cents); absent until the loyalty schema ran
  delivery_street: string | null                     // SEED-020 (migration 041)
  delivery_complement: string | null                 // SEED-020 (migration 041)
  delivery_zipcode: string | null                    // SEED-020 (migration 041)
  delivery_city: string | null                       // SEED-020 (migration 041)
  delivery_notes: string | null                      // SEED-020 (migration 041)
  delivery_zone_id: string | null                    // SEED-020 (migration 041)
  table_name: string | null                           // SEED-023 (migration 043)
  table_id?: string | null                            // the restaurant_tables row it came from (table link or waiter)
  analytics_session_id: string | null                 // anonymous menu attribution
  notes: string | null
  created_at: string
  updated_at: string
}

export interface OrderItem {
  id: string
  order_id: string
  product_id: string
  product_name: string
  quantity: number
  unit_price: number
  selected_options: Record<string, unknown> | null
  notes: string | null
  ingredient_modifications: IngredientModifications | null  // INGR-04: structured modifications (migration 026)
}

export interface DeliveryZone {
  id: string
  tenant_id: string
  name: string
  fee_cents: number
  zipcode_prefixes: string[]
  min_order_cents?: number // Minimum items subtotal for this zone (0 = none); absent until docs/owned-schema/20261116160000 ran
  is_active: boolean
  created_at: string
  updated_at: string
}

// SEED-021: per-product media item (image or video)
export interface ProductMedia {
  id: string
  product_id: string
  tenant_id: string
  type: 'image' | 'video'
  url: string
  storage_path: string | null
  display_order: number
  created_at: string
}

// Augmented reality: the dish's 3D model (product_ar_models, one per dish).
// glb_url drives the 3D viewer, Android Scene Viewer and WebXR; usdz_url is an
// optional hand-made file for iOS Quick Look (otherwise converted on the fly).
export interface ProductArModel {
  id: string
  product_id: string
  tenant_id: string
  glb_url: string
  glb_storage_path: string | null
  glb_bytes: number | null
  usdz_url: string | null
  usdz_storage_path: string | null
  usdz_bytes: number | null
  poster_url: string | null
  /** AR at the modelled size (metres) instead of letting guests resize it. */
  real_scale: boolean
  /** Real-size correction: 1 = as modelled (absent until the 2026-11-11 schema step). */
  scale?: number
  /** Largest horizontal side as modelled, in cm, measured on upload. */
  model_width_cm?: number | null
  created_at: string
  updated_at: string
}

/** What the public menu sends to guests: no storage keys or sizes. */
export type PublicProductArModel = Pick<ProductArModel, 'product_id' | 'glb_url' | 'usdz_url' | 'poster_url' | 'real_scale' | 'scale'>

// SEED-023: restaurant table in the table catalog
export interface RestaurantTable {
  id: string
  tenant_id: string
  location_id?: string | null
  name: string
  position: number
  is_active: boolean
  created_at: string
  updated_at: string
}

// ============================================================
// SEED-024: AI Chat Addon types (migration 044)
// ============================================================

export interface ChatAddonSettings {
  tenant_id: string
  enabled: boolean
  openrouter_api_key: string | null         // encrypted ciphertext at rest
  openrouter_model: string | null
  audio_enabled: boolean
  /** Typed messages in the chat box (default true); audio_enabled is voice notes. */
  text_enabled: boolean
  /** Assistant abilities, each switchable per restaurant (default true). */
  ordering_help_enabled: boolean
  staff_call_enabled: boolean
  suggestions_enabled: boolean
  /** The widget keeps the guest's conversation; off = every session starts from zero. */
  history_enabled: boolean
  max_messages_per_conversation: number
  audio_provider: 'whisper' | 'deepgram' | null
  audio_api_key: string | null              // encrypted ciphertext at rest
  rate_limit_per_phone_per_day: number
  created_at: string
  updated_at: string
}

export interface ChatConversation {
  id: string
  tenant_id: string
  phone_hash: string
  started_at: string
  last_message_at: string
  message_count: number
  status: 'active' | 'blocked'
  admin_note: string | null
}

export interface ChatMessage {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  created_at: string
  has_audio: boolean
  tokens_used: number | null
}

export interface ChatBlockedPhone {
  id: string
  tenant_id: string
  phone_hash: string
  blocked_at: string
  blocked_by: string | null
  reason: string | null
}

export interface CustomerProfile {
  id: string        // auth user ID
  phone: string     // E.164 format
  name: string | null
  created_at: string
}

export interface AiUsage {
  id: string
  tenant_id: string
  feature_key: string   // e.g. 'text_seed', 'image_seed', 'ocr'
  date: string          // 'YYYY-MM-DD'
  call_count: number
  token_count: number
  created_at: string
}

export interface AiJob {
  id: string
  tenant_id: string
  feature_key: string                                    // e.g. 'image_seeding', 'image_single'
  status: 'pending' | 'running' | 'complete' | 'failed'
  created_at: string
  completed_at: string | null
  error_message: string | null
}

export type OptionGroupType = 'single' | 'multiple' | 'half_and_half'
export type PriceRule = 'max' | 'average' | 'sum' | 'fixed'

export interface ProductOptionGroup {
  id: string
  product_id: string
  tenant_id: string
  name: string
  type: OptionGroupType
  required: boolean
  min_selections: number
  max_selections: number | null
  price_rule: PriceRule
  position: number
  translations: Record<string, { name?: string }>
  created_at: string
  updated_at: string
}

export interface ProductOption {
  id: string
  group_id: string
  tenant_id: string
  name: string
  base_price: number | null
  price_modifier: number
  is_available: boolean
  position: number
  image_url?: string | null // Optional photo; absent until docs/owned-schema/20261116160000 ran
  translations: Record<string, { name?: string }>
  created_at: string
  updated_at: string
}

// ============================================================
// Ingredient Catalog types (v1.7 | migration 026)
// ============================================================

// INGR-01: Ingredient catalog entry per tenant
export interface Ingredient {
  id: string
  tenant_id: string
  name: string
  image_url: string | null
  default_extra_price: number
  default_add_price: number
  is_available: boolean
  position: number
  translations: Record<string, { name?: string }>
  created_at: string
  updated_at: string
}

// INGR-02: Product–ingredient association with per-product price overrides
export interface ProductIngredient {
  product_id: string
  ingredient_id: string
  tenant_id: string
  is_default: boolean
  extra_price_override: number | null
  add_price_override: number | null
  position: number
}

// Joined type: product_ingredient row with its ingredient details
export interface ProductIngredientWithIngredient extends ProductIngredient {
  ingredient: Ingredient
}

// INGR-04: Structured ingredient modification types for order_items JSONB
export interface IngredientRemoval {
  ingredient_id: string
  name: string
}

export interface IngredientExtra {
  ingredient_id: string
  name: string
  qty: number
  unit_price: number
}

export interface IngredientModifications {
  removed: IngredientRemoval[]
  extras: IngredientExtra[]
  added: IngredientExtra[]
}
