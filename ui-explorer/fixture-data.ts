import { isAcceptedImageUrl } from '@/lib/media/image-source';
import { resolveTenantCapabilities } from '@/lib/service-modes';
import type { GroupWithOptions } from '@/app/(admin)/menu/products/[id]/page';
import type {
  Category,
  Menu,
  Order,
  OrderItem,
  Product,
  ProductOption,
  TenantSettings,
  TenantWithSettings,
} from '@/types/database';

const date = '2026-11-27T17:30:00.000Z';
export const tenantId = 'fixture-harbor-leaf';
export const tenantSlug = 'harbor-leaf-fixture';
export const restaurantName = 'Harbor & Leaf';
export const primary = '#283F32';
export const accent = '#B0946C';
export const currency = 'USD';
export const language = 'en';

const settings: TenantSettings = {
  id: 'fixture-settings',
  tenant_id: tenantId,
  logo_url: null,
  primary_color: primary,
  accent_color: accent,
  banner_url: null,
  address: '18 Example Wharf',
  phone: '+16175550127',
  instagram: null,
  whatsapp: null,
  business_hours: null,
  custom_tags: null,
  currency,
  language,
  whatsapp_orders_enabled: false,
  orders_enabled: false,
  direct_orders_enabled: false,
  item_notes_enabled: true,
  ingredient_customization_enabled: false,
  amber_threshold_minutes: 10,
  red_threshold_minutes: 20,
  dine_in_enabled: true,
  pickup_enabled: true,
  delivery_enabled: false,
  pickup_eta_minutes: 20,
  delivery_fee_cents: 0,
  tips_enabled: false,
  tip_percentage_1: 15,
  tip_percentage_2: 18,
  tip_percentage_3: 20,
  table_management_enabled: false,
  analytics_enabled: false,
  visual_feed_enabled: true,
  menu_default_view: 'list',
  feed_autoplay_videos: false,
  upsell_enabled: false,
  updated_at: date,
  business_type: 'Restaurant',
  tagline: 'Seasonal comfort food by the harbor.',
  about: null,
  seo_title: null,
  seo_description: null,
  seo_keywords: null,
  seo_og_image_url: null,
  seo_noindex: true,
  city: 'Boston',
  region: 'MA',
  postal_code: '02110',
  country: 'US',
  latitude: null,
  longitude: null,
  price_range: '$$',
};

export const tenant: TenantWithSettings = {
  id: tenantId,
  slug: tenantSlug,
  name: restaurantName,
  plan: {
    id: 'fixture-plan',
    name: 'Digital Menu',
    slug: 'fixture-plan',
    description: null,
    monthly_price: 0,
    annual_price: 0,
    transaction_fee_pct: 0,
    features: [],
    is_active: true,
    sort_order: 0,
    stripe_product_id: null,
    stripe_price_monthly_id: null,
    stripe_price_annual_id: null,
    created_at: date,
    updated_at: date,
  },
  is_active: true,
  created_at: date,
  updated_at: date,
  custom_domain: null,
  custom_domain_verified: false,
  xphere_account_id: null,
  xphere_contact_id: null,
  xphere_opportunity_id: null,
  xphere_synced_at: null,
  xphere_sync_error: null,
  tenant_settings: settings,
};

const orderingSettings = { ...settings, orders_enabled: true, direct_orders_enabled: true };
export const orderingTenant: TenantWithSettings = {
  ...tenant,
  plan: { ...tenant.plan, features: ['payments'] },
  tenant_settings: orderingSettings,
};
export const orderingCapabilities = resolveTenantCapabilities(
  orderingTenant.plan.features,
  orderingSettings,
);

export const menu: Menu = {
  id: 'fixture-dinner',
  tenant_id: tenantId,
  name: 'Dinner menu',
  slug: 'dinner',
  description: 'Seasonal mains and house-made desserts.',
  language,
  supported_languages: ['en', 'es'],
  translations: { es: { name: 'Menú de cena', description: 'Platos de temporada y postres caseros.' } },
  purpose: 'restaurant',
  is_active: true,
  is_default: true,
  is_private: false,
  price_multiplier: 1,
  position: 0,
  created_at: date,
};
export const menus = [
  menu,
  {
    ...menu,
    id: 'fixture-lunch',
    name: 'Lunch menu',
    slug: 'lunch',
    is_default: false,
    position: 1,
    description: 'Lunch plates and sandwiches.',
  },
];

export const categories: Category[] = [
  {
    id: 'fixture-mains',
    name: 'Main courses',
    course: 'main',
    translations: { es: { name: 'Platos principales' } },
  },
  {
    id: 'fixture-desserts',
    name: 'Desserts',
    course: 'dessert',
    translations: { es: { name: 'Postres' } },
  },
].map((category, position) => ({
  ...category,
  course: position === 0 ? 'main' : 'dessert',
  tenant_id: tenantId,
  menu_id: menu.id,
  description: null,
  position,
  is_active: true,
  created_at: date,
}));

// The public WebP is shipped with the product and measured at 914 × 686 and
// 27,554 bytes. The regular list and cart fixtures use the app's no-image state.
const verifiedPhoto = '/marketing/v3/dish-tiramisu.webp';
export const tiramisuPhoto = isAcceptedImageUrl(verifiedPhoto) ? verifiedPhoto : null;
const items = [
  {
    id: 'fixture-burger',
    name: 'Harbor double burger',
    description: 'Two grilled patties, cheddar, pickled onion, and house sauce.',
    price: 18.5,
    original_price: null,
    category_id: categories[0].id,
    is_featured: true,
    tags: ['popular'],
  },
  {
    id: 'fixture-tiramisu',
    name: 'House tiramisu',
    description: 'Espresso-soaked ladyfingers, mascarpone, and cocoa.',
    price: 10.5,
    original_price: 12,
    category_id: categories[1].id,
    is_featured: true,
    tags: [],
  },
  {
    id: 'fixture-cake',
    name: 'Olive oil cake',
    description: 'Citrus cake with whipped cream and candied orange.',
    price: 9,
    original_price: null,
    category_id: categories[1].id,
    is_featured: false,
    tags: [],
  },
];
export const products: Product[] = items.map((product, position) => ({
  ...product,
  tenant_id: tenantId,
  menu_id: menu.id,
  image_url: null,
  image_urls: [],
  is_available: true,
  show_in_feed: true,
  position,
  created_at: date,
  updated_at: date,
}));
export const tiramisu = products[1];
export const photographedTiramisu: Product = {
  ...tiramisu,
  image_url: tiramisuPhoto,
  image_urls: tiramisuPhoto ? [tiramisuPhoto] : [],
};
export const details = [
  { label: 'Ingredients', text: 'Mascarpone, espresso, cocoa, ladyfingers, and eggs.' },
  { label: 'Allergens', text: 'Contains dairy, eggs, and wheat.' },
];

const optionBase = {
  group_id: 'fixture-serving',
  tenant_id: tenantId,
  is_available: true,
  translations: {},
  created_at: date,
  updated_at: date,
  price_modifier: 0,
};
const servingOptions: ProductOption[] = [
  { ...optionBase, id: 'fixture-slice', name: 'Individual', base_price: 10.5, position: 0 },
  { ...optionBase, id: 'fixture-share', name: 'To share', base_price: 16, position: 1 },
];
export const optionGroups: GroupWithOptions[] = [
  {
    id: optionBase.group_id,
    product_id: tiramisu.id,
    tenant_id: tenantId,
    name: 'Serving size',
    type: 'single',
    required: true,
    min_selections: 1,
    max_selections: 1,
    price_rule: 'fixed',
    position: 0,
    translations: {},
    created_at: date,
    updated_at: date,
    options: servingOptions,
  },
];

const states = ['pending', 'preparing', 'ready'] as const;
export const orders: (Order & { order_items: OrderItem[] })[] = states.map((status, index) => {
  const id = `fixture-order-${index + 1}`;
  const at = new Date(Date.now() - (index * 6 + 3) * 60_000).toISOString();
  const dish = products[index];
  return {
    id,
    tenant_id: tenantId,
    customer_name: ['Avery Rivera', 'Taylor Cooper', 'Harper Morgan'][index],
    customer_phone: '+16175550127',
    status,
    total: dish.price * 2,
    payment_intent_id: null,
    order_type: index === 0 ? 'dine_in' : 'pickup',
    delivery_address: null,
    location_id: null,
    tip_cents: 0,
    delivery_street: null,
    delivery_complement: null,
    delivery_zipcode: null,
    delivery_city: null,
    delivery_notes: null,
    delivery_zone_id: null,
    table_name: index === 0 ? 'Table 4' : null,
    analytics_session_id: null,
    notes: null,
    created_at: at,
    updated_at: at,
    order_items: [
      {
        id: id + '-item',
        order_id: id,
        product_id: dish.id,
        product_name: dish.name,
        quantity: 2,
        unit_price: dish.price,
        selected_options: index === 1 ? { 'Serving size': 'Individual' } : null,
        notes: index === 0 ? 'Sauce on the side.' : null,
        ingredient_modifications: null,
      },
    ],
  };
});

export function mockFetch(scenario: string | null): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method.toUpperCase() === 'GET' && url.origin === location.origin) {
      if (url.pathname === '/api/orders' && scenario?.startsWith('admin-orders')) {
        return Response.json({ orders: scenario === 'admin-orders-empty' ? [] : orders });
      }
      if (url.pathname === '/api/admin/waiter-calls' && scenario?.startsWith('admin-orders')) {
        return Response.json({ calls: [] });
      }
    }
    const message = 'This action is disabled in UI Explorer.';
    return Response.json({ error: message, message }, { status: 403 });
  };
}
