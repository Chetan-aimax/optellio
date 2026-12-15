-- Individual lens-job tracking for orders created after this migration.
--
-- Historical orders retain jobs = [] and continue to use the existing
-- order-level lifecycle unchanged. Every new lens order gets jobs directly
-- from the database; this is intentionally independent of browser version.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS jobs JSONB NOT NULL DEFAULT '[]'::JSONB;

-- 1 -> A, 26 -> Z, 27 -> AA.  This keeps a parent order such as 280 easy to
-- read on the job cover: 280A, 280B, ...
CREATE OR REPLACE FUNCTION optillio_job_suffix(p_position INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  remaining INTEGER := p_position;
  suffix TEXT := '';
BEGIN
  IF remaining < 1 THEN
    RAISE EXCEPTION 'Job position must be positive';
  END IF;

  WHILE remaining > 0 LOOP
    remaining := remaining - 1;
    suffix := CHR(65 + (remaining % 26)) || suffix;
    remaining := remaining / 26;
  END LOOP;
  RETURN suffix;
END;
$$;

-- Create the database-owned parent order number first, then derive job codes
-- from it.  No client can race or accidentally reuse a job code.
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

  -- A quantity represents separately producible lens pairs.  Frames and
  -- non-lens products remain part of the same customer order, not jobs.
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

-- New-format orders must use the per-job transaction.  This guard makes it
-- impossible for an old lifecycle call to deliver the parent and issue the
-- invoice before every job is complete.
CREATE OR REPLACE FUNCTION update_order_status_tx(
  p_order_id TEXT,
  p_status order_status,
  p_delivered_at TIMESTAMPTZ DEFAULT NULL,
  p_delivered_date TEXT DEFAULT NULL,
  p_delivered_time TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  current_order orders%ROWTYPE;
  updated_order orders%ROWTYPE;
  final_delivered_at TIMESTAMPTZ;
  next_billing JSONB;
BEGIN
  SELECT * INTO current_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', p_order_id; END IF;

  IF jsonb_array_length(COALESCE(current_order.jobs, '[]'::JSONB)) > 0 THEN
    RAISE EXCEPTION 'This order has individual jobs. Update the job status instead.';
  END IF;

  next_billing := COALESCE(current_order.billing, '{}'::JSONB);
  IF p_status = 'DELIVERED' THEN
    final_delivered_at := COALESCE(p_delivered_at, NOW());
    IF COALESCE(next_billing->>'billNumber', '') = '' THEN
      PERFORM set_config('optillio.invoice_assignment', 'on', TRUE);
      next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_number()), TRUE);
    END IF;
    next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::JSONB, TRUE);
    next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(final_delivered_at::TEXT), TRUE);
    UPDATE orders SET status = 'DELIVERED', deliveredat = final_delivered_at,
      delivereddate = COALESCE(NULLIF(p_delivered_date, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')),
      deliveredtime = COALESCE(NULLIF(p_delivered_time, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')),
      billing = next_billing WHERE id = p_order_id RETURNING * INTO updated_order;
  ELSE
    UPDATE orders SET status = p_status, deliveredat = NULL, delivereddate = '', deliveredtime = '', billing = next_billing
      WHERE id = p_order_id RETURNING * INTO updated_order;
  END IF;
  RETURN to_jsonb(updated_order);
END;
$$;

-- This is the only lifecycle writer for an order with individual jobs.  The
-- row lock serializes two staff members updating different job covers, and
-- the invoice is issued in the same commit as the final delivery.
CREATE OR REPLACE FUNCTION update_order_job_status_tx(
  p_order_id TEXT,
  p_job_id TEXT,
  p_status order_status,
  p_delivered_at TIMESTAMPTZ DEFAULT NULL,
  p_delivered_date TEXT DEFAULT NULL,
  p_delivered_time TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  current_order orders%ROWTYPE;
  updated_order orders%ROWTYPE;
  next_jobs JSONB;
  next_billing JSONB;
  final_delivered_at TIMESTAMPTZ;
  all_delivered BOOLEAN;
  least_open_stage INTEGER;
  parent_status order_status;
BEGIN
  SELECT * INTO current_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', p_order_id; END IF;
  IF jsonb_array_length(COALESCE(current_order.jobs, '[]'::JSONB)) = 0 THEN
    RAISE EXCEPTION 'This order does not have individual job tracking';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(current_order.jobs) AS job
    WHERE job->>'id' = p_job_id
  ) THEN
    RAISE EXCEPTION 'Job % not found on this order', p_job_id;
  END IF;
  IF COALESCE(current_order.billing->>'billNumber', '') <> '' THEN
    RAISE EXCEPTION 'This invoice has already been issued; job statuses are locked';
  END IF;

  SELECT jsonb_agg(
    CASE WHEN job->>'id' = p_job_id THEN
      CASE WHEN p_status = 'DELIVERED' THEN
        jsonb_set(
          jsonb_set(job, '{status}', to_jsonb(p_status::TEXT), TRUE),
          '{deliveredAt}', to_jsonb(COALESCE(p_delivered_at, NOW())::TEXT), TRUE
        )
      ELSE
        (jsonb_set(job, '{status}', to_jsonb(p_status::TEXT), TRUE) - 'deliveredAt')
      END
    ELSE job END
  ) INTO next_jobs
  FROM jsonb_array_elements(current_order.jobs) AS job;

  SELECT NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(next_jobs) AS job
    WHERE COALESCE(job->>'status', 'CREATED') <> 'DELIVERED'
  ) INTO all_delivered;

  IF all_delivered THEN
    final_delivered_at := COALESCE(p_delivered_at, NOW());
    next_billing := COALESCE(current_order.billing, '{}'::JSONB);
    PERFORM set_config('optillio.invoice_assignment', 'on', TRUE);
    next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_number()), TRUE);
    next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::JSONB, TRUE);
    next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(final_delivered_at::TEXT), TRUE);
    UPDATE orders SET jobs = next_jobs, status = 'DELIVERED', deliveredat = final_delivered_at,
      delivereddate = COALESCE(NULLIF(p_delivered_date, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')),
      deliveredtime = COALESCE(NULLIF(p_delivered_time, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')),
      billing = next_billing
    WHERE id = p_order_id RETURNING * INTO updated_order;
  ELSE
    SELECT MIN(CASE COALESCE(job->>'status', 'CREATED')
      WHEN 'CREATED' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'AT_FACTORY' THEN 3
      WHEN 'READY' THEN 4 ELSE 5 END)
    INTO least_open_stage
    FROM jsonb_array_elements(next_jobs) AS job
    WHERE COALESCE(job->>'status', 'CREATED') <> 'DELIVERED';

    parent_status := CASE least_open_stage
      WHEN 1 THEN 'CREATED'::order_status WHEN 2 THEN 'IN_PROGRESS'::order_status
      WHEN 3 THEN 'AT_FACTORY'::order_status ELSE 'READY'::order_status END;
    UPDATE orders SET jobs = next_jobs, status = parent_status,
      deliveredat = NULL, delivereddate = '', deliveredtime = ''
    WHERE id = p_order_id RETURNING * INTO updated_order;
  END IF;
  RETURN to_jsonb(updated_order);
END;
$$;
