-- A single workshop pair shares the parent order's plain numeric reference.
-- Multiple pairs retain suffixes (20A, 20B, ...). This applies only to new
-- orders; existing orders and their recorded job histories are untouched.

CREATE OR REPLACE FUNCTION place_order_tx(p_order JSONB)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  item_record JSONB;
  item_position INTEGER;
  unit_position INTEGER;
  cover_position INTEGER;
  cover_count INTEGER;
  unit_count INTEGER;
  inserted_order orders%ROWTYPE;
  final_order_number TEXT;
  short_order_number TEXT;
  sanitized_billing JSONB;
  generated_jobs JSONB := '[]'::JSONB;
  lens_units JSONB := '[]'::JSONB;
  frame_units JSONB := '[]'::JSONB;
  lens_unit JSONB;
  frame_unit JSONB;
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
    unit_count := GREATEST(1, COALESCE(NULLIF(item_record->>'quantity', '')::INTEGER, 1));
    IF item_record->>'type' IN ('Lens', 'Contact Lens', 'Sunglass Lens') THEN
      FOR unit_position IN 1..unit_count LOOP
        lens_units := lens_units || jsonb_build_array(jsonb_build_object(
          'itemIndex', item_position - 1, 'unitNumber', unit_position
        ));
      END LOOP;
    ELSIF item_record->>'type' IN ('Frame', 'Sunglasses') THEN
      FOR unit_position IN 1..unit_count LOOP
        frame_units := frame_units || jsonb_build_array(jsonb_build_object(
          'itemIndex', item_position - 1, 'unitNumber', unit_position
        ));
      END LOOP;
    END IF;
  END LOOP;

  cover_count := GREATEST(jsonb_array_length(lens_units), jsonb_array_length(frame_units));
  FOR cover_position IN 1..cover_count LOOP
    lens_unit := lens_units -> (cover_position - 1);
    frame_unit := frame_units -> (cover_position - 1);
    generated_jobs := generated_jobs || jsonb_build_array(jsonb_build_object(
      'id', COALESCE(p_order->>'id', 'ORDER') || '-JOB-' || cover_position::TEXT,
      'code', short_order_number || CASE
        WHEN cover_count = 1 THEN ''
        ELSE optillio_job_suffix(cover_position)
      END,
      'itemIndex', COALESCE((lens_unit->>'itemIndex')::INTEGER, (frame_unit->>'itemIndex')::INTEGER),
      'unitNumber', COALESCE((lens_unit->>'unitNumber')::INTEGER, (frame_unit->>'unitNumber')::INTEGER),
      'lensItemIndex', CASE WHEN lens_unit IS NULL THEN NULL ELSE (lens_unit->>'itemIndex')::INTEGER END,
      'lensUnitNumber', CASE WHEN lens_unit IS NULL THEN NULL ELSE (lens_unit->>'unitNumber')::INTEGER END,
      'frameItemIndex', CASE WHEN frame_unit IS NULL THEN NULL ELSE (frame_unit->>'itemIndex')::INTEGER END,
      'frameUnitNumber', CASE WHEN frame_unit IS NULL THEN NULL ELSE (frame_unit->>'unitNumber')::INTEGER END,
      'status', 'CREATED'
    ));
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
