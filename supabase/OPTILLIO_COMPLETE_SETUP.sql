-- OPTILLIO COMPLETE FRESH SUPABASE SETUP
--
-- Paste this entire file into the Supabase SQL Editor for a NEW, EMPTY project.
-- It builds the base schema and applies all migrations in their required order.
-- WARNING: the base schema intentionally drops OPTILLIO tables, so do not run
-- this against a database containing data you need to keep.
--
-- After success, configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in
-- your Cloudflare project. Change the seeded admin phone (0000000000) before use.

-- ============================================================================
-- BEGIN: supabase_schema.sql
-- ============================================================================

-- OPTILLIO INITIAL SCHEMA
-- Run this first in a new Supabase project's SQL Editor, then run the ordered
-- files in supabase/migrations as described in supabase/SQL_SETUP_GUIDE.md.

-- 1. DROP EXISTING (Start fresh)
DROP TABLE IF EXISTS communications CASCADE;
DROP TABLE IF EXISTS prescriptions CASCADE;
DROP TABLE IF EXISTS orders CASCADE;
DROP TABLE IF EXISTS inventory CASCADE;
DROP TABLE IF EXISTS users CASCADE;
DROP TABLE IF EXISTS stores CASCADE;
DROP TABLE IF EXISTS customers CASCADE;

-- 2. CREATE CUSTOM ENUMS
DO $$ BEGIN
    CREATE TYPE user_role AS ENUM ('SUPER_ADMIN', 'ADMIN', 'STAFF');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
    CREATE TYPE inventory_status AS ENUM ('AVAILABLE', 'SOLD', 'DELETED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
    CREATE TYPE inventory_category AS ENUM ('Frame', 'Lens', 'Sunglass Lens', 'Sunglasses', 'Contact Lens', 'Accessory', 'Solution');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
    CREATE TYPE order_status AS ENUM ('CREATED', 'IN_PROGRESS', 'AT_FACTORY', 'READY', 'DELIVERED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- 3. CORE TABLES
CREATE TABLE stores (
    store_id TEXT PRIMARY KEY,
    store_name TEXT NOT NULL,
    address TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    active BOOLEAN DEFAULT TRUE
);

CREATE TABLE users (
    user_id TEXT PRIMARY KEY,
    store_id TEXT REFERENCES stores(store_id),
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    role user_role NOT NULL DEFAULT 'STAFF',
    active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    salutation TEXT,
    dob TEXT,
    age TEXT,
    address TEXT,
    gstin TEXT,
    gstname TEXT,
    gstrequired BOOLEAN DEFAULT FALSE,
    createdat TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE inventory (
    id TEXT PRIMARY KEY,
    skucode TEXT,
    productname TEXT NOT NULL,
    brand TEXT,
    modelno TEXT,
    colourcode TEXT,
    category inventory_category NOT NULL,
    barcodevalue TEXT UNIQUE,
    costprice NUMERIC DEFAULT 0,
    sellingprice NUMERIC DEFAULT 0,
    storeid TEXT REFERENCES stores(store_id),
    status inventory_status DEFAULT 'AVAILABLE',
    createdat TIMESTAMPTZ DEFAULT NOW(),
    updatedat TIMESTAMPTZ,
    createdby TEXT
);

CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    ordernumber TEXT NOT NULL UNIQUE,
    customerid TEXT REFERENCES customers(id),
    customername TEXT,
    customerphone TEXT,
    customerage TEXT,
    storeid TEXT REFERENCES stores(store_id),
    items JSONB DEFAULT '[]'::jsonb,
    prescription JSONB DEFAULT '{}'::jsonb,
    billing JSONB DEFAULT '{}'::jsonb,
    status order_status DEFAULT 'CREATED',
    createdat TIMESTAMPTZ DEFAULT NOW(),
    createdby TEXT,
    createdbyuserid TEXT,
    trackingtoken TEXT,
    deliverydate TEXT,
    deliverytime TEXT,
    deliveredat TIMESTAMPTZ,
    delivereddate TEXT,
    deliveredtime TEXT,
    -- Compatibility columns for camelCase API updates
    "customerId" TEXT,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "customerAge" TEXT,
    "deliveryDate" TEXT,
    "deliveryTime" TEXT,
    "deliveredAt" TIMESTAMPTZ,
    "deliveredDate" TEXT,
    "deliveredTime" TEXT
);

CREATE TABLE prescriptions (
    id TEXT PRIMARY KEY,
    customerid TEXT REFERENCES customers(id),
    date TIMESTAMPTZ DEFAULT NOW(),
    recordedby TEXT,
    pd TEXT,
    notes TEXT,
    righteye JSONB DEFAULT '{}'::jsonb,
    lefteye JSONB DEFAULT '{}'::jsonb
);

-- 4. TRANSACTIONAL RPC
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
    END IF;

    RETURN to_jsonb(updated_order);
END;
$$ LANGUAGE plpgsql;

-- 4B. CAMELCASE COMPATIBILITY SYNC (orders)
CREATE OR REPLACE FUNCTION orders_camelcase_sync()
RETURNS trigger AS $$
BEGIN
    IF NEW."customerId" IS NOT NULL THEN NEW.customerid := NEW."customerId"; END IF;
    IF NEW.customerid IS NOT NULL THEN NEW."customerId" := NEW.customerid; END IF;

    IF NEW."customerName" IS NOT NULL THEN NEW.customername := NEW."customerName"; END IF;
    IF NEW.customername IS NOT NULL THEN NEW."customerName" := NEW.customername; END IF;

    IF NEW."customerPhone" IS NOT NULL THEN NEW.customerphone := NEW."customerPhone"; END IF;
    IF NEW.customerphone IS NOT NULL THEN NEW."customerPhone" := NEW.customerphone; END IF;

    IF NEW."customerAge" IS NOT NULL THEN NEW.customerage := NEW."customerAge"; END IF;
    IF NEW.customerage IS NOT NULL THEN NEW."customerAge" := NEW.customerage; END IF;

    IF NEW."deliveryDate" IS NOT NULL THEN NEW.deliverydate := NEW."deliveryDate"; END IF;
    IF NEW.deliverydate IS NOT NULL THEN NEW."deliveryDate" := NEW.deliverydate; END IF;

    IF NEW."deliveryTime" IS NOT NULL THEN NEW.deliverytime := NEW."deliveryTime"; END IF;
    IF NEW.deliverytime IS NOT NULL THEN NEW."deliveryTime" := NEW.deliverytime; END IF;

    IF NEW."deliveredAt" IS NOT NULL THEN NEW.deliveredat := NEW."deliveredAt"; END IF;
    IF NEW.deliveredat IS NOT NULL THEN NEW."deliveredAt" := NEW.deliveredat; END IF;

    IF NEW."deliveredDate" IS NOT NULL THEN NEW.delivereddate := NEW."deliveredDate"; END IF;
    IF NEW.delivereddate IS NOT NULL THEN NEW."deliveredDate" := NEW.delivereddate; END IF;

    IF NEW."deliveredTime" IS NOT NULL THEN NEW.deliveredtime := NEW."deliveredTime"; END IF;
    IF NEW.deliveredtime IS NOT NULL THEN NEW."deliveredTime" := NEW.deliveredtime; END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_camelcase_sync_trg ON orders;
CREATE TRIGGER orders_camelcase_sync_trg
BEFORE INSERT OR UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION orders_camelcase_sync();

-- 5. SEED ADMIN
INSERT INTO stores (store_id, store_name, active) VALUES ('ST-MAIN', 'OPTILLIO', true);
INSERT INTO users (user_id, store_id, name, phone, role, active) 
VALUES ('U-ADMIN', 'ST-MAIN', 'OPTILLIO Admin', '0000000000', 'SUPER_ADMIN', true);

-- END: supabase_schema.sql

-- ============================================================================
-- BEGIN: 20260803000000_immutable_order_invoice_numbers.sql
-- ============================================================================
-- See ../../supabase_migration_immutable_numbers.sql for the reviewed source.
-- This migration is intentionally self-contained for `supabase db push`.
CREATE SEQUENCE IF NOT EXISTS optillio_order_number_seq AS BIGINT MINVALUE 1 START WITH 1;
CREATE SEQUENCE IF NOT EXISTS optillio_invoice_number_seq AS BIGINT MINVALUE 1 START WITH 1;

DO $$
DECLARE mo BIGINT; mi BIGINT; co BIGINT; ci BIGINT; to_ BIGINT; ti BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(substring(ordernumber FROM '([0-9]+)$'), '')::BIGINT), 0) INTO mo FROM orders WHERE ordernumber ~ '([0-9]+)$';
  SELECT COALESCE(MAX(NULLIF(substring(billing->>'billNumber' FROM '([0-9]+)$'), '')::BIGINT), 0) INTO mi FROM orders WHERE COALESCE(billing->>'billNumber', '') ~ '([0-9]+)$';
  SELECT last_value INTO co FROM optillio_order_number_seq;
  SELECT last_value INTO ci FROM optillio_invoice_number_seq;
  to_ := GREATEST(mo, co); ti := GREATEST(mi, ci);
  PERFORM setval('optillio_order_number_seq', GREATEST(to_, 1), to_ > 0);
  PERFORM setval('optillio_invoice_number_seq', GREATEST(ti, 1), ti > 0);
END;
$$;

CREATE OR REPLACE FUNCTION next_order_number() RETURNS TEXT AS $$
BEGIN RETURN 'OPT-ORD-' || LPAD(nextval('optillio_order_number_seq')::TEXT, 6, '0'); END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION next_invoice_number() RETURNS TEXT AS $$
BEGIN RETURN nextval('optillio_invoice_number_seq')::TEXT; END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION resequence_delivered_invoice_numbers_tx() RETURNS VOID AS $$
BEGIN RETURN; END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_order_number_mutation() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.ordernumber IS DISTINCT FROM OLD.ordernumber THEN RAISE EXCEPTION 'Order number is immutable'; END IF;
  IF COALESCE(OLD.billing->>'billNumber', '') <> ''
    AND COALESCE(NEW.billing->>'billNumber', '') IS DISTINCT FROM COALESCE(OLD.billing->>'billNumber', '')
  THEN RAISE EXCEPTION 'Invoice number is immutable once issued'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_prevent_number_mutation ON orders;
CREATE TRIGGER orders_prevent_number_mutation BEFORE UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION prevent_order_number_mutation();

CREATE OR REPLACE FUNCTION update_order_status_tx(p_order_id TEXT, p_status order_status, p_delivered_at TIMESTAMPTZ DEFAULT NULL, p_delivered_date TEXT DEFAULT NULL, p_delivered_time TEXT DEFAULT NULL)
RETURNS jsonb AS $$
DECLARE current_order orders%ROWTYPE; updated_order orders%ROWTYPE; final_at TIMESTAMPTZ; next_billing JSONB;
BEGIN
  SELECT * INTO current_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', p_order_id; END IF;
  next_billing := COALESCE(current_order.billing, '{}'::jsonb);
  IF p_status = 'DELIVERED' THEN
    final_at := COALESCE(p_delivered_at, NOW());
    IF COALESCE(next_billing->>'billNumber', '') = '' THEN next_billing := jsonb_set(next_billing, '{billNumber}', to_jsonb(next_invoice_number()), true); END IF;
    next_billing := jsonb_set(next_billing, '{billGenerated}', 'true'::jsonb, true);
    next_billing := jsonb_set(next_billing, '{billDate}', to_jsonb(final_at::TEXT), true);
    UPDATE orders SET status = 'DELIVERED', deliveredat = final_at,
      delivereddate = COALESCE(NULLIF(p_delivered_date, ''), TO_CHAR(final_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')),
      deliveredtime = COALESCE(NULLIF(p_delivered_time, ''), TO_CHAR(final_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')),
      billing = next_billing WHERE id = p_order_id RETURNING * INTO updated_order;
  ELSE
    -- Preserve an invoice that has already been issued.
    UPDATE orders SET status = p_status, deliveredat = NULL, delivereddate = '', deliveredtime = '', billing = next_billing
      WHERE id = p_order_id RETURNING * INTO updated_order;
  END IF;
  RETURN to_jsonb(updated_order);
END;
$$ LANGUAGE plpgsql;

-- END: 20260803000000_immutable_order_invoice_numbers.sql

-- ============================================================================
-- BEGIN: 20260804000000_add_order_delivery_stamp_columns.sql
-- ============================================================================
-- The status RPC records the actual delivery timestamp on the order.
-- Older production databases predate these columns, so add them safely before
-- `update_order_status_tx` attempts to write delivery information.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS deliveredat TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivereddate TEXT,
  ADD COLUMN IF NOT EXISTS deliveredtime TEXT;

-- Keep the legacy camelCase compatibility fields available for clients that
-- still read them directly. These statements are safe on newer databases.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "deliveredDate" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveredTime" TEXT;

-- END: 20260804000000_add_order_delivery_stamp_columns.sql

-- ============================================================================
-- BEGIN: 20260807000000_invoice_numbers_at_issue.sql
-- ============================================================================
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

-- END: 20260807000000_invoice_numbers_at_issue.sql

-- ============================================================================
-- BEGIN: 20260919000000_enable_realtime_for_live_tables.sql
-- ============================================================================
-- Deliver inserts, edits, and deletions to connected devices immediately.
-- Safe to run more than once and preserves the default (primary-key) replica
-- identity, which is all the client needs to reconcile deleted rows.
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.customers;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  -- Some older installations have not added the optional payment ledger yet.
  IF to_regclass('public.transaction_logs') IS NOT NULL THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.transaction_logs;
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- END: 20260919000000_enable_realtime_for_live_tables.sql

-- ============================================================================
-- BEGIN: 20260920000000_add_inventory_label_fields.sql
-- ============================================================================
-- Preserve the brand/model/colour details that are printed on each inventory label.
ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS modelno TEXT,
  ADD COLUMN IF NOT EXISTS colourcode TEXT;

-- END: 20260920000000_add_inventory_label_fields.sql

-- ============================================================================
-- BEGIN: 20261031000000_atomic_order_payments.sql
-- ============================================================================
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

-- END: 20261031000000_atomic_order_payments.sql

-- ============================================================================
-- BEGIN: 20261031010000_individual_lens_job_tracking.sql
-- ============================================================================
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

-- END: 20261031010000_individual_lens_job_tracking.sql

-- ============================================================================
-- BEGIN: 20261031020000_force_new_lens_job_tracking.sql
-- ============================================================================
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

-- END: 20261031020000_force_new_lens_job_tracking.sql

-- ============================================================================
-- BEGIN: 20261031030000_inventory_barcode_print_tracking.sql
-- ============================================================================
-- Persistent label-print state used by the Inventory Pending/Printed filter.
-- Existing rows start pending (NULL); no stock, sale, or historical record is changed.
ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS barcodeprintedat TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS inventory_store_barcode_printed_idx
  ON public.inventory (storeid, barcodeprintedat);

-- END: 20261031030000_inventory_barcode_print_tracking.sql

-- ============================================================================
-- BEGIN: 20261106000000_job_cover_unit_tracking.sql
-- ============================================================================
-- One workshop cover is required for every producible lens or frame unit.
-- Units are paired by position: 2 lenses + 3 frames becomes 3 covers
-- (A/B/C). Existing orders are deliberately not changed.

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
      'code', short_order_number || optillio_job_suffix(cover_position),
      -- Retain the legacy keys so existing UI/RPC consumers remain compatible.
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

-- END: 20261106000000_job_cover_unit_tracking.sql

-- ============================================================================
-- BEGIN: 20261114000000_single_pair_plain_job_code.sql
-- ============================================================================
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

-- END: 20261114000000_single_pair_plain_job_code.sql


