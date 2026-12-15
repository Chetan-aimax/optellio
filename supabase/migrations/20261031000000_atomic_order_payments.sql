-- Serialize payment additions with the order row lock. This prevents a
-- lifecycle update or another terminal from replacing a just-added ledger row.
CREATE TABLE IF NOT EXISTS transaction_logs (
  id TEXT PRIMARY KEY,
  orderid TEXT NOT NULL,
  ordernumber TEXT,
  storeid TEXT,
  customername TEXT,
  customerphone TEXT,
  eventtype TEXT NOT NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  mode TEXT,
  type TEXT,
  paymentid TEXT,
  paymenttimestamp TIMESTAMPTZ,
  createdby TEXT,
  createdbyuserid TEXT,
  note TEXT,
  createdat TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION append_order_payment_tx(
  p_order_id TEXT,
  p_payment_id TEXT,
  p_amount NUMERIC,
  p_mode TEXT,
  p_type TEXT,
  p_timestamp TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  current_order orders%ROWTYPE;
  updated_order orders%ROWTYPE;
  next_billing JSONB;
  next_payments JSONB;
  new_payment JSONB;
  advance_paid NUMERIC := 0;
  non_advance_paid NUMERIC := 0;
  legacy_advance NUMERIC := 0;
  total_paid NUMERIC := 0;
  next_balance NUMERIC := 0;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;
  IF COALESCE(NULLIF(BTRIM(p_mode), ''), '') = '' OR COALESCE(NULLIF(BTRIM(p_type), ''), '') = '' THEN
    RAISE EXCEPTION 'Payment mode and type are required';
  END IF;

  SELECT * INTO current_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', p_order_id; END IF;

  next_billing := COALESCE(current_order.billing, '{}'::JSONB);
  new_payment := jsonb_build_object(
    'id', p_payment_id,
    'amount', p_amount,
    'mode', p_mode,
    'type', p_type,
    'timestamp', p_timestamp
  );
  next_payments := COALESCE(next_billing->'payments', '[]'::JSONB) || jsonb_build_array(new_payment);

  SELECT
    COALESCE(SUM(CASE WHEN payment->>'type' = 'ADVANCE' THEN COALESCE((payment->>'amount')::NUMERIC, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN payment->>'type' <> 'ADVANCE' THEN COALESCE((payment->>'amount')::NUMERIC, 0) ELSE 0 END), 0)
  INTO advance_paid, non_advance_paid
  FROM jsonb_array_elements(next_payments) AS payment;

  legacy_advance := COALESCE(NULLIF(next_billing->>'advance', '')::NUMERIC, 0);
  total_paid := non_advance_paid + CASE WHEN advance_paid > 0 THEN advance_paid ELSE legacy_advance END;
  next_balance := GREATEST(0, COALESCE(NULLIF(next_billing->>'total', '')::NUMERIC, 0) - total_paid);
  next_billing := jsonb_set(next_billing, '{payments}', next_payments, true);
  next_billing := jsonb_set(next_billing, '{balance}', to_jsonb(next_balance), true);
  next_billing := jsonb_set(next_billing, '{paymentMode}', to_jsonb(p_mode), true);

  UPDATE orders SET billing = next_billing WHERE id = p_order_id RETURNING * INTO updated_order;

  INSERT INTO transaction_logs (
    id, orderid, ordernumber, storeid, customername, customerphone, eventtype,
    amount, mode, type, paymentid, paymenttimestamp, createdby, createdbyuserid, note, createdat
  ) VALUES (
    'TXN-' || EXTRACT(EPOCH FROM clock_timestamp())::BIGINT || '-' || SUBSTRING(MD5(RANDOM()::TEXT), 1, 6),
    updated_order.id, updated_order.ordernumber, updated_order.storeid,
    updated_order.customername, updated_order.customerphone, 'PAYMENT_ADDED',
    p_amount, p_mode, p_type, p_payment_id, p_timestamp,
    updated_order.createdby, updated_order.createdbyuserid, 'Payment added to order ledger.', NOW()
  );

  RETURN to_jsonb(updated_order);
END;
$$;
