-- Invoice-number integrity: allocate only at the point an invoice is issued.
--
-- This intentionally preserves every existing invoice number.  Historical GST
-- records must be corrected only through an approved, separately reviewed
-- correction process; this migration prevents new gaps caused by draft orders.

CREATE TABLE IF NOT EXISTS invoice_number_state (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  last_number BIGINT NOT NULL CHECK (last_number >= 0)
);

-- Seed at the live high-water mark.  The row is subsequently incremented in
-- the same transaction as the delivery update, so a failed transaction does
-- not consume a number.
INSERT INTO invoice_number_state (singleton, last_number)
SELECT TRUE,
  COALESCE(MAX(NULLIF(substring(billing->>'billNumber' FROM '([0-9]+)$'), '')::BIGINT), 0)
FROM orders
WHERE COALESCE(billing->>'billNumber', '') ~ '([0-9]+)$'
ON CONFLICT (singleton) DO UPDATE
SET last_number = GREATEST(invoice_number_state.last_number, EXCLUDED.last_number);

CREATE OR REPLACE FUNCTION next_invoice_number()
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE allocated_number BIGINT;
BEGIN
  UPDATE invoice_number_state
  SET last_number = last_number + 1
  WHERE singleton = TRUE
  RETURNING last_number INTO allocated_number;

  IF allocated_number IS NULL THEN
    RAISE EXCEPTION 'Invoice number state is not initialized';
  END IF;

  RETURN allocated_number::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_order_number_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE old_invoice TEXT := COALESCE(OLD.billing->>'billNumber', '');
DECLARE new_invoice TEXT := COALESCE(NEW.billing->>'billNumber', '');
BEGIN
  IF NEW.ordernumber IS DISTINCT FROM OLD.ordernumber THEN
    RAISE EXCEPTION 'Order number is immutable';
  END IF;

  IF old_invoice <> '' AND new_invoice IS DISTINCT FROM old_invoice THEN
    RAISE EXCEPTION 'Invoice number is immutable once issued';
  END IF;

  IF NEW.status <> 'DELIVERED' AND new_invoice <> '' THEN
    RAISE EXCEPTION 'An invoice number may only exist on a delivered order';
  END IF;

  IF old_invoice = '' AND new_invoice <> ''
     AND COALESCE(current_setting('optillio.invoice_assignment', TRUE), '') <> 'on' THEN
    RAISE EXCEPTION 'Invoice numbers are assigned only by the delivery transaction';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_prevent_number_mutation ON orders;
CREATE TRIGGER orders_prevent_number_mutation
BEFORE UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION prevent_order_number_mutation();

CREATE OR REPLACE FUNCTION place_order_tx(p_order jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE item_record JSONB;
DECLARE inserted_order orders%ROWTYPE;
DECLARE final_order_number TEXT;
DECLARE sanitized_billing JSONB;
BEGIN
  final_order_number := next_order_number();
  sanitized_billing := COALESCE(p_order->'billing', '{}'::jsonb)
    - 'billNumber' - 'billGenerated' - 'billDate';

  INSERT INTO orders (
    id, ordernumber, customerid, customername, customerphone, customerage,
    storeid, items, prescription, billing, status, createdat,
    createdby, createdbyuserid, trackingtoken, deliverydate, deliverytime,
    deliveredat, delivereddate, deliveredtime
  ) VALUES (
    p_order->>'id', final_order_number, p_order->>'customerId',
    p_order->>'customerName', p_order->>'customerPhone', p_order->>'customerAge',
    p_order->>'storeId', COALESCE(p_order->'items', '[]'::jsonb),
    COALESCE(p_order->'prescription', '{}'::jsonb), sanitized_billing,
    'CREATED'::order_status, COALESCE((p_order->>'createdAt')::timestamptz, NOW()),
    p_order->>'createdBy', p_order->>'createdByUserId',
    COALESCE(NULLIF(p_order->>'trackingToken', ''), final_order_number),
    p_order->>'deliveryDate', p_order->>'deliveryTime', NULL, '', ''
  ) RETURNING * INTO inserted_order;

  FOR item_record IN SELECT * FROM jsonb_array_elements(COALESCE(p_order->'items', '[]'::jsonb))
  LOOP
    UPDATE inventory SET status = 'SOLD', updatedat = NOW() WHERE id = item_record->>'productId';
  END LOOP;
  RETURN to_jsonb(inserted_order);
END;
$$;

CREATE OR REPLACE FUNCTION update_order_status_tx(
  p_order_id TEXT,
  p_status order_status,
  p_delivered_at TIMESTAMPTZ DEFAULT NULL,
  p_delivered_date TEXT DEFAULT NULL,
  p_delivered_time TEXT DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE current_order orders%ROWTYPE;
DECLARE updated_order orders%ROWTYPE;
DECLARE final_delivered_at TIMESTAMPTZ;
DECLARE next_billing JSONB;
BEGIN
  SELECT * INTO current_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', p_order_id; END IF;

  next_billing := COALESCE(current_order.billing, '{}'::jsonb);
  IF p_status = 'DELIVERED' THEN
    final_delivered_at := COALESCE(p_delivered_at, NOW());
    IF COALESCE(next_billing->>'billNumber', '') = '' THEN
      PERFORM set_config('optillio.invoice_assignment', 'on', TRUE);
      next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_number()), TRUE);
    END IF;
    next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::jsonb, TRUE);
    next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(final_delivered_at::TEXT), TRUE);
    UPDATE orders SET status = 'DELIVERED', deliveredat = final_delivered_at,
      delivereddate = COALESCE(NULLIF(p_delivered_date, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')),
      deliveredtime = COALESCE(NULLIF(p_delivered_time, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')),
      billing = next_billing WHERE id = p_order_id RETURNING * INTO updated_order;
  ELSE
    -- An issued invoice is never cleared or renumbered.
    UPDATE orders SET status = p_status, deliveredat = NULL, delivereddate = '', deliveredtime = '', billing = next_billing
    WHERE id = p_order_id RETURNING * INTO updated_order;
  END IF;
  RETURN to_jsonb(updated_order);
END;
$$;
