-- In-app content reports. Reporters' contact details and message bodies are not copied.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $guard$ BEGIN
  IF current_database()<>'xmartmenu' OR current_user<>'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database())<>'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $guard$;

CREATE TABLE IF NOT EXISTS public.app_content_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('merchant','menu','assistant')),
  menu_id uuid REFERENCES public.menus(id) ON DELETE CASCADE,
  message_id uuid REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK(reason IN ('harmful','misleading','other')),
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','action-taken','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.app_accounts(id) ON DELETE SET NULL,
  CHECK((kind='menu')=(menu_id IS NOT NULL) AND (kind='assistant')=(message_id IS NOT NULL)),
  CHECK((status='open')=(reviewed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS app_content_reports_one_open
  ON public.app_content_reports(tenant_id,kind,coalesce(menu_id,message_id,tenant_id),reason) WHERE status='open';
CREATE INDEX IF NOT EXISTS app_content_reports_inbox ON public.app_content_reports(created_at,id) WHERE status='open';
ALTER TABLE public.app_content_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_content_reports FROM PUBLIC,xmartmenu_runtime,xmartmenu_staging_reader;

CREATE OR REPLACE FUNCTION public.content_report_submit(tenant_slug text,report_kind text,target uuid,report_reason text,phone_digits text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE selected_tenant uuid;
BEGIN
  SELECT id INTO selected_tenant FROM public.tenants t WHERE t.slug=tenant_slug AND t.is_active=true;
  IF selected_tenant IS NULL THEN RETURN false; END IF;
  IF report_reason IS NULL OR report_reason NOT IN ('harmful','misleading','other') THEN RETURN false; END IF;
  IF report_kind='menu' THEN
    IF NOT EXISTS(SELECT 1 FROM public.menus m WHERE m.id=target AND m.tenant_id=selected_tenant AND m.is_active=true)
    THEN RETURN false; END IF;
  ELSIF report_kind='assistant' THEN
    IF phone_digits IS NULL OR phone_digits !~ '^[1-9][0-9]{7,14}$' THEN RETURN false; END IF;
    IF NOT EXISTS(
      SELECT 1 FROM public.chat_messages m JOIN public.chat_conversations c ON c.id=m.conversation_id
        WHERE m.id=target AND m.role='assistant' AND c.tenant_id=selected_tenant
          AND c.phone_hash=encode(sha256(convert_to(selected_tenant::text||':'||phone_digits,'UTF8')),'hex')
    ) THEN RETURN false; END IF;
  ELSIF report_kind IS DISTINCT FROM 'merchant' OR target IS NOT NULL THEN RETURN false;
  END IF;

  INSERT INTO public.app_content_reports(tenant_id,kind,menu_id,message_id,reason)
    VALUES(selected_tenant,report_kind,CASE WHEN report_kind='menu' THEN target END,
      CASE WHEN report_kind='assistant' THEN target END,report_reason)
    ON CONFLICT DO NOTHING;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.content_report_queue(actor uuid,session_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.xprout_browser_session_role(actor,session_hash) IS DISTINCT FROM 'superadmin'
  THEN RAISE EXCEPTION 'Platform moderator required' USING ERRCODE='P0D03'; END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at,r.id) FROM (
    SELECT report.id,report.tenant_id,t.slug tenant_slug,t.name tenant_name,report.kind,report.reason,report.created_at,
      m.name menu_name,m.slug menu_slug,left(cm.content,1200) assistant_excerpt
    FROM public.app_content_reports report JOIN public.tenants t ON t.id=report.tenant_id
    LEFT JOIN public.menus m ON m.id=report.menu_id
    LEFT JOIN public.chat_messages cm ON cm.id=report.message_id
    WHERE report.status='open' ORDER BY report.created_at,report.id LIMIT 100
  )r),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.content_report_resolve(actor uuid,session_hash text,report_id uuid,decision text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('xmartmenu-account-authority',0));
  IF public.xprout_browser_session_role(actor,session_hash) IS DISTINCT FROM 'superadmin'
  THEN RAISE EXCEPTION 'Platform moderator required' USING ERRCODE='P0D03'; END IF;
  IF decision IS NULL OR decision NOT IN ('action-taken','dismissed') THEN RETURN false; END IF;
  UPDATE public.app_content_reports SET status=decision,reviewed_at=clock_timestamp(),reviewed_by=actor
    WHERE id=report_id AND status='open' RETURNING id INTO changed;
  IF changed IS NULL THEN RETURN false; END IF;
  INSERT INTO public.audit_events(actor_id,via,table_name,record_id,action,changes)
    VALUES(actor,'server','app_content_reports',report_id::text,'update',jsonb_build_object('resolution',decision));
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.content_report_submit(text,text,uuid,text,text),
  public.content_report_queue(uuid,text),public.content_report_resolve(uuid,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.content_report_submit(text,text,uuid,text,text),
  public.content_report_queue(uuid,text),public.content_report_resolve(uuid,text,uuid,text) TO xmartmenu_runtime;
DO $check$ BEGIN
  IF has_table_privilege('xmartmenu_runtime','public.app_content_reports','SELECT')
    OR NOT has_function_privilege('xmartmenu_runtime','public.content_report_submit(text,text,uuid,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Content report privilege boundary failed'; END IF;
END $check$;
COMMIT;
