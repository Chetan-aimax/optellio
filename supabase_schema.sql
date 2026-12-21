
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
    IF TG_OP = 'INSERT' THEN
        NEW.customerid := COALESCE(NEW.customerid, NEW."customerId"); NEW."customerId" := NEW.customerid;
        NEW.customername := COALESCE(NEW.customername, NEW."customerName"); NEW."customerName" := NEW.customername;
        NEW.customerphone := COALESCE(NEW.customerphone, NEW."customerPhone"); NEW."customerPhone" := NEW.customerphone;
        NEW.customerage := COALESCE(NEW.customerage, NEW."customerAge"); NEW."customerAge" := NEW.customerage;
        NEW.deliverydate := COALESCE(NEW.deliverydate, NEW."deliveryDate"); NEW."deliveryDate" := NEW.deliverydate;
        NEW.deliverytime := COALESCE(NEW.deliverytime, NEW."deliveryTime"); NEW."deliveryTime" := NEW.deliverytime;
        NEW.deliveredat := COALESCE(NEW.deliveredat, NEW."deliveredAt"); NEW."deliveredAt" := NEW.deliveredat;
        NEW.delivereddate := COALESCE(NEW.delivereddate, NEW."deliveredDate"); NEW."deliveredDate" := NEW.delivereddate;
        NEW.deliveredtime := COALESCE(NEW.deliveredtime, NEW."deliveredTime"); NEW."deliveredTime" := NEW.deliveredtime;
    ELSE
        IF NEW."customerId" IS DISTINCT FROM OLD."customerId" THEN NEW.customerid := NEW."customerId"; ELSIF NEW.customerid IS DISTINCT FROM OLD.customerid THEN NEW."customerId" := NEW.customerid; ELSE NEW."customerId" := COALESCE(NEW.customerid, NEW."customerId"); NEW.customerid := NEW."customerId"; END IF;
        IF NEW."customerName" IS DISTINCT FROM OLD."customerName" THEN NEW.customername := NEW."customerName"; ELSIF NEW.customername IS DISTINCT FROM OLD.customername THEN NEW."customerName" := NEW.customername; ELSE NEW."customerName" := COALESCE(NEW.customername, NEW."customerName"); NEW.customername := NEW."customerName"; END IF;
        IF NEW."customerPhone" IS DISTINCT FROM OLD."customerPhone" THEN NEW.customerphone := NEW."customerPhone"; ELSIF NEW.customerphone IS DISTINCT FROM OLD.customerphone THEN NEW."customerPhone" := NEW.customerphone; ELSE NEW."customerPhone" := COALESCE(NEW.customerphone, NEW."customerPhone"); NEW.customerphone := NEW."customerPhone"; END IF;
        IF NEW."customerAge" IS DISTINCT FROM OLD."customerAge" THEN NEW.customerage := NEW."customerAge"; ELSIF NEW.customerage IS DISTINCT FROM OLD.customerage THEN NEW."customerAge" := NEW.customerage; ELSE NEW."customerAge" := COALESCE(NEW.customerage, NEW."customerAge"); NEW.customerage := NEW."customerAge"; END IF;
        IF NEW."deliveryDate" IS DISTINCT FROM OLD."deliveryDate" THEN NEW.deliverydate := NEW."deliveryDate"; ELSIF NEW.deliverydate IS DISTINCT FROM OLD.deliverydate THEN NEW."deliveryDate" := NEW.deliverydate; ELSE NEW."deliveryDate" := COALESCE(NEW.deliverydate, NEW."deliveryDate"); NEW.deliverydate := NEW."deliveryDate"; END IF;
        IF NEW."deliveryTime" IS DISTINCT FROM OLD."deliveryTime" THEN NEW.deliverytime := NEW."deliveryTime"; ELSIF NEW.deliverytime IS DISTINCT FROM OLD.deliverytime THEN NEW."deliveryTime" := NEW.deliverytime; ELSE NEW."deliveryTime" := COALESCE(NEW.deliverytime, NEW."deliveryTime"); NEW.deliverytime := NEW."deliveryTime"; END IF;
        IF NEW."deliveredAt" IS DISTINCT FROM OLD."deliveredAt" THEN NEW.deliveredat := NEW."deliveredAt"; ELSIF NEW.deliveredat IS DISTINCT FROM OLD.deliveredat THEN NEW."deliveredAt" := NEW.deliveredat; ELSE NEW."deliveredAt" := COALESCE(NEW.deliveredat, NEW."deliveredAt"); NEW.deliveredat := NEW."deliveredAt"; END IF;
        IF NEW."deliveredDate" IS DISTINCT FROM OLD."deliveredDate" THEN NEW.delivereddate := NEW."deliveredDate"; ELSIF NEW.delivereddate IS DISTINCT FROM OLD.delivereddate THEN NEW."deliveredDate" := NEW.delivereddate; ELSE NEW."deliveredDate" := COALESCE(NEW.delivereddate, NEW."deliveredDate"); NEW.delivereddate := NEW."deliveredDate"; END IF;
        IF NEW."deliveredTime" IS DISTINCT FROM OLD."deliveredTime" THEN NEW.deliveredtime := NEW."deliveredTime"; ELSIF NEW.deliveredtime IS DISTINCT FROM OLD.deliveredtime THEN NEW."deliveredTime" := NEW.deliveredtime; ELSE NEW."deliveredTime" := COALESCE(NEW.deliveredtime, NEW."deliveredTime"); NEW.deliveredtime := NEW."deliveredTime"; END IF;
    END IF;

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
