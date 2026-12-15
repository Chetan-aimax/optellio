-- Apply this follow-up after the individual job-tracking migration.
-- It replaces only place_order_tx so that ALL newly-created lens orders get
-- A/B/C job records, even from a stale client that does not send a feature flag.

CREATE OR REPLACE FUNCTION place_order_tx(p_order JSONB)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  item_record JSONB;
  item_position INTEGER;
  unit_position INTEGER;
  job_position INTEGER := 0;
  unit_count INTEGER;
  inserted_order orders%ROWTYPE;
  final_order_number TEXT;
  short_order_number TEXT;
  sanitized_billing JSONB;
  generated_jobs JSONB := '[]'::JSONB;
BEGIN
  final_order_number := next_order_number();
  short_order_number := COALESCE(
    (NULLIF(substring(final_order_number FROM '([0-9]+)$'), ''))::BIGINT::TEXT,
    final_order_number
  );
  sanitized_billing := COALESCE(p_order->'billing', '{}'::JSONB)
    - 'billNumber' - 'billGenerated' - 'billDate';

  FOR item_record, item_position IN
    SELECT item, ordinal::INTEGER
    FROM jsonb_array_elements(COALESCE(p_order->'items', '[]'::JSONB))
      WITH ORDINALITY AS item(item, ordinal)
  LOOP
    IF item_record->>'type' IN ('Lens', 'Contact Lens', 'Sunglass Lens') THEN
      unit_count := GREATEST(1, COALESCE(NULLIF(item_record->>'quantity', '')::INTEGER, 1));
      FOR unit_position IN 1..unit_count LOOP
        job_position := job_position + 1;
        generated_jobs := generated_jobs || jsonb_build_array(jsonb_build_object(
          'id', COALESCE(p_order->>'id', 'ORDER') || '-JOB-' || job_position::TEXT,
          'code', short_order_number || optillio_job_suffix(job_position),
          'itemIndex', item_position - 1,
          'unitNumber', unit_position,
          'status', 'CREATED'
        ));
      END LOOP;
    END IF;
  END LOOP;

  INSERT INTO orders (
    id, ordernumber, customerid, customername, customerphone, customerage,
    storeid, items, prescription, billing, jobs, status, createdat,
    createdby, createdbyuserid, trackingtoken, deliverydate, deliverytime,
    deliveredat, delivereddate, deliveredtime
  ) VALUES (
    p_order->>'id', final_order_number, p_order->>'customerId',
    p_order->>'customerName', p_order->>'customerPhone', p_order->>'customerAge',
    p_order->>'storeId', COALESCE(p_order->'items', '[]'::JSONB),
    COALESCE(p_order->'prescription', '{}'::JSONB), sanitized_billing,
    generated_jobs, 'CREATED'::order_status,
    COALESCE((p_order->>'createdAt')::TIMESTAMPTZ, NOW()),
    p_order->>'createdBy', p_order->>'createdByUserId',
    COALESCE(NULLIF(p_order->>'trackingToken', ''), final_order_number),
    p_order->>'deliveryDate', p_order->>'deliveryTime', NULL, '', ''
  ) RETURNING * INTO inserted_order;

  FOR item_record IN SELECT * FROM jsonb_array_elements(COALESCE(p_order->'items', '[]'::JSONB))
  LOOP
    UPDATE inventory SET status = 'SOLD', updatedat = NOW() WHERE id = item_record->>'productId';
  END LOOP;
  RETURN to_jsonb(inserted_order);
END;
$$;
