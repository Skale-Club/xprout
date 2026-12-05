-- Reserve one simulated Pix tender per BRL counter order and retain its evidence.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_pix_attempts (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  location_id uuid NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','creating','pending','paid','expired','canceled')),
  charge_id text UNIQUE CHECK (charge_id ~ '^pxs_[a-f0-9]{32}$'),
  payload text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  confirmed_at timestamptz,
  FOREIGN KEY (location_id,tenant_id) REFERENCES public.locations(id,tenant_id),
  CHECK ((charge_id IS NULL) = (payload IS NULL) AND (charge_id IS NULL) = (expires_at IS NULL)),
  CHECK (payload IS NULL OR payload = 'XPROUT-PIX-TEST:' || charge_id),
  CHECK (expires_at IS NULL OR (isfinite(expires_at) AND expires_at >= date_trunc('milliseconds',created_at))),
  CHECK ((state = 'paid') = (confirmed_at IS NOT NULL)),
  CHECK (confirmed_at IS NULL OR (isfinite(confirmed_at) AND confirmed_at BETWEEN date_trunc('milliseconds',created_at) AND expires_at)),
  CHECK (CASE state
    WHEN 'reserved' THEN charge_id IS NULL
    WHEN 'creating' THEN charge_id IS NULL
    WHEN 'canceled' THEN true
    ELSE charge_id IS NOT NULL
  END)
);

CREATE INDEX IF NOT EXISTS pos_pix_attempts_location
  ON public.pos_pix_attempts (tenant_id,location_id,created_at,order_id);

CREATE OR REPLACE FUNCTION public.guard_pos_pix_attempt_evidence()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.state IN ('paid','expired','canceled') THEN
    RAISE EXCEPTION 'Completed Pix payment evidence is immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.order_id,NEW.tenant_id,NEW.location_id,NEW.amount_minor,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.order_id,OLD.tenant_id,OLD.location_id,OLD.amount_minor,OLD.created_at)
    OR (OLD.charge_id IS NOT NULL AND
      ROW(NEW.charge_id,NEW.payload,NEW.expires_at) IS DISTINCT FROM ROW(OLD.charge_id,OLD.payload,OLD.expires_at))
  THEN RAISE EXCEPTION 'Pix payment scope and provider evidence are immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_pos_pix_attempt_evidence ON public.pos_pix_attempts;
CREATE TRIGGER guard_pos_pix_attempt_evidence BEFORE UPDATE OR DELETE ON public.pos_pix_attempts
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_pix_attempt_evidence();

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pos_pix_reserved boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_pix_tender_exclusive') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_pix_tender_exclusive CHECK (
      NOT pos_pix_reserved OR (NOT pos_terminal_reserved AND customer_id IS NULL AND table_id IS NULL
        AND pos_table_check_id IS NULL AND payment_intent_id IS NULL AND cash_collection_id IS NULL)
    );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_pos_pix_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE attempt public.pos_pix_attempts%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.pos_pix_reserved THEN
      RAISE EXCEPTION 'Create a counter order before reserving its Pix tender' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT OLD.pos_pix_reserved AND NOT NEW.pos_pix_reserved THEN RETURN NEW; END IF;
  IF NOT NEW.pos_pix_reserved OR
    ROW(NEW.id,NEW.tenant_id,NEW.location_id,NEW.order_type,NEW.currency,NEW.total,NEW.subtotal,
        NEW.tip_cents,NEW.delivery_fee_cents,NEW.discount_cents,NEW.tax_cents,NEW.promo_code)
    IS DISTINCT FROM
    ROW(OLD.id,OLD.tenant_id,OLD.location_id,OLD.order_type,OLD.currency,OLD.total,OLD.subtotal,
        OLD.tip_cents,OLD.delivery_fee_cents,OLD.discount_cents,OLD.tax_cents,OLD.promo_code)
  THEN RAISE EXCEPTION 'Reserved Pix order scope and totals are immutable' USING ERRCODE='23514'; END IF;

  IF OLD.pos_pix_reserved AND OLD.status IS NOT DISTINCT FROM NEW.status
    AND OLD.payment_confirmed_at IS NOT DISTINCT FROM NEW.payment_confirmed_at THEN RETURN NEW; END IF;

  SELECT a.* INTO attempt FROM public.pos_pix_attempts a
    WHERE a.order_id=OLD.id AND a.tenant_id=OLD.tenant_id AND a.location_id=OLD.location_id;
  IF FOUND THEN
    IF NOT OLD.pos_pix_reserved AND attempt.state='reserved'
      AND OLD.status='awaiting_payment' AND NEW.status='awaiting_payment'
      AND OLD.payment_confirmed_at IS NULL AND NEW.payment_confirmed_at IS NULL THEN RETURN NEW; END IF;
    IF OLD.pos_pix_reserved AND OLD.status='awaiting_payment' AND OLD.payment_confirmed_at IS NULL THEN
      IF (attempt.state='paid' AND NEW.status='paid' AND NEW.payment_confirmed_at=attempt.confirmed_at)
        OR (attempt.state IN ('expired','canceled') AND NEW.status='cancelled' AND NEW.payment_confirmed_at IS NULL)
      THEN RETURN NEW; END IF;
    END IF;
    IF OLD.pos_pix_reserved AND attempt.state='paid'
      AND OLD.payment_confirmed_at=attempt.confirmed_at AND NEW.payment_confirmed_at=attempt.confirmed_at
      AND ((OLD.status='paid' AND NEW.status='preparing') OR (OLD.status='preparing' AND NEW.status='ready')
        OR (OLD.status='ready' AND NEW.status='done'))
    THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'A Pix order requires its recorded payment outcome' USING ERRCODE='23514';
END;
$$;
DROP TRIGGER IF EXISTS guard_pos_pix_order ON public.orders;
CREATE TRIGGER guard_pos_pix_order BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_pix_order();

CREATE OR REPLACE FUNCTION public.reserve_pos_pix_attempt(order_tenant uuid, order_location uuid, target_order uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE sale public.orders%ROWTYPE;
DECLARE amount numeric;
BEGIN
  SELECT o.* INTO sale FROM public.orders o
    JOIN public.locations l ON l.id=o.location_id AND l.tenant_id=o.tenant_id AND l.is_active
    JOIN public.tenants t ON t.id=o.tenant_id AND t.is_active
    WHERE o.id=target_order AND o.tenant_id=order_tenant AND o.location_id=order_location
    FOR UPDATE OF o FOR SHARE OF l,t;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF sale.pos_pix_reserved THEN
    IF EXISTS (SELECT 1 FROM public.pos_pix_attempts a WHERE a.order_id=sale.id
      AND a.tenant_id=order_tenant AND a.location_id=order_location) THEN RETURN 'ok'; END IF;
    RETURN 'invalid';
  END IF;

  amount := sale.total * 100;
  IF sale.status IS DISTINCT FROM 'awaiting_payment' OR sale.order_type IS DISTINCT FROM 'pickup'
    OR upper(sale.currency) IS DISTINCT FROM 'BRL' OR sale.pos_terminal_reserved
    OR sale.customer_id IS NOT NULL OR sale.table_id IS NOT NULL OR sale.pos_table_check_id IS NOT NULL
    OR sale.payment_intent_id IS NOT NULL OR sale.cash_collection_id IS NOT NULL OR sale.payment_confirmed_at IS NOT NULL
    OR amount IS NULL OR amount NOT BETWEEN 1 AND 99999999 OR amount <> trunc(amount)
  THEN RETURN 'invalid'; END IF;

  INSERT INTO public.pos_pix_attempts (order_id,tenant_id,location_id,amount_minor)
    VALUES (sale.id,order_tenant,order_location,amount::integer);
  -- A new order-row version forces competing tender writers to see the reservation.
  UPDATE public.orders SET pos_pix_reserved=true WHERE id=sale.id;
  RETURN 'ok';
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_pos_pix_attempt(
  order_tenant uuid, order_location uuid, target_order uuid, operation text, provider_charge text,
  provider_payload text, provider_expiration timestamptz, provider_confirmation timestamptz
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE attempt public.pos_pix_attempts%ROWTYPE;
DECLARE final_state text;
DECLARE now_at timestamptz;
BEGIN
  IF operation IS NULL OR operation NOT IN ('start','attach','paid','expire','provider_cancel','cancel_reserved') THEN RETURN 'invalid'; END IF;
  IF operation IN ('attach','paid','expire','provider_cancel')
    AND (provider_charge IS NULL OR provider_charge !~ '^pxs_[a-f0-9]{32}$') THEN RETURN 'invalid'; END IF;
  IF operation='attach' AND (provider_payload IS DISTINCT FROM ('XPROUT-PIX-TEST:' || provider_charge)
    OR provider_expiration IS NULL OR NOT isfinite(provider_expiration)) THEN RETURN 'invalid'; END IF;
  IF operation='paid' AND (provider_confirmation IS NULL OR NOT isfinite(provider_confirmation)) THEN RETURN 'invalid'; END IF;

  PERFORM 1 FROM public.orders o
    WHERE o.id=target_order AND o.tenant_id=order_tenant AND o.location_id=order_location AND o.pos_pix_reserved
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  SELECT a.* INTO attempt FROM public.pos_pix_attempts a
    WHERE a.order_id=target_order AND a.tenant_id=order_tenant AND a.location_id=order_location FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF provider_charge IS NOT NULL AND attempt.charge_id IS NOT NULL AND provider_charge <> attempt.charge_id THEN RETURN 'conflict'; END IF;

  now_at := clock_timestamp();
  CASE operation
    WHEN 'start' THEN
      IF attempt.state='reserved' THEN UPDATE public.pos_pix_attempts SET state='creating' WHERE order_id=target_order; END IF;
    WHEN 'attach' THEN
      IF attempt.charge_id IS NOT NULL AND ROW(provider_payload,provider_expiration) IS DISTINCT FROM ROW(attempt.payload,attempt.expires_at)
      THEN RETURN 'conflict'; END IF;
      IF attempt.state='creating' THEN
        IF provider_expiration < date_trunc('milliseconds',attempt.created_at) THEN RETURN 'invalid'; END IF;
        BEGIN
          UPDATE public.pos_pix_attempts SET state='pending',charge_id=provider_charge,payload=provider_payload,
            expires_at=provider_expiration WHERE order_id=target_order;
        EXCEPTION WHEN unique_violation THEN RETURN 'conflict';
        END;
      END IF;
    WHEN 'paid' THEN
      IF attempt.state='paid' AND attempt.confirmed_at IS DISTINCT FROM provider_confirmation THEN RETURN 'conflict'; END IF;
      IF attempt.state='pending' AND attempt.charge_id=provider_charge THEN
        IF provider_confirmation < date_trunc('milliseconds',attempt.created_at)
          OR provider_confirmation > attempt.expires_at OR provider_confirmation > now_at THEN RETURN 'invalid'; END IF;
        UPDATE public.pos_pix_attempts SET state='paid',confirmed_at=provider_confirmation WHERE order_id=target_order;
        UPDATE public.orders SET status='paid',payment_confirmed_at=provider_confirmation,updated_at=now_at
          WHERE id=target_order AND status='awaiting_payment';
        IF NOT FOUND THEN RAISE EXCEPTION 'Pix order is no longer pending' USING ERRCODE='23514'; END IF;
      END IF;
    WHEN 'expire','provider_cancel','cancel_reserved' THEN
      IF (operation='cancel_reserved' AND attempt.state='reserved')
        OR (operation IN ('expire','provider_cancel') AND attempt.state='pending' AND attempt.charge_id=provider_charge)
      THEN
        final_state := CASE WHEN operation='expire' THEN 'expired' ELSE 'canceled' END;
        UPDATE public.pos_pix_attempts SET state=final_state WHERE order_id=target_order;
        UPDATE public.orders SET status='cancelled',updated_at=now_at WHERE id=target_order AND status='awaiting_payment';
        IF NOT FOUND THEN RAISE EXCEPTION 'Pix order is no longer pending' USING ERRCODE='23514'; END IF;
      END IF;
  END CASE;
  RETURN 'ok';
END;
$$;

ALTER TABLE public.pos_pix_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_pix_attempts FROM PUBLIC, xmartmenu_runtime;
GRANT SELECT ON public.pos_pix_attempts TO xmartmenu_runtime;
GRANT SELECT (pos_pix_reserved) ON public.orders TO xmartmenu_runtime;
REVOKE ALL ON FUNCTION public.guard_pos_pix_order(),public.guard_pos_pix_attempt_evidence()
  FROM PUBLIC, xmartmenu_runtime;
REVOKE ALL ON FUNCTION public.reserve_pos_pix_attempt(uuid,uuid,uuid),
  public.transition_pos_pix_attempt(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz) FROM PUBLIC, xmartmenu_runtime;
GRANT EXECUTE ON FUNCTION public.reserve_pos_pix_attempt(uuid,uuid,uuid),
  public.transition_pos_pix_attempt(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz) TO xmartmenu_runtime;

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON public.pos_pix_attempts FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.guard_pos_pix_order(),public.guard_pos_pix_attempt_evidence() FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.reserve_pos_pix_attempt(uuid,uuid,uuid),
      public.transition_pos_pix_attempt(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz) FROM %I', browser_role);
  END LOOP;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.pos_pix_attempts'::regclass)
    OR NOT has_table_privilege('xmartmenu_runtime','public.pos_pix_attempts','SELECT')
    OR has_table_privilege('xmartmenu_runtime','public.pos_pix_attempts','INSERT,UPDATE,DELETE,TRUNCATE')
    OR COALESCE(has_table_privilege(to_regrole('authenticated')::oid,'public.pos_pix_attempts','SELECT'), false)
    OR COALESCE(has_function_privilege(to_regrole('authenticated')::oid,'public.transition_pos_pix_attempt(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz)','EXECUTE'), false)
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND tgname='guard_pos_pix_order' AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pos_pix_attempts'::regclass
      AND tgname='guard_pos_pix_attempt_evidence' AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_pix_tender_exclusive' AND convalidated)
  THEN RAISE EXCEPTION 'Pix tender privileges or payment exclusion are invalid'; END IF;
END $$;
COMMIT;
