-- POS sandbox foundation. Server-only; no browser access or production dispatch.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $$ BEGIN
 IF current_database()<>'xmartmenu' OR current_user<>'xmartmenu_owner'
 OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'xmartmenu_owner'
 THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_tenant_access (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 providers text[] NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (providers <@ ARRAY['square','toast','clover','lightspeed','aloha','simphony','par','saipos']::text[])
);
CREATE TABLE IF NOT EXISTS public.pos_connections (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK (provider IN ('square','toast','clover','lightspeed','aloha','simphony','par','saipos')),
 environment text NOT NULL DEFAULT 'sandbox' CHECK (environment='sandbox'),
 location_id text NOT NULL CHECK (length(location_id) BETWEEN 1 AND 192),
 merchant_id text NOT NULL CHECK (length(merchant_id) BETWEEN 1 AND 192),
 display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 255),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 token_ciphertext text CHECK (length(token_ciphertext) BETWEEN 40 AND 12000),
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 active boolean NOT NULL DEFAULT true,
 connected_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
 CHECK (NOT active OR token_ciphertext IS NOT NULL),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,provider)
);
CREATE UNIQUE INDEX IF NOT EXISTS pos_one_active_connection ON public.pos_connections(tenant_id) WHERE active;
CREATE TABLE IF NOT EXISTS public.pos_product_mappings (
 tenant_id uuid NOT NULL,
 provider text NOT NULL,
 product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
 variation_id text NOT NULL CHECK (length(variation_id) BETWEEN 1 AND 192),
 catalog_version bigint NOT NULL CHECK (catalog_version >= 0),
 price_minor bigint NOT NULL CHECK (price_minor >= 0),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 connection_revision integer NOT NULL CHECK (connection_revision > 0),
 PRIMARY KEY (tenant_id,provider,product_id),
 FOREIGN KEY (tenant_id,provider) REFERENCES public.pos_connections(tenant_id,provider)
);
CREATE TABLE IF NOT EXISTS public.pos_order_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 provider text NOT NULL,
 order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
 connection_revision integer NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','submitted','failed','blocked')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
 lease_token uuid,
 lease_until timestamptz,
 payload jsonb CHECK (payload IS NULL OR (jsonb_typeof(payload)='object' AND octet_length(payload::text)<=65536)),
 external_id text,
 external_state text,
 fulfillment_state text,
 payment_id text,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id,provider,order_id),
 FOREIGN KEY (tenant_id,provider) REFERENCES public.pos_connections(tenant_id,provider),
 CHECK ((state='sending')=(lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS pos_pending_deliveries ON public.pos_order_deliveries(tenant_id,created_at) WHERE state IN ('pending','failed','sending');

CREATE TABLE IF NOT EXISTS public.pos_oauth_attempts (
 nonce_hash text PRIMARY KEY CHECK (nonce_hash ~ '^[a-f0-9]{64}$'),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
 session_hash text NOT NULL CHECK (session_hash ~ '^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'new' CHECK (state IN ('new','exchanging','locations','selecting','complete','failed')),
 grant_ciphertext text,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.pos_oauth_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_oauth_attempts FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.pos_assert_resource_tenant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='pos_product_mappings' THEN
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id=NEW.product_id AND tenant_id=NEW.tenant_id)
  THEN RAISE EXCEPTION 'POS resource does not belong to tenant' USING ERRCODE='23503'; END IF;
 ELSIF TG_TABLE_NAME='pos_order_deliveries' THEN
  IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id=NEW.order_id AND tenant_id=NEW.tenant_id)
  THEN RAISE EXCEPTION 'POS resource does not belong to tenant' USING ERRCODE='23503'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.pos_assert_resource_tenant() FROM PUBLIC;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pos_product_mappings'::regclass AND tgname='pos_product_tenant_guard' AND NOT tgisinternal) THEN
  CREATE TRIGGER pos_product_tenant_guard BEFORE INSERT OR UPDATE ON public.pos_product_mappings FOR EACH ROW EXECUTE FUNCTION public.pos_assert_resource_tenant();
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pos_order_deliveries'::regclass AND tgname='pos_order_tenant_guard' AND NOT tgisinternal) THEN
  CREATE TRIGGER pos_order_tenant_guard BEFORE INSERT OR UPDATE ON public.pos_order_deliveries FOR EACH ROW EXECUTE FUNCTION public.pos_assert_resource_tenant();
 END IF;
END $$;

ALTER TABLE public.pos_tenant_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_product_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_order_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_tenant_access,public.pos_connections,public.pos_product_mappings,public.pos_order_deliveries,public.pos_oauth_attempts FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON public.pos_tenant_access,public.pos_connections,public.pos_product_mappings,public.pos_order_deliveries,public.pos_oauth_attempts FROM %I',r);
  END IF;
 END LOOP;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
  REVOKE ALL ON public.pos_tenant_access,public.pos_connections,public.pos_product_mappings,public.pos_order_deliveries,public.pos_oauth_attempts FROM service_role;
  GRANT SELECT,INSERT,UPDATE ON public.pos_tenant_access,public.pos_connections,public.pos_product_mappings,public.pos_order_deliveries,public.pos_oauth_attempts TO service_role;
 END IF;
END $$;
REVOKE ALL ON public.pos_tenant_access,public.pos_connections,public.pos_product_mappings,public.pos_order_deliveries,public.pos_oauth_attempts FROM xmartmenu_runtime;
GRANT SELECT,INSERT,UPDATE ON public.pos_tenant_access,public.pos_connections,public.pos_product_mappings,public.pos_order_deliveries,public.pos_oauth_attempts TO xmartmenu_runtime;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM unnest(ARRAY['pos_tenant_access','pos_connections','pos_product_mappings','pos_order_deliveries','pos_oauth_attempts']) AS t(name)
 CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE']) AS p(name)
 WHERE NOT has_table_privilege('xmartmenu_runtime','public.'||t.name,p.name))
 OR (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
 AND relname IN ('pos_tenant_access','pos_connections','pos_product_mappings','pos_order_deliveries','pos_oauth_attempts') AND relrowsecurity)<>5
 THEN RAISE EXCEPTION 'POS schema or runtime privileges are incomplete'; END IF;
END $$;
COMMIT;
