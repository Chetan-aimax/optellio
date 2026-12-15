const { createClient } = require("@supabase/supabase-js");

const DEFAULT_SUPABASE_URL = "";
const DEFAULT_WEBHOOK_URL = "";
const DEFAULT_SHEET_NAME = "Orders Export";
const MAX_PAGE_SIZE = 1000;
const ORDER_DATE_COLUMNS = ["createdat", "createdAt", "created_at"];

const optionalEnv = (...names) => {
  for (const name of names) {
    const value = process.env[name];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
};

const toNumber = (value) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const toObject = (value) => {
  if (!value) return {};
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
};

const pick = (obj, keys, fallback = "") => {
  for (const key of keys) {
    if (obj && obj[key] != null) return obj[key];
  }
  return fallback;
};

const formatDate = (value) => {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

const paymentTs = (p) => {
  const ts = p?.timestamp ? new Date(p.timestamp).getTime() : 0;
  return Number.isNaN(ts) ? 0 : ts;
};

const getPaidFromBilling = (billing) => {
  const payments = Array.isArray(billing?.payments) ? billing.payments : [];
  const fromPayments = payments.reduce((sum, p) => sum + toNumber(p?.amount), 0);
  if (fromPayments > 0) return fromPayments;
  const total = toNumber(billing?.total);
  const balance = toNumber(billing?.balance);
  return Math.max(0, total - balance);
};

const getPaymentsForExport = (order) => {
  const billing = toObject(order?.billing);
  const payments = [...(Array.isArray(billing?.payments) ? billing.payments : [])];
  const hasAdvance = payments.some((p) => p?.type === "ADVANCE");
  if (!hasAdvance && toNumber(billing?.advance) > 0) {
    payments.push({
      id: `PAY-ADV-${pick(order, ["id"], "")}`,
      amount: toNumber(billing?.advance),
      mode: String(billing?.paymentMode || "Cash"),
      type: "ADVANCE",
      timestamp: pick(order, ["createdat", "createdAt", "created_at"], ""),
    });
  }
  return payments.filter((p) => toNumber(p?.amount) > 0).sort((a, b) => paymentTs(a) - paymentTs(b));
};

const fetchOrdersPage = async (supabase, from, to, orderColumn) => {
  let query = supabase.from("orders").select("*").range(from, to);
  if (orderColumn) query = query.order(orderColumn, { ascending: false });
  return await query;
};

const detectOrderColumn = async (supabase) => {
  for (const candidate of ORDER_DATE_COLUMNS) {
    const { error } = await fetchOrdersPage(supabase, 0, 0, candidate);
    if (!error) return candidate;
  }
  return null;
};

const fetchAllOrders = async (supabase) => {
  const out = [];
  const orderColumn = await detectOrderColumn(supabase);
  let page = 0;
  while (true) {
    const from = page * MAX_PAGE_SIZE;
    const to = from + MAX_PAGE_SIZE - 1;
    const { data, error } = await fetchOrdersPage(supabase, from, to, orderColumn);
    if (error) throw error;
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < MAX_PAGE_SIZE) break;
    page += 1;
  }
  return out;
};

const buildSheetPayload = (orders, sheetName, webhookToken) => {
  const rows = orders.map((order) => {
    const billing = toObject(order?.billing);
    const items = Array.isArray(order?.items) ? order.items : [];
    const total = toNumber(billing?.total);
    const totalPaid = getPaidFromBilling(billing);
    const balance = Math.max(0, total - totalPaid);
    const payments = getPaymentsForExport(order);
    const advancePayment = payments.find((p) => p?.type === "ADVANCE");
    const partPayments = payments.filter((p) => p?.type !== "ADVANCE");
    const advancePaid = toNumber(advancePayment?.amount);
    const advanceMode = String(advancePayment?.mode || billing?.paymentMode || "");
    const balanceAfterAdvance = Math.max(0, total - advancePaid);
    const modeOfPaymentBalance = partPayments.length > 0 ? String(partPayments[partPayments.length - 1]?.mode || "") : "";
    const itemsSummary = items.map((i) => `${String(i?.productName || "")} (x${toNumber(i?.quantity) || 1})`).join(", ");

    let runningTotal = advancePaid;
    const dynamicPayments = partPayments.map((p) => {
      runningTotal += toNumber(p?.amount);
      return {
        amount: toNumber(p?.amount),
        mode: String(p?.mode || ""),
        runningTotal,
      };
    });

    return {
      order,
      total,
      totalPaid,
      balance,
      advancePaid,
      advanceMode,
      balanceAfterAdvance,
      modeOfPaymentBalance,
      itemsSummary,
      deliveryDate: formatDate(pick(order, ["deliverydate", "deliveryDate"], "")),
      dynamicPayments,
    };
  });

  const maxPartPayments = Math.max(2, rows.reduce((max, r) => Math.max(max, r.dynamicPayments.length), 0));
  const dynamicHeaders = Array.from({ length: maxPartPayments }, (_, idx) => {
    const n = idx + 1;
    return [
      `Payment ${n}`,
      n <= 2 ? "Mode of payment" : `Mode of payment ${n}`,
      n === 1 ? "Total 1" : (n === 2 ? "total 2" : `Total ${n}`),
    ];
  }).flat();

  const headers = [
    "Order Number",
    "Patient Name",
    "Phone",
    "Date",
    "Items Summary",
    "Advance paid",
    "Mode of payment (Advance)",
    "Balance",
    ...dynamicHeaders,
    "Mode of payment balance",
    "Total (Rs)",
    "Paid (Rs)",
    "Balance (Rs)",
    "Status",
    "Delivery date",
    "Recorded By",
  ];

  const dataRows = rows.map((r) => {
    const dynamicCells = [];
    for (let i = 0; i < maxPartPayments; i += 1) {
      const entry = r.dynamicPayments[i];
      dynamicCells.push(entry?.amount ?? "", entry?.mode ?? "", entry?.runningTotal ?? "");
    }
    return [
      pick(r.order, ["ordernumber", "orderNumber", "order_number"], ""),
      pick(r.order, ["customername", "customerName", "customer_name"], ""),
      pick(r.order, ["customerphone", "customerPhone", "customer_phone"], ""),
      formatDate(pick(r.order, ["createdat", "createdAt", "created_at"], "")),
      r.itemsSummary,
      r.advancePaid,
      r.advanceMode,
      r.balanceAfterAdvance,
      ...dynamicCells,
      r.modeOfPaymentBalance,
      r.total,
      r.totalPaid,
      r.balance,
      pick(r.order, ["status"], ""),
      r.deliveryDate,
      pick(r.order, ["createdby", "createdBy"], ""),
    ];
  });

  return {
    webhookToken,
    mode: "replace",
    sheetName,
    headers,
    rows: dataRows,
    exportedAt: new Date().toISOString(),
    storeName: "OPTILLIO",
    exportedBy: "github-actions-2h",
  };
};

const main = async () => {
  const supabaseUrl = optionalEnv("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL") || DEFAULT_SUPABASE_URL;
  const supabaseKey =
    optionalEnv("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const webhookUrl = optionalEnv("GOOGLE_SHEETS_WEBHOOK_URL", "VITE_GOOGLE_SHEETS_WEBHOOK_URL") || DEFAULT_WEBHOOK_URL;
  const webhookToken = optionalEnv("GOOGLE_SHEETS_WEBHOOK_TOKEN", "VITE_GOOGLE_SHEETS_WEBHOOK_TOKEN", "GOOGLE_APPS_SCRIPT_WEBHOOK_TOKEN");
  const sheetName = optionalEnv("GOOGLE_SHEETS_TAB_NAME", "VITE_GOOGLE_SHEETS_TAB_NAME") || DEFAULT_SHEET_NAME;

  if (!supabaseKey) {
    throw new Error("Missing SUPABASE key. Set SUPABASE_SERVICE_ROLE_KEY (preferred) or SUPABASE_ANON_KEY.");
  }
  if (!webhookUrl) {
    throw new Error("Missing GOOGLE_SHEETS_WEBHOOK_URL.");
  }

  const supabase = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });
  const orders = await fetchAllOrders(supabase);
  const payload = buildSheetPayload(orders, sheetName, webhookToken || "");

  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Webhook HTTP ${response.status}: ${text || "no body"}`);
  }

  console.log(`2-hour sheet sync complete. orders=${orders.length}`);
  console.log(text);
};

main().catch((error) => {
  console.error("sync-orders-to-sheets failed:", error?.message || error);
  process.exit(1);
});
