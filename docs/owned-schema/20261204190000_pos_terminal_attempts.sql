-- Reserve one card-present tender per counter order and retain its provider evidence.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $$ BEGIN
  IF current_database() <> 'xmartmenu' OR current_user <> 'xmartmenu_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'xmartmenu_owner'
  THEN RAISE EXCEPTION 'Exact owned database and owner required'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.pos_terminal_attempts (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  location_id uuid NOT NULL,
  reader_id text NOT NULL CHECK (reader_id ~ '^tmr_[A-Za-z0-9]{1,124}$'),
  stripe_location_id text NOT NULL CHECK (stripe_location_id ~ '^tml_[A-Za-z0-9]{1,124}$'),
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 50 AND 99999999),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','starting','reader','declined','paid','canceled')),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  provider_intent_id text UNIQUE CHECK (provider_intent_id ~ '^pi_[A-Za-z0-9]{1,124}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  command_at timestamptz,
  submitted_at timestamptz,
  confirmed_at timestamptz,
  FOREIGN KEY (location_id,tenant_id) REFERENCES public.locations(id,tenant_id),
  CHECK ((provider_intent_id IS NULL) = (command_at IS NULL)
    AND (provider_intent_id IS NULL) = (generation = 0)),
  CHECK ((state = 'paid') = (confirmed_at IS NOT NULL)),
  CHECK (state <> 'declined' OR submitted_at IS NOT NULL),
  CHECK (CASE state
    WHEN 'reserved' THEN started_at IS NULL AND provider_intent_id IS NULL
    WHEN 'starting' THEN started_at IS NOT NULL AND provider_intent_id IS NULL
    WHEN 'canceled' THEN (started_at IS NULL) = (provider_intent_id IS NULL)
    ELSE started_at IS NOT NULL AND provider_intent_id IS NOT NULL
  END),
  CHECK (submitted_at IS NULL OR (command_at IS NOT NULL AND submitted_at >= command_at))
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_terminal_attempts_active_reader
  ON public.pos_terminal_attempts (reader_id) WHERE state IN ('starting','reader','declined');
CREATE INDEX IF NOT EXISTS pos_terminal_attempts_location
  ON public.pos_terminal_attempts (tenant_id,location_id,created_at,order_id);

CREATE OR REPLACE FUNCTION public.guard_pos_terminal_attempt_evidence()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.state IN ('paid','canceled') THEN
    RAISE EXCEPTION 'Completed Terminal payment evidence is immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.order_id,NEW.tenant_id,NEW.location_id,NEW.reader_id,NEW.stripe_location_id,NEW.amount_minor,NEW.created_at)
    IS DISTINCT FROM
    ROW(OLD.order_id,OLD.tenant_id,OLD.location_id,OLD.reader_id,OLD.stripe_location_id,OLD.amount_minor,OLD.created_at)
    OR (OLD.provider_intent_id IS NOT NULL AND NEW.provider_intent_id IS DISTINCT FROM OLD.provider_intent_id)
    OR (OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at)
  THEN RAISE EXCEPTION 'Terminal payment scope and provider evidence are immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_pos_terminal_attempt_evidence ON public.pos_terminal_attempts;
CREATE TRIGGER guard_pos_terminal_attempt_evidence BEFORE UPDATE OR DELETE ON public.pos_terminal_attempts
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_terminal_attempt_evidence();

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pos_terminal_reserved boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_terminal_tender_exclusive') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_terminal_tender_exclusive CHECK (
      NOT pos_terminal_reserved OR (customer_id IS NULL AND table_id IS NULL AND pos_table_check_id IS NULL
        AND payment_intent_id IS NULL AND cash_collection_id IS NULL)
    );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_pos_terminal_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE attempt public.pos_terminal_attempts%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.pos_terminal_reserved THEN
      RAISE EXCEPTION 'Create a counter order before reserving its Terminal tender' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT OLD.pos_terminal_reserved AND NOT NEW.pos_terminal_reserved THEN RETURN NEW; END IF;
  IF NOT NEW.pos_terminal_reserved OR
    ROW(NEW.id,NEW.tenant_id,NEW.location_id,NEW.order_type,NEW.currency,NEW.total,NEW.subtotal,
        NEW.tip_cents,NEW.delivery_fee_cents,NEW.discount_cents,NEW.tax_cents,NEW.promo_code)
    IS DISTINCT FROM
    ROW(OLD.id,OLD.tenant_id,OLD.location_id,OLD.order_type,OLD.currency,OLD.total,OLD.subtotal,
        OLD.tip_cents,OLD.delivery_fee_cents,OLD.discount_cents,OLD.tax_cents,OLD.promo_code)
  THEN RAISE EXCEPTION 'Reserved Terminal order scope and totals are immutable' USING ERRCODE='23514'; END IF;

  IF OLD.pos_terminal_reserved AND OLD.status IS NOT DISTINCT FROM NEW.status
    AND OLD.payment_confirmed_at IS NOT DISTINCT FROM NEW.payment_confirmed_at THEN RETURN NEW; END IF;

  SELECT a.* INTO attempt FROM public.pos_terminal_attempts a
    WHERE a.order_id=OLD.id AND a.tenant_id=OLD.tenant_id AND a.location_id=OLD.location_id;
  IF FOUND THEN
    IF NOT OLD.pos_terminal_reserved AND attempt.state='reserved'
      AND OLD.status='awaiting_payment' AND NEW.status='awaiting_payment'
      AND OLD.payment_confirmed_at IS NULL AND NEW.payment_confirmed_at IS NULL THEN RETURN NEW; END IF;
    IF OLD.pos_terminal_reserved AND OLD.status='awaiting_payment' AND OLD.payment_confirmed_at IS NULL THEN
      IF (attempt.state='paid' AND NEW.status='paid' AND NEW.payment_confirmed_at=attempt.confirmed_at)
        OR (attempt.state='canceled' AND NEW.status='cancelled' AND NEW.payment_confirmed_at IS NULL)
      THEN RETURN NEW; END IF;
    END IF;
    IF OLD.pos_terminal_reserved AND attempt.state='paid'
      AND OLD.payment_confirmed_at=attempt.confirmed_at AND NEW.payment_confirmed_at=attempt.confirmed_at
      AND ((OLD.status='paid' AND NEW.status='preparing') OR (OLD.status='preparing' AND NEW.status='ready')
        OR (OLD.status='ready' AND NEW.status='done'))
    THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'A Terminal order requires its recorded payment outcome' USING ERRCODE='23514';
END;
$$;

DROP TRIGGER IF EXISTS guard_pos_terminal_order ON public.orders;
CREATE TRIGGER guard_pos_terminal_order BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_terminal_order();

CREATE OR REPLACE FUNCTION public.reserve_pos_terminal_attempt(
  order_tenant uuid, order_location uuid, target_order uuid, target_reader text, provider_location text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE sale public.orders%ROWTYPE;
DECLARE amount numeric;
BEGIN
  IF target_reader IS NULL OR target_reader !~ '^tmr_[A-Za-z0-9]{1,124}$'
    OR provider_location IS NULL OR provider_location !~ '^tml_[A-Za-z0-9]{1,124}$' THEN RETURN 'invalid'; END IF;

  SELECT o.* INTO sale FROM public.orders o
    JOIN public.locations l ON l.id=o.location_id AND l.tenant_id=o.tenant_id AND l.is_active
    JOIN public.tenants t ON t.id=o.tenant_id AND t.is_active
    WHERE o.id=target_order AND o.tenant_id=order_tenant AND o.location_id=order_location
    FOR UPDATE OF o FOR SHARE OF l,t;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF sale.pos_terminal_reserved THEN
    IF EXISTS (SELECT 1 FROM public.pos_terminal_attempts a WHERE a.order_id=sale.id
      AND a.tenant_id=order_tenant AND a.location_id=order_location) THEN RETURN 'ok'; END IF;
    RETURN 'invalid';
  END IF;

  amount := sale.total * 100;
  IF sale.status IS DISTINCT FROM 'awaiting_payment' OR sale.order_type IS DISTINCT FROM 'pickup'
    OR upper(sale.currency) IS DISTINCT FROM 'USD' OR sale.customer_id IS NOT NULL OR sale.table_id IS NOT NULL
    OR sale.pos_table_check_id IS NOT NULL OR sale.payment_intent_id IS NOT NULL OR sale.cash_collection_id IS NOT NULL
    OR sale.payment_confirmed_at IS NOT NULL OR amount IS NULL OR amount NOT BETWEEN 50 AND 99999999
    OR amount <> trunc(amount) THEN RETURN 'invalid'; END IF;

  INSERT INTO public.pos_terminal_attempts (order_id,tenant_id,location_id,reader_id,stripe_location_id,amount_minor)
    VALUES (sale.id,order_tenant,order_location,target_reader,provider_location,amount::integer);
  -- A new order-row version forces competing tender writers to see the reservation.
  UPDATE public.orders SET pos_terminal_reserved=true WHERE id=sale.id;
  RETURN 'ok';
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_pos_terminal_attempt(
  order_tenant uuid, order_location uuid, target_order uuid, operation text, expected_generation integer, intent text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE attempt public.pos_terminal_attempts%ROWTYPE;
DECLARE now_at timestamptz;
BEGIN
  IF operation IS NULL OR operation NOT IN ('start','attach','mark_submitted','decline','retry','paid','cancel_reserved','provider_canceled')
    OR expected_generation IS NULL OR expected_generation < 0 THEN RETURN 'invalid'; END IF;
  IF operation IN ('attach','mark_submitted','decline','paid','provider_canceled')
    AND (intent IS NULL OR intent !~ '^pi_[A-Za-z0-9]{1,124}$') THEN RETURN 'invalid'; END IF;

  -- Keep the order and attempt lock sequence identical to the reservation path.
  PERFORM 1 FROM public.orders o
    WHERE o.id=target_order AND o.tenant_id=order_tenant AND o.location_id=order_location AND o.pos_terminal_reserved
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  SELECT a.* INTO attempt FROM public.pos_terminal_attempts a
    WHERE a.order_id=target_order AND a.tenant_id=order_tenant AND a.location_id=order_location FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF intent IS NOT NULL AND attempt.provider_intent_id IS NOT NULL
    AND intent IS DISTINCT FROM attempt.provider_intent_id THEN RETURN 'intent_conflict'; END IF;
  IF expected_generation <> attempt.generation THEN RETURN 'ok'; END IF;

  now_at := clock_timestamp();
  CASE operation
    WHEN 'start' THEN
      IF attempt.state <> 'reserved' THEN RETURN 'ok'; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('pos_terminal_reader:' || attempt.reader_id,0));
      IF EXISTS (SELECT 1 FROM public.pos_terminal_attempts a
        WHERE a.reader_id=attempt.reader_id AND a.state IN ('starting','reader','declined')) THEN RETURN 'reader_busy'; END IF;
      BEGIN
        UPDATE public.pos_terminal_attempts SET state='starting',started_at=now_at WHERE order_id=target_order;
      EXCEPTION WHEN unique_violation THEN
        RETURN 'reader_busy';
      END;
    WHEN 'attach' THEN
      IF attempt.state = 'starting' THEN
        UPDATE public.pos_terminal_attempts SET state='reader',provider_intent_id=intent,generation=1,command_at=now_at
          WHERE order_id=target_order;
      END IF;
    WHEN 'mark_submitted' THEN
      IF attempt.state='reader' AND attempt.provider_intent_id=intent AND attempt.submitted_at IS NULL THEN
        UPDATE public.pos_terminal_attempts SET submitted_at=now_at WHERE order_id=target_order;
      END IF;
    WHEN 'decline' THEN
      IF attempt.state='reader' AND attempt.provider_intent_id=intent AND attempt.submitted_at IS NOT NULL THEN
        UPDATE public.pos_terminal_attempts SET state='declined' WHERE order_id=target_order;
      END IF;
    WHEN 'retry' THEN
      IF attempt.state='declined' THEN
        UPDATE public.pos_terminal_attempts SET state='reader',generation=attempt.generation+1,
          command_at=now_at,submitted_at=NULL WHERE order_id=target_order;
      END IF;
    WHEN 'paid' THEN
      IF attempt.state IN ('reader','declined') AND attempt.provider_intent_id=intent THEN
        UPDATE public.pos_terminal_attempts SET state='paid',confirmed_at=now_at WHERE order_id=target_order;
        UPDATE public.orders SET status='paid',payment_confirmed_at=now_at,updated_at=now_at
          WHERE id=target_order AND status='awaiting_payment';
        IF NOT FOUND THEN RAISE EXCEPTION 'Terminal order is no longer pending' USING ERRCODE='23514'; END IF;
      END IF;
    WHEN 'cancel_reserved','provider_canceled' THEN
      IF (operation='cancel_reserved' AND attempt.state='reserved')
        OR (operation='provider_canceled' AND attempt.state IN ('reader','declined') AND attempt.provider_intent_id=intent)
      THEN
        UPDATE public.pos_terminal_attempts SET state='canceled' WHERE order_id=target_order;
        UPDATE public.orders SET status='cancelled',updated_at=now_at WHERE id=target_order AND status='awaiting_payment';
        IF NOT FOUND THEN RAISE EXCEPTION 'Terminal order is no longer pending' USING ERRCODE='23514'; END IF;
      END IF;
  END CASE;
  RETURN 'ok';
END;
$$;

ALTER TABLE public.pos_terminal_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_terminal_attempts FROM PUBLIC, xmartmenu_runtime;
GRANT SELECT ON public.pos_terminal_attempts TO xmartmenu_runtime;
GRANT SELECT (pos_terminal_reserved) ON public.orders TO xmartmenu_runtime;
REVOKE ALL ON FUNCTION public.guard_pos_terminal_order(),public.guard_pos_terminal_attempt_evidence()
  FROM PUBLIC, xmartmenu_runtime;
REVOKE ALL ON FUNCTION public.reserve_pos_terminal_attempt(uuid,uuid,uuid,text,text),
  public.transition_pos_terminal_attempt(uuid,uuid,uuid,text,integer,text) FROM PUBLIC, xmartmenu_runtime;
GRANT EXECUTE ON FUNCTION public.reserve_pos_terminal_attempt(uuid,uuid,uuid,text,text),
  public.transition_pos_terminal_attempt(uuid,uuid,uuid,text,integer,text) TO xmartmenu_runtime;

DO $$
DECLARE browser_role name;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON public.pos_terminal_attempts FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.guard_pos_terminal_order(),public.guard_pos_terminal_attempt_evidence() FROM %I', browser_role);
    EXECUTE format('REVOKE ALL ON FUNCTION public.reserve_pos_terminal_attempt(uuid,uuid,uuid,text,text),
      public.transition_pos_terminal_attempt(uuid,uuid,uuid,text,integer,text) FROM %I', browser_role);
  END LOOP;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.pos_terminal_attempts'::regclass)
    OR NOT has_table_privilege('xmartmenu_runtime','public.pos_terminal_attempts','SELECT')
    OR has_table_privilege('xmartmenu_runtime','public.pos_terminal_attempts','INSERT,UPDATE,DELETE,TRUNCATE')
    OR COALESCE(has_table_privilege(to_regrole('authenticated')::oid,'public.pos_terminal_attempts','SELECT'), false)
    OR COALESCE(has_function_privilege(to_regrole('authenticated')::oid,'public.transition_pos_terminal_attempt(uuid,uuid,uuid,text,integer,text)','EXECUTE'), false)
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND tgname='guard_pos_terminal_order' AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pos_terminal_attempts'::regclass
      AND tgname='guard_pos_terminal_attempt_evidence' AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_terminal_tender_exclusive' AND convalidated)
    OR NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='public.pos_terminal_attempts_active_reader'::regclass
      AND indisvalid AND indisunique AND indpred IS NOT NULL)
  THEN RAISE EXCEPTION 'Terminal tender privileges or payment exclusion are invalid'; END IF;
END $$;
COMMIT;
