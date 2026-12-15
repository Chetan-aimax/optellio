-- Sequence-safe order and invoice numbering
-- Apply this on the live Supabase database.

DROP FUNCTION IF EXISTS place_order_tx(jsonb);
DROP FUNCTION IF EXISTS update_order_status_tx(text, order_status, timestamptz, text, text);

CREATE OR REPLACE FUNCTION next_order_number()
RETURNS TEXT AS $$
DECLARE
    max_order_num BIGINT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('optillio:order-number-seq'));
    SELECT COALESCE(MAX(NULLIF(substring(ordernumber FROM '([0-9]+)$'), '')::BIGINT), 0)
    INTO max_order_num
    FROM orders
    WHERE ordernumber ~ '([0-9]+)$';

    RETURN 'OPT-ORD-' || LPAD((max_order_num + 1)::TEXT, 6, '0');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION next_invoice_number()
RETURNS TEXT AS $$
DECLARE
    max_invoice_num BIGINT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('optillio:invoice-number-seq'));
    SELECT COALESCE(MAX(NULLIF(substring(billing->>'billNumber' FROM '([0-9]+)$'), '')::BIGINT), 0)
    INTO max_invoice_num
    FROM orders
    WHERE status = 'DELIVERED'
      AND COALESCE(billing->>'billNumber', '') ~ '([0-9]+)$';

    RETURN (max_invoice_num + 1)::TEXT;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION resequence_delivered_invoice_numbers_tx()
RETURNS VOID AS $$
DECLARE
    rec RECORD;
    next_invoice_num BIGINT := 1;
    next_billing JSONB;
    next_bill_date TEXT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('optillio:invoice-number-seq'));

    FOR rec IN
        SELECT id, billing, deliveredat, delivereddate, deliverydate, createdat, ordernumber
        FROM orders
        WHERE status = 'DELIVERED'
        ORDER BY
            COALESCE(deliveredat, createdat) ASC,
            COALESCE(NULLIF(delivereddate, ''), NULLIF(deliverydate, '')) ASC NULLS LAST,
            ordernumber ASC,
            id ASC
    LOOP
        next_billing := COALESCE(rec.billing, '{}'::jsonb);
        next_bill_date := COALESCE(
            NULLIF(rec.deliveredat::TEXT, ''),
            NULLIF(rec.delivereddate, ''),
            NULLIF(rec.deliverydate, ''),
            rec.createdat::TEXT
        );

        next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::jsonb, true);
        next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_num::TEXT), true);
        next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(next_bill_date), true);

        UPDATE orders
        SET billing = next_billing
        WHERE id = rec.id;

        next_invoice_num := next_invoice_num + 1;
    END LOOP;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION place_order_tx(p_order jsonb)
RETURNS jsonb AS $$
DECLARE
    item_record jsonb;
    inserted_order orders%ROWTYPE;
    final_order_number TEXT;
BEGIN
    final_order_number := next_order_number();

    INSERT INTO orders (
        id, ordernumber, customerid, customername, customerphone, customerage,
        storeid, items, prescription, billing, status, createdat,
        createdby, createdbyuserid, trackingtoken, deliverydate, deliverytime,
        deliveredat, delivereddate, deliveredtime
    ) VALUES (
        p_order->>'id', final_order_number, p_order->>'customerId',
        p_order->>'customerName', p_order->>'customerPhone', p_order->>'customerAge',
        p_order->>'storeId', COALESCE(p_order->'items', '[]'::jsonb), COALESCE(p_order->'prescription', '{}'::jsonb), COALESCE(p_order->'billing', '{}'::jsonb),
        COALESCE((p_order->>'status')::order_status, 'CREATED'::order_status), COALESCE((p_order->>'createdAt')::timestamptz, NOW()),
        p_order->>'createdBy', p_order->>'createdByUserId', COALESCE(NULLIF(p_order->>'trackingToken', ''), final_order_number),
        p_order->>'deliveryDate', p_order->>'deliveryTime',
        NULLIF(p_order->>'deliveredAt', '')::timestamptz, p_order->>'deliveredDate', p_order->>'deliveredTime'
    )
    RETURNING * INTO inserted_order;

    FOR item_record IN SELECT * FROM jsonb_array_elements(COALESCE(p_order->'items', '[]'::jsonb))
    LOOP
        UPDATE inventory SET status = 'SOLD', updatedat = NOW() WHERE id = item_record->>'productId';
    END LOOP;

    RETURN to_jsonb(inserted_order);
END;
$$ LANGUAGE plpgsql;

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
    SELECT * INTO current_order
    FROM orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order % not found', p_order_id;
    END IF;

    IF p_status = 'DELIVERED' THEN
        final_delivered_at := COALESCE(p_delivered_at, NOW());
        final_delivered_date := COALESCE(NULLIF(p_delivered_date, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'));
        final_delivered_time := COALESCE(NULLIF(p_delivered_time, ''), TO_CHAR(final_delivered_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM'));
        next_billing := COALESCE(current_order.billing, '{}'::jsonb);

        IF COALESCE(next_billing->>'billNumber', '') = '' THEN
            next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_number()), true);
        END IF;

        next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::jsonb, true);
        next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(final_delivered_at::TEXT), true);

        UPDATE orders
        SET
            status = 'DELIVERED',
            deliveredat = final_delivered_at,
            delivereddate = final_delivered_date,
            deliveredtime = final_delivered_time,
            billing = next_billing
        WHERE id = p_order_id
        RETURNING * INTO updated_order;

        PERFORM resequence_delivered_invoice_numbers_tx();
    ELSE
        next_billing := COALESCE(current_order.billing, '{}'::jsonb);
        next_billing := jsonb_set(next_billing, '{billGenerated}', 'false'::jsonb, true);
        next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(''::TEXT), true);
        next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(''::TEXT), true);

        UPDATE orders
        SET
            status = p_status,
            deliveredat = NULL,
            delivereddate = '',
            deliveredtime = '',
            billing = next_billing
        WHERE id = p_order_id
        RETURNING * INTO updated_order;

        PERFORM resequence_delivered_invoice_numbers_tx();
    END IF;

    RETURN to_jsonb(updated_order);
END;
$$ LANGUAGE plpgsql;
