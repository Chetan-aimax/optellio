-- Transaction log table for automatic payment-level backup trail.
-- Safe to run multiple times.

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

CREATE INDEX IF NOT EXISTS idx_transaction_logs_orderid ON transaction_logs(orderid);
CREATE INDEX IF NOT EXISTS idx_transaction_logs_storeid ON transaction_logs(storeid);
CREATE INDEX IF NOT EXISTS idx_transaction_logs_createdat ON transaction_logs(createdat DESC);
