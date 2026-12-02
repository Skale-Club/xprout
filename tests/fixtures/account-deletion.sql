CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.tenants(id uuid PRIMARY KEY,is_active boolean);
CREATE TABLE public.tenant_subscriptions(tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),status text);
CREATE TABLE public.app_accounts(id uuid PRIMARY KEY,disabled_at timestamptz,session_version int NOT NULL DEFAULT 0);
CREATE TABLE public.profiles(
  id uuid PRIMARY KEY,role text NOT NULL,tenant_id uuid REFERENCES public.tenants(id),
  full_name text,phone text,must_change_password boolean NOT NULL DEFAULT false
);
CREATE TABLE public.app_identity_bindings(
  project_id text,subject text,user_id uuid NOT NULL REFERENCES public.app_accounts(id) ON DELETE CASCADE,
  provider text NOT NULL CONSTRAINT app_identity_bindings_provider_check CHECK(provider IN ('phone','google.com')),
  disabled_at timestamptz,
  binding_proof text NOT NULL DEFAULT 'native-registration' CONSTRAINT app_identity_bindings_binding_proof_check
    CHECK(binding_proof IN ('legacy-session','owned-session','native-registration','google-subject','phone-match','operator-recovery')),
  PRIMARY KEY(project_id,subject)
);
CREATE TABLE public.identity_google_subject_claims(
  google_sub text PRIMARY KEY,account_id uuid REFERENCES public.app_accounts(id) ON DELETE CASCADE
);
CREATE TABLE public.app_sessions(
  token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES public.app_accounts(id) ON DELETE CASCADE,
  session_version int NOT NULL DEFAULT 0,authenticated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '1 hour'),project_id text NOT NULL,subject text NOT NULL
);
CREATE TABLE public.app_staff_access_codes(id uuid PRIMARY KEY,recipient_user_id uuid REFERENCES public.app_accounts(id) ON DELETE CASCADE);
CREATE TABLE public.app_mcp_grants(id uuid PRIMARY KEY,user_id uuid REFERENCES public.app_accounts(id) ON DELETE CASCADE);
CREATE TABLE public.customer_profiles(id uuid PRIMARY KEY REFERENCES public.app_accounts(id) ON DELETE CASCADE);
CREATE TABLE public.menu_sessions(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id));
CREATE TABLE public.menu_events(id uuid PRIMARY KEY,session_id uuid REFERENCES public.menu_sessions(id) ON DELETE CASCADE);
CREATE TABLE public.orders(
  id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),
  customer_id uuid REFERENCES public.app_accounts(id) ON DELETE SET NULL,
  customer_name text NOT NULL DEFAULT '',customer_phone text NOT NULL DEFAULT '',
  customer_phone_key text,customer_phone_e164 text,customer_linked_at timestamptz,customer_link_method text,
  customer_email text,customer_language text,marketing_email_opt_in boolean NOT NULL DEFAULT true,
  marketing_sms_opt_in boolean NOT NULL DEFAULT true,delivery_address text,delivery_street text,
  delivery_complement text,delivery_zipcode text,delivery_city text,delivery_notes text,notes text,
  idempotency_key text,request_fingerprint text,status text NOT NULL DEFAULT 'done',total numeric NOT NULL DEFAULT 42,
  analytics_session_id uuid REFERENCES public.menu_sessions(id) ON DELETE SET NULL
);
CREATE TABLE public.order_items(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id),notes text);
CREATE TABLE public.loyalty_ledger(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),customer_id uuid NOT NULL,order_id uuid REFERENCES public.orders(id));
CREATE TABLE public.chat_conversations(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),phone_hash text NOT NULL);
CREATE TABLE public.chat_messages(id uuid PRIMARY KEY,conversation_id uuid REFERENCES public.chat_conversations(id) ON DELETE CASCADE,content text);
CREATE TABLE public.chat_blocked_phones(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),phone_hash text NOT NULL);
CREATE TABLE public.page_form_submissions(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),phone text,email text,message text);
CREATE TABLE public.access_requests(id uuid PRIMARY KEY,user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,answers jsonb);
CREATE TABLE public.audit_events(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor_id uuid,via text,table_name text,
  record_id text,action text,changes jsonb
);
CREATE FUNCTION public.fixture_profile_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.audit_events(via,table_name,record_id,action,changes)
    VALUES('sql','profiles',OLD.id::text,'delete',to_jsonb(OLD));
  RETURN NULL;
END $$;
CREATE TRIGGER fixture_profile_audit AFTER DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.fixture_profile_audit();
CREATE TABLE public.app_blog_operations(
  id uuid PRIMARY KEY,actor_id uuid REFERENCES public.app_accounts(id) ON DELETE RESTRICT,
  actor_session_hash text,authenticated_at timestamptz,actor_project_id text,actor_subject text,
  input jsonb,draft_payload jsonb,status text
);
CREATE TABLE public.app_stripe_oauth_attempts(
  id uuid PRIMARY KEY,actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  original_actor_id uuid NOT NULL,state text,expires_at timestamptz
);
CREATE TABLE public.app_subscription_billing_requests(
  id uuid PRIMARY KEY,actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  original_actor_id uuid NOT NULL,state text
);
CREATE TABLE public.app_tenant_operations(
  id uuid PRIMARY KEY,actor_id uuid REFERENCES public.app_accounts(id) ON DELETE RESTRICT
);
CREATE TABLE public.app_tenant_uploads(
  id uuid PRIMARY KEY,actor_id uuid REFERENCES public.app_accounts(id) ON DELETE RESTRICT
);
CREATE TABLE public.fixture_erasure_dependency(
  user_id uuid PRIMARY KEY REFERENCES public.app_accounts(id) ON DELETE RESTRICT
);
