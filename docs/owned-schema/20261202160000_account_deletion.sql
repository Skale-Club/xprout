-- Separately reviewed account erasure. No accounts are changed by this migration.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $guard$ BEGIN
  IF current_database()<>'xmartmenu' OR current_user<>'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $guard$;

CREATE TABLE IF NOT EXISTS public.app_account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid REFERENCES public.app_accounts(id) ON DELETE RESTRICT,
  source text NOT NULL CHECK(source IN ('session','support')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  verified_by uuid REFERENCES public.app_accounts(id) ON DELETE SET NULL,
  plan_id uuid,
  plan_hash text,
  plan_session_hash text,
  plan_expires_at timestamptz,
  fulfilled_at timestamptz,
  receipt jsonb,
  CHECK((fulfilled_at IS NULL AND subject_id IS NOT NULL AND receipt IS NULL)
     OR (fulfilled_at IS NOT NULL AND subject_id IS NULL AND receipt IS NOT NULL)),
  CHECK(num_nonnulls(plan_id,plan_hash,plan_session_hash,plan_expires_at) IN (0,4))
);
CREATE UNIQUE INDEX IF NOT EXISTS app_account_deletion_one_open
  ON public.app_account_deletion_requests(subject_id) WHERE fulfilled_at IS NULL;
ALTER TABLE public.app_account_deletion_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_account_deletion_requests FROM PUBLIC,xmartmenu_runtime,xmartmenu_staging_reader;

-- All runtime writes are through narrowly scoped definer functions. Both
-- submission and review recheck the live browser session, even if the app
-- already checked it. No MCP or staff token can act as a support operator.
CREATE OR REPLACE FUNCTION public.xprout_browser_session_role(actor uuid,session_hash text)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE p.role WHEN 'admin' THEN 'store-admin' WHEN 'super-admin' THEN 'superadmin' ELSE p.role END
  FROM public.profiles p
  JOIN public.app_accounts a ON a.id=p.id
  JOIN public.app_sessions s ON s.user_id=a.id AND s.session_version=a.session_version
  JOIN public.app_identity_bindings b ON b.user_id=a.id AND b.project_id=s.project_id AND b.subject=s.subject
  WHERE a.id=actor AND s.token_hash=session_hash AND s.expires_at>clock_timestamp()
    AND a.disabled_at IS NULL AND b.disabled_at IS NULL AND NOT coalesce(p.must_change_password,false)
$$;

CREATE OR REPLACE FUNCTION public.account_deletion_request(actor uuid,session_hash text,support_subject uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor_role text;
  target uuid := coalesce(support_subject,actor);
  request_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('xmartmenu-account-authority',0));
  actor_role := public.xprout_browser_session_role(actor,session_hash);
  IF actor_role IS NULL THEN RAISE EXCEPTION 'Current browser session required' USING ERRCODE='P0D01'; END IF;
  IF support_subject IS NOT NULL AND (actor_role<>'superadmin' OR support_subject=actor)
  THEN RAISE EXCEPTION 'Support operator required' USING ERRCODE='P0D03'; END IF;
  IF support_subject IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.app_sessions s
    WHERE s.user_id=actor AND s.token_hash=session_hash AND s.authenticated_at>clock_timestamp()-interval '15 minutes')
  THEN RAISE EXCEPTION 'Sign in again to confirm support authority' USING ERRCODE='P0D01'; END IF;
  PERFORM 1 FROM public.app_accounts a JOIN public.profiles p ON p.id=a.id
    WHERE a.id=target AND p.role IN ('customer','store-admin','store-staff','admin') FOR UPDATE OF a,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE='P0D04'; END IF;
  INSERT INTO public.app_account_deletion_requests(subject_id,source,verified_by)
    VALUES(target,CASE WHEN support_subject IS NULL THEN 'session' ELSE 'support' END,
      CASE WHEN support_subject IS NOT NULL THEN actor END)
    ON CONFLICT(subject_id) WHERE fulfilled_at IS NULL DO NOTHING RETURNING id INTO request_id;
  IF request_id IS NULL THEN
    SELECT id INTO STRICT request_id FROM public.app_account_deletion_requests WHERE subject_id=target AND fulfilled_at IS NULL;
  END IF;
  RETURN jsonb_build_object('id',request_id,'status','requested');
END $$;

CREATE OR REPLACE FUNCTION public.account_deletion_queue(actor uuid,session_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.xprout_browser_session_role(actor,session_hash) IS DISTINCT FROM 'superadmin'
  THEN RAISE EXCEPTION 'Support operator required' USING ERRCODE='P0D03'; END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.requested_at,r.id) FROM (
    SELECT d.id,d.subject_id,d.source,d.requested_at,p.role,p.tenant_id
    FROM public.app_account_deletion_requests d JOIN public.profiles p ON p.id=d.subject_id
    WHERE d.fulfilled_at IS NULL ORDER BY d.requested_at,d.id LIMIT 100
  )r),'[]'::jsonb);
END $$;

-- Provider links and contacts belong to an account, not to the restaurant's
-- catalogue. Use only full normalized numbers associated with a unique native
-- phone binding. Never use a last-digits key or touch an order linked elsewhere.
CREATE OR REPLACE FUNCTION public.account_deletion_review(actor uuid,session_hash text,request_id uuid,reviewed_plan uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  deletion public.app_account_deletion_requests%ROWTYPE;
  subject public.profiles%ROWTYPE;
  target uuid;
  phone_e164 text;
  phone_digits text;
  order_ids uuid[];
  chat_ids uuid[];
  contact_ids uuid[];
  access_id uuid;
  blockers text[] := '{}';
  scope jsonb;
  fingerprint text;
  review_id uuid;
  lifetime timestamptz;
  stats jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('xmartmenu-account-authority',0));
  IF public.xprout_browser_session_role(actor,session_hash) IS DISTINCT FROM 'superadmin'
  THEN RAISE EXCEPTION 'Support operator required' USING ERRCODE='P0D03'; END IF;
  -- Lock current operator authority for the remainder of this transaction.
  PERFORM 1 FROM public.app_accounts a JOIN public.profiles p ON p.id=a.id
    JOIN public.app_sessions s ON s.user_id=a.id AND s.token_hash=session_hash
    JOIN public.app_identity_bindings b ON b.user_id=a.id AND b.project_id=s.project_id AND b.subject=s.subject
    WHERE a.id=actor FOR SHARE OF a,p,s,b;
  IF public.xprout_browser_session_role(actor,session_hash) IS DISTINCT FROM 'superadmin'
  THEN RAISE EXCEPTION 'Support operator required' USING ERRCODE='P0D03'; END IF;

  IF NOT EXISTS(SELECT 1 FROM public.app_sessions s WHERE s.user_id=actor AND s.token_hash=session_hash
      AND s.authenticated_at>clock_timestamp()-interval '15 minutes')
  THEN RAISE EXCEPTION 'Sign in again to confirm support authority' USING ERRCODE='P0D01'; END IF;

  SELECT * INTO deletion FROM public.app_account_deletion_requests WHERE id=request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE='P0D04'; END IF;
  IF deletion.fulfilled_at IS NOT NULL THEN
    RETURN jsonb_build_object('id',request_id,'status','fulfilled','receipt',deletion.receipt);
  END IF;
  target := deletion.subject_id;
  IF target=actor THEN RAISE EXCEPTION 'A different operator must review this request' USING ERRCODE='P0D03'; END IF;
  SELECT p.* INTO subject FROM public.profiles p JOIN public.app_accounts a ON a.id=p.id
    WHERE p.id=target FOR UPDATE OF p,a;
  IF NOT FOUND OR subject.role NOT IN ('customer','store-admin','store-staff','admin')
  THEN RAISE EXCEPTION 'Account changed, review again' USING ERRCODE='P0D09'; END IF;

  IF subject.role IN ('store-admin','admin') AND subject.tenant_id IS NOT NULL THEN
    PERFORM 1 FROM public.tenants t WHERE t.id=subject.tenant_id FOR SHARE;
    IF EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=subject.tenant_id AND t.is_active IS DISTINCT FROM false) THEN
      PERFORM 1 FROM public.profiles p JOIN public.app_accounts a ON a.id=p.id
        WHERE p.tenant_id=subject.tenant_id AND p.id<>target AND p.role IN ('store-admin','admin')
          AND a.disabled_at IS NULL AND NOT coalesce(p.must_change_password,false)
          AND EXISTS (
            SELECT 1 FROM public.app_sessions s JOIN public.app_identity_bindings b
              ON b.user_id=s.user_id AND b.project_id=s.project_id AND b.subject=s.subject
            WHERE s.user_id=a.id AND s.session_version=a.session_version AND s.expires_at>clock_timestamp()
              AND b.disabled_at IS NULL
          )
        ORDER BY p.id LIMIT 1 FOR SHARE OF p,a;
      IF NOT FOUND THEN blockers := array_append(blockers,'restaurant-handoff'); END IF;
    ELSIF EXISTS(SELECT 1 FROM public.tenant_subscriptions s WHERE s.tenant_id=subject.tenant_id
      AND s.status NOT IN ('cancelled','canceled','incomplete_expired','inactive'))
    THEN
      blockers := array_append(blockers,'restaurant-subscription');
    END IF;
  END IF;

  IF subject.phone IS NOT NULL AND subject.phone ~ '^\+[0-9 ()-]+$'
    AND EXISTS(SELECT 1 FROM public.app_identity_bindings b WHERE b.user_id=target AND b.provider='phone')
  THEN
    phone_digits := regexp_replace(subject.phone,'[^0-9]','','g');
    IF phone_digits ~ '^[1-9][0-9]{7,14}$' THEN
      IF EXISTS(SELECT 1 FROM public.profiles p WHERE p.id<>target AND regexp_replace(coalesce(p.phone,''),'[^0-9]','','g')=phone_digits)
      THEN blockers := array_append(blockers,'ambiguous-phone');
      ELSE phone_e164 := '+'||phone_digits;
      END IF;
    END IF;
  END IF;

  -- Lock the affected orders and cap one case's work. Business and financial
  -- rows survive, but contact, analytics attachment, and relinking facts do not.
  SELECT coalesce(array_agg(o.id ORDER BY o.id),'{}'::uuid[]) INTO order_ids FROM (
    SELECT id FROM public.orders WHERE customer_id=target
      OR (customer_id IS NULL AND customer_phone_e164=phone_e164)
    ORDER BY id LIMIT 10001 FOR UPDATE
  )o;
  IF cardinality(order_ids)>10000 THEN blockers := array_append(blockers,'large-case'); END IF;
  IF EXISTS(SELECT 1 FROM public.orders WHERE id=ANY(order_ids) AND (status IS NULL OR status NOT IN ('done','cancelled')))
  THEN blockers := array_append(blockers,'active-orders'); END IF;

  SELECT coalesce(array_agg(c.id ORDER BY c.id),'{}'::uuid[]) INTO chat_ids FROM (
    SELECT id FROM public.chat_conversations
      WHERE phone_e164 IS NOT NULL AND phone_hash=encode(sha256(convert_to(tenant_id::text||':'||phone_digits,'UTF8')),'hex')
    ORDER BY id LIMIT 10001 FOR UPDATE
  )c;
  SELECT coalesce(array_agg(f.id ORDER BY f.id),'{}'::uuid[]) INTO contact_ids FROM (
    SELECT id FROM public.page_form_submissions
      WHERE phone_e164 IS NOT NULL AND phone ~ '^\+' AND regexp_replace(phone,'[^0-9]','','g')=phone_digits
    ORDER BY id LIMIT 10001 FOR UPDATE
  )f;
  IF cardinality(chat_ids)>10000 OR cardinality(contact_ids)>10000 THEN blockers := array_append(blockers,'large-case'); END IF;

  -- The merchant must reconcile privileged, unfinished provider operations
  -- before erasure. Completed billing remains under its restaurant/accounting
  -- IDs. Personal actor IDs are severed without changing any tenant ownership.
  IF to_regclass('public.app_subscription_billing_requests') IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.app_subscription_billing_requests WHERE original_actor_id=target
      AND state NOT IN ('completed','rejected'))
  THEN blockers := array_append(blockers,'pending-provider-work'); END IF;
  IF to_regclass('public.app_stripe_oauth_attempts') IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.app_stripe_oauth_attempts WHERE original_actor_id=target
      AND (state='reconcile_required' OR (state='claimed' AND expires_at>clock_timestamp())))
  THEN blockers := array_append(blockers,'pending-provider-work'); END IF;
  IF to_regclass('public.app_blog_operations') IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.app_blog_operations WHERE actor_id=target AND status NOT IN ('completed','failed'))
  THEN blockers := array_append(blockers,'pending-provider-work'); END IF;
  -- These restricted upload/AI ledgers can reference external staging objects.
  -- Review their disposition separately if an account formerly held global access.
  IF to_regclass('public.app_tenant_operations') IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.app_tenant_operations WHERE actor_id=target)
  THEN blockers := array_append(blockers,'privileged-operation-records'); END IF;
  IF to_regclass('public.app_tenant_uploads') IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.app_tenant_uploads WHERE actor_id=target)
  THEN blockers := array_append(blockers,'privileged-operation-records'); END IF;

  SELECT id INTO access_id FROM public.access_requests WHERE user_id=target;
  stats := jsonb_build_object('orders',cardinality(order_ids),'conversations',cardinality(chat_ids),'contactForms',cardinality(contact_ids));
  scope := jsonb_build_object('target',target,'role',subject.role,'tenant',subject.tenant_id,'phone',phone_e164,
    'orderIds',order_ids,'chatIds',chat_ids,'contactIds',contact_ids,'accessRequest',access_id);
  fingerprint := encode(sha256(convert_to(scope::text,'UTF8')),'hex');

  IF reviewed_plan IS NULL THEN
    IF cardinality(blockers)=0 THEN review_id := gen_random_uuid(); lifetime := clock_timestamp()+interval '15 minutes'; END IF;
    UPDATE public.app_account_deletion_requests SET plan_id=review_id,
      plan_expires_at=lifetime,plan_hash=CASE WHEN review_id IS NOT NULL THEN fingerprint END,
      plan_session_hash=CASE WHEN review_id IS NOT NULL THEN session_hash END
      WHERE id=request_id;
    RETURN jsonb_build_object('id',request_id,'status','planned','planId',review_id,'expiresAt',lifetime,
      'affected',stats,'blockers',to_jsonb(blockers));
  END IF;

  IF deletion.plan_id IS DISTINCT FROM reviewed_plan OR deletion.plan_session_hash IS DISTINCT FROM session_hash
    OR deletion.plan_hash IS DISTINCT FROM fingerprint OR deletion.plan_expires_at<=clock_timestamp()
    OR cardinality(blockers)>0
  THEN RAISE EXCEPTION 'The plan changed or expired. Review it again.' USING ERRCODE='P0D09'; END IF;

  UPDATE public.orders SET customer_id=NULL,customer_name='',customer_phone='',customer_phone_key=NULL,
    customer_phone_e164=NULL,customer_linked_at=NULL,customer_link_method=NULL,customer_email=NULL,customer_language=NULL,
    marketing_email_opt_in=false,marketing_sms_opt_in=false,delivery_address=NULL,delivery_street=NULL,delivery_complement=NULL,
    delivery_zipcode=NULL,delivery_city=NULL,delivery_notes=NULL,notes=NULL,analytics_session_id=NULL,
    idempotency_key=NULL,request_fingerprint=NULL WHERE id=ANY(order_ids);
  UPDATE public.order_items SET notes=NULL WHERE order_id=ANY(order_ids);
  -- Anonymous menu sessions can be shared with other guests. The cleared
  -- order links remove the account attribution without erasing their activity.
  DELETE FROM public.loyalty_ledger WHERE customer_id=target;
  DELETE FROM public.chat_conversations WHERE id=ANY(chat_ids);
  IF phone_e164 IS NOT NULL THEN
    DELETE FROM public.chat_blocked_phones
      WHERE phone_hash=encode(sha256(convert_to(tenant_id::text||':'||phone_digits,'UTF8')),'hex');
  END IF;
  DELETE FROM public.page_form_submissions WHERE id=ANY(contact_ids);
  DELETE FROM public.access_requests WHERE user_id=target;
  DELETE FROM public.customer_profiles WHERE id=target;

  IF to_regclass('public.app_blog_operations') IS NOT NULL THEN
    UPDATE public.app_blog_operations SET actor_id=NULL,actor_session_hash=NULL,authenticated_at=NULL,actor_project_id=NULL,
      actor_subject=NULL,input='{}',draft_payload=NULL WHERE actor_id=target;
  END IF;
  IF to_regclass('public.app_stripe_oauth_attempts') IS NOT NULL THEN
    UPDATE public.app_stripe_oauth_attempts SET actor_id=NULL,original_actor_id=gen_random_uuid() WHERE original_actor_id=target;
  END IF;
  IF to_regclass('public.app_subscription_billing_requests') IS NOT NULL THEN
    UPDATE public.app_subscription_billing_requests SET actor_id=NULL,original_actor_id=gen_random_uuid() WHERE original_actor_id=target;
  END IF;

  -- Mark the specific request before removal of its FK target. The transaction
  -- rolls back this receipt and every data change on any unexpected constraint.
  UPDATE public.app_account_deletion_requests SET subject_id=NULL,fulfilled_at=clock_timestamp(),receipt=stats,
    plan_id=NULL,plan_hash=NULL,plan_session_hash=NULL,plan_expires_at=NULL WHERE id=request_id;
  DELETE FROM public.profiles WHERE id=target;
  DELETE FROM public.app_accounts WHERE id=target;
  -- A profile delete is itself audited by a trigger. Purge the previous and
  -- just-generated personal snapshots, retain operational records without actor.
  UPDATE public.audit_events SET actor_id=NULL WHERE actor_id=target;
  DELETE FROM public.audit_events WHERE
    (table_name IN ('app_accounts','profiles','customer_profiles') AND record_id=target::text)
    OR (table_name='access_requests' AND record_id=access_id::text)
    OR changes->>'target_user_id'=target::text;
  INSERT INTO public.audit_events(actor_id,via,table_name,record_id,action,changes)
    VALUES(actor,'server','app_account_deletion_requests',request_id::text,'update',
      jsonb_build_object('operation','fulfilled','affected',stats));
  RETURN jsonb_build_object('id',request_id,'status','fulfilled','receipt',stats);
END $$;

REVOKE ALL ON FUNCTION public.xprout_browser_session_role(uuid,text),public.account_deletion_request(uuid,text,uuid),
  public.account_deletion_queue(uuid,text),public.account_deletion_review(uuid,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.account_deletion_request(uuid,text,uuid),
  public.account_deletion_queue(uuid,text),public.account_deletion_review(uuid,text,uuid,uuid) TO xmartmenu_runtime;
DO $check$ BEGIN
  IF has_table_privilege('xmartmenu_runtime','public.app_account_deletion_requests','SELECT')
    OR NOT has_function_privilege('xmartmenu_runtime','public.account_deletion_review(uuid,text,uuid,uuid)','EXECUTE')
    OR has_function_privilege('xmartmenu_runtime','public.xprout_browser_session_role(uuid,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Account deletion privilege boundary failed'; END IF;
END $check$;
COMMIT;
