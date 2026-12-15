-- Critical data-integrity migration: immutable order and invoice numbers.
-- Run once against the live Supabase database before releasing the web build.

CREATE SEQUENCE IF NOT EXISTS optillio_order_number_seq AS BIGINT MINVALUE 1 START WITH 1;
CREATE SEQUENCE IF NOT EXISTS optillio_invoice_number_seq AS BIGINT MINVALUE 1 START WITH 1;

-- Seed each sequence from the largest number already issued.  The GREATEST
-- guard makes this migration safe to re-run without moving a sequence back.
DO $$
DECLARE
  max_order_num BIGINT;
  max_invoice_num BIGINT;
  current_order_num BIGINT;
  current_invoice_num BIGINT;
  target_order_num BIGINT;
  target_invoice_num BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(substring(ordernumber FROM '([0-9]+)$'), '')::BIGINT), 0)
    INTO max_order_num FROM orders WHERE ordernumber ~ '([0-9]+)$';
  SELECT COALESCE(MAX(NULLIF(substring(billing->>'billNumber' FROM '([0-9]+)$'), '')::BIGINT), 0)
    INTO max_invoice_num FROM orders WHERE COALESCE(billing->>'billNumber', '') ~ '([0-9]+)$';

  SELECT last_value INTO current_order_num FROM optillio_order_number_seq;
  SELECT last_value INTO current_invoice_num FROM optillio_invoice_number_seq;
  target_order_num := GREATEST(max_order_num, current_order_num);
  target_invoice_num := GREATEST(max_invoice_num, current_invoice_num);

  PERFORM setval('optillio_order_number_seq', GREATEST(target_order_num, 1), target_order_num > 0);
  PERFORM setval('optillio_invoice_number_seq', GREATEST(target_invoice_num, 1), target_invoice_num > 0);
END;
$$;

CREATE OR REPLACE FUNCTION next_order_number()
RETURNS TEXT AS $$
BEGIN
  RETURN 'OPT-ORD-' || LPAD(nextval('optillio_order_number_seq')::TEXT, 6, '0');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION next_invoice_number()
RETURNS TEXT AS $$
BEGIN
  RETURN nextval('optillio_invoice_number_seq')::TEXT;
END;
$$ LANGUAGE plpgsql;

-- The former resequencing routine is intentionally replaced by a no-op.
-- Existing numbers remain exactly as recorded; gaps are expected and valid.
CREATE OR REPLACE FUNCTION resequence_delivered_invoice_numbers_tx()
RETURNS VOID AS $$
BEGIN
  RETURN;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_order_number_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.ordernumber IS DISTINCT FROM OLD.ordernumber THEN
    RAISE EXCEPTION 'Order number is immutable';
  END IF;
  IF COALESCE(OLD.billing->>'billNumber', '') <> ''
     AND COALESCE(NEW.billing->>'billNumber', '') IS DISTINCT FROM COALESCE(OLD.billing->>'billNumber', '') THEN
    RAISE EXCEPTION 'Invoice number is immutable once issued';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_prevent_number_mutation ON orders;
CREATE TRIGGER orders_prevent_number_mutation
BEFORE UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION prevent_order_number_mutation();

CREATE OR REPLACE FUNCTION update_order_status_tx(
    p_order_id TEXT,
    p_status order_status,
    p_delivered_at TIMESTAMPTZ DEFAULT NULL,
    p_delivered_date TEXT DEFAULT NULL,
    p_delivered_time TEXT DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    current_order orders%ROWTYPE;
    updated_order orders%ROWTYPE;
    final_delivered_at TIMESTAMPTZ;
    final_delivered_date TEXT;
    final_delivered_time TEXT;
    next_billing JSONB;
BEGIN
    SELECT * INTO current_order FROM orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', p_order_id; END IF;

    next_billing := COALESCE(current_order.billing, '{}'::jsonb);
    IF p_status = 'DELIVERED' THEN
        final_delivered_at := COALESCE(p_delivered_at, NOW());
        final_delivered_date := COALESCE(NULLIF(p_delivered_date, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'));
        final_delivered_time := COALESCE(NULLIF(p_delivered_time, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM'));
        IF COALESCE(next_billing->>'billNumber', '') = '' THEN
            next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_number()), true);
        END IF;
        next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::jsonb, true);
        next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(final_delivered_at::TEXT), true);
        UPDATE orders SET status = 'DELIVERED', deliveredat = final_delivered_at,
          delivereddate = final_delivered_date, deliveredtime = final_delivered_time, billing = next_billing
          WHERE id = p_order_id RETURNING * INTO updated_order;
    ELSE
        -- Do not clear an already-issued invoice when status changes.
        UPDATE orders SET status = p_status, deliveredat = NULL, delivereddate = '', deliveredtime = '', billing = next_billing
          WHERE id = p_order_id RETURNING * INTO updated_order;
    END IF;
    RETURN to_jsonb(updated_order);
END;
$$ LANGUAGE plpgsql;
