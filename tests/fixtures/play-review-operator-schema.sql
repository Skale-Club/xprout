-- Repository-shaped tenant tables for the disposable PostgreSQL operator test.
-- Account, identity and reviewer provider DDL comes from the actual migrations.
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE TABLE public.tenants (
  id uuid PRIMARY KEY, slug text NOT NULL UNIQUE, name text NOT NULL, plan text NOT NULL,
  is_active boolean NOT NULL DEFAULT true, is_demo boolean NOT NULL DEFAULT false,
  published_at timestamptz DEFAULT now()
);
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, tenant_id uuid REFERENCES public.tenants(id), role text NOT NULL
    CHECK (role IN ('superadmin','store-admin','store-staff','customer')),
  full_name text, phone text, must_change_password boolean NOT NULL DEFAULT false
);
CREATE TABLE public.identity_google_subject_claims (
  google_sub text PRIMARY KEY, account_id uuid NOT NULL REFERENCES public.app_accounts(id)
);
CREATE TABLE public.plans (
  id uuid PRIMARY KEY, slug text NOT NULL UNIQUE, is_active boolean NOT NULL DEFAULT true, features jsonb NOT NULL,
  chat_addon_available boolean NOT NULL DEFAULT false
);
CREATE TABLE public.tenant_subscriptions (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id), plan_id uuid NOT NULL REFERENCES public.plans(id),
  status text NOT NULL CHECK (status IN ('active','cancelled','trial','past_due')),
  billing_cycle text NOT NULL CHECK (billing_cycle IN ('monthly','annual')),
  override_monthly_price numeric(10,2), override_annual_price numeric(10,2), override_transaction_fee_pct numeric(5,4),
  override_notes text, stripe_customer_id text, stripe_subscription_id text, chat_addon_override boolean,
  chat_addon_active boolean NOT NULL DEFAULT false
);
CREATE TABLE public.stripe_connections (tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id));
CREATE TABLE public.tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id), country text, currency text NOT NULL,
  orders_enabled boolean NOT NULL, direct_orders_enabled boolean NOT NULL, table_management_enabled boolean NOT NULL,
  dine_in_enabled boolean NOT NULL, pickup_enabled boolean NOT NULL, delivery_enabled boolean NOT NULL,
  item_notes_enabled boolean NOT NULL, whatsapp_orders_enabled boolean NOT NULL, whatsapp text
);
CREATE TABLE public.menus (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES public.tenants(id), name text NOT NULL,
  slug text NOT NULL, description text, language text NOT NULL, supported_languages text[] NOT NULL,
  purpose text NOT NULL, is_active boolean NOT NULL, is_default boolean NOT NULL, is_private boolean NOT NULL,
  position int NOT NULL, UNIQUE(tenant_id,slug)
);
CREATE TABLE public.categories (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  menu_id uuid REFERENCES public.menus(id), name text NOT NULL, position int NOT NULL
);
CREATE TABLE public.products (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  menu_id uuid REFERENCES public.menus(id), category_id uuid REFERENCES public.categories(id),
  name text NOT NULL, description text, price numeric(10,2) NOT NULL, position int NOT NULL
);
CREATE TABLE public.restaurant_tables (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL, position int NOT NULL
);
CREATE TABLE public.orders (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  customer_name text NOT NULL, customer_phone text NOT NULL, customer_id uuid REFERENCES public.app_accounts(id),
  customer_phone_e164 text, status text NOT NULL CHECK (status IN ('pending','preparing','done')),
  subtotal numeric(10,2), total numeric(10,2) NOT NULL, currency text, order_type text,
  table_id uuid REFERENCES public.restaurant_tables(id), table_name text, payment_intent_id text, notes text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.order_items (
  id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES public.orders(id),
  product_id uuid NOT NULL, product_name text NOT NULL, quantity int NOT NULL, unit_price numeric(10,2) NOT NULL
);
CREATE TABLE public.app_tenant_effects (tenant_id uuid NOT NULL REFERENCES public.tenants(id));
CREATE TABLE public.chat_addon_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),
  enabled boolean NOT NULL DEFAULT false, text_enabled boolean NOT NULL DEFAULT true,
  audio_enabled boolean NOT NULL DEFAULT false, audio_provider text CHECK (audio_provider IN ('whisper','deepgram')),
  openrouter_model text, openrouter_api_key text, audio_api_key text, rate_limit_per_phone_per_day int NOT NULL DEFAULT 30
);
CREATE TABLE public.chat_blocked_phones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id), phone_hash text NOT NULL
);
CREATE TABLE public.chat_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id), phone_hash text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(), last_message_at timestamptz NOT NULL DEFAULT now(),
  message_count int NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'active'
);
CREATE TABLE public.chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES public.chat_conversations(id),
  role text NOT NULL, content text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), tokens_used int
);
