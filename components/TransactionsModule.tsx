import React, { useDeferredValue, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Order, Payment, PaymentMode, User, UserRole } from "../types";
import { dataService } from "../services/dataService";
import { subscribeToOrders, subscribeToTransactionLogs } from "../services/realtimeService";
import { supabase } from "../services/supabaseClient";
import { ReceiptTemplate } from "./ReceiptTemplate";
import { sanitizeStoreName } from "../utils/storeName";
import { getGstBreakdownForItems } from "../utils/tax";
import { formatPhoneDisplay } from "../utils/phone";

type ViewMode = "individual" | "grouped";
type ProductTypeFilter = "ALL" | "Spectacle" | "Contact Lens" | "Sunglasses" | "Accessory" | "Solution";
type PaymentModeFilter = "ALL" | PaymentMode;

type TransactionRow = {
  transactionId: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  staffName: string;
  staffId: string;
  amount: number;
  mode: PaymentMode;
  paymentType: "ADVANCE" | "BALANCE";
  productType: ProductTypeFilter;
  timestamp: string;
  order?: Order;
  eventType?: string;
};

type GstReportRow = {
  gstinUinOfRecipient: string;
  invoiceNumber: string;
  invoiceDate: string;
  invoiceValue: number;
  hsnCode: string;
  placeOfSupply: string;
  reverseCharge: string;
  applicablePercentOfTaxRate: number;
  invoiceType: string;
  rate: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  taxableValue: number;
  cessAmount: number;
  totalTax: number;
  netAmount: number;
  paymentStatus: "Paid" | "Pending";
  deliverySortTime: number;
};

interface TransactionsModuleProps {
  user: User;
}

const PAYMENT_MODES: PaymentModeFilter[] = ["ALL", "Cash", "UPI", "Card", "Bank Transfer"];
const PRODUCT_TYPES: ProductTypeFilter[] = ["ALL", "Spectacle", "Contact Lens", "Sunglasses", "Accessory", "Solution"];

const toSafeDate = (raw: string) => {
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
};

const parseFlexibleDate = (raw: string) => {
  const value = String(raw || "").trim();
  if (!value) return null;

  const direct = toSafeDate(value);
  if (direct) return direct;

  const dmy = value.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    const parsed = new Date(year, month - 1, day);
    if (
      parsed.getFullYear() === year &&
      parsed.getMonth() === month - 1 &&
      parsed.getDate() === day
    ) {
      return parsed;
    }
  }

  return null;
};

const normalizeMode = (value: any): PaymentMode => {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "upi") return "UPI";
  if (raw === "card") return "Card";
  if (raw === "bank transfer" || raw === "banktransfer" || raw === "bank") return "Bank Transfer";
  return "Cash";
};

const normalizePaymentType = (value: any): "ADVANCE" | "BALANCE" => {
  const raw = String(value || "").toUpperCase().trim();
  if (raw === "ADVANCE") return "ADVANCE";
  if (raw === "BALANCE") return "BALANCE";
  return "BALANCE";
};

const formatCurrency = (amount: number) => `Rs. ${amount.toLocaleString("en-IN")}`;

const toDateInputValue = (raw: Date | string) => {
  const d = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(d.getTime())) return "";
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const formatDateTime = (raw: string) => {
  const d = toSafeDate(raw);
  if (!d) return "-";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);
};

const amountFromText = (v: string) => {
  if (String(v ?? "").trim() === "") return NaN;
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : NaN;
};

const toNumberSafe = (v: any) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") {
    const cleaned = v.replace(/[^\d.-]/g, "");
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

const asObject = (v: any): Record<string, any> => {
  if (v && typeof v === "object") return v as Record<string, any>;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
};

const asArray = (v: any): any[] => {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  if (v && typeof v === "object") {
    const values = Object.values(v as Record<string, any>);
    return values.length ? values : [];
  }
  return [];
};

const normalizePaymentEntry = (raw: any, index: number, billing: Record<string, any>, order: Order): Payment | null => {
  const p = asObject(raw);
  const amount = toNumberSafe(p?.amount ?? p?.paidAmount ?? p?.paymentAmount);
  const timestamp = String(
    p?.timestamp ||
      p?.paymenttimestamp ||
      p?.paymentTimestamp ||
      p?.createdAt ||
      p?.createdat ||
      order.createdAt ||
      ""
  );

  if (!timestamp || amount <= 0) return null;

  const rawType = String(p?.type || p?.paymentType || p?.paymenttype || "").trim().toUpperCase();
  const explicitType: "ADVANCE" | "BALANCE" | null =
    rawType === "ADVANCE" ? "ADVANCE" : rawType === "BALANCE" ? "BALANCE" : null;

  return {
    id: String(p?.id || p?.paymentId || p?.paymentid || ""),
    amount,
    mode: normalizeMode(
      p?.mode || p?.paymentMode || p?.paymentmode || billing?.paymentMode || billing?.paymentmode || "Cash"
    ),
    type: explicitType || (toNumberSafe(billing?.advance) > 0 && index === 0 ? "ADVANCE" : "BALANCE"),
    timestamp,
  };
};

const getBillingPayments = (billing: Record<string, any>, order: Order): Payment[] => {
  const billingPayments = asArray(billing?.payments);
  const ledgerPayments = asArray(billing?.ledger);
  const legacyPayments = asArray((order as any)?.payments);
  const dynamicBillingCandidates = Object.entries(billing || {})
    .filter(([key, value]) => {
      const k = String(key || "").toLowerCase();
      if (!(k.includes("payment") || k.includes("ledger") || k.includes("transaction"))) return false;
      return Array.isArray(value) || typeof value === "string" || (value && typeof value === "object");
    })
    .flatMap(([, value]) => asArray(value));
  const source = billingPayments.length
    ? billingPayments
    : ledgerPayments.length
      ? ledgerPayments
      : legacyPayments.length
        ? legacyPayments
        : dynamicBillingCandidates;

  const normalizedWithMeta = source
    .map((entry: any, index: number) => {
      const payment = normalizePaymentEntry(entry, index, billing, order);
      if (!payment) return null;
      const raw = asObject(entry);
      const rawType = String(raw?.type || raw?.paymentType || raw?.paymenttype || "").trim().toUpperCase();
      const hasExplicitType = rawType === "ADVANCE" || rawType === "BALANCE";
      return { payment, hasExplicitType };
    })
    .filter(Boolean) as { payment: Payment; hasExplicitType: boolean }[];

  // Failsafe inference for legacy rows without explicit type:
  // classify as ADVANCE until billing.advance is fully covered, then BALANCE.
  const targetAdvance = Math.max(0, toNumberSafe(billing?.advance));
  let inferredAdvanceSoFar = 0;
  return normalizedWithMeta.map(({ payment, hasExplicitType }) => {
    if (hasExplicitType) {
      if (payment.type === "ADVANCE") inferredAdvanceSoFar += toNumberSafe(payment.amount);
      return payment;
    }

    if (targetAdvance > 0 && inferredAdvanceSoFar < targetAdvance) {
      const nextType: "ADVANCE" | "BALANCE" = "ADVANCE";
      inferredAdvanceSoFar += toNumberSafe(payment.amount);
      return { ...payment, type: nextType };
    }
    return { ...payment, type: "BALANCE" as const };
  });
};

const getOrderProductType = (order?: Order): ProductTypeFilter => {
  const types = Array.isArray(order?.items) ? order!.items.map((item) => String(item.type || "")) : [];
  if (types.some((type) => type === "Sunglasses")) return "Sunglasses";
  if (types.some((type) => type === "Contact Lens")) return "Contact Lens";
  if (types.some((type) => type === "Solution")) return "Solution";
  if (types.some((type) => type === "Accessory")) return "Accessory";
  return "Spectacle";
};

const getTransactionSignature = (row: Pick<TransactionRow, "orderId" | "timestamp" | "amount" | "mode" | "paymentType">) =>
  [row.orderId, row.timestamp, row.amount, row.mode, row.paymentType].join("::");

const getTransactionRowIdentity = (row: Pick<TransactionRow, "transactionId" | "orderId" | "timestamp" | "amount" | "mode" | "paymentType">) =>
  row.transactionId?.trim()
    ? `id::${row.transactionId.trim()}`
    : `sig::${getTransactionSignature(row)}`;

const asTransactionRows = (orders: Order[]): TransactionRow[] => {
  const rows: TransactionRow[] = [];

  for (const order of orders) {
    const billing = asObject((order as any).billing);
    const ledger = getBillingPayments(billing, order);
    const hasAdvancePayment = ledger.some((p) => p?.type === "ADVANCE");
    const advance = toNumberSafe(billing?.advance);
    const total = toNumberSafe(billing?.total);
    const balance = toNumberSafe(billing?.balance);
    const productType = getOrderProductType(order);

    if (advance > 0 && !hasAdvancePayment) {
      rows.push({
        transactionId: `legacy-advance-${order.id}`,
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        staffName: order.createdBy || "Unknown",
        staffId: order.createdByUserId || "",
        amount: advance,
        mode: normalizeMode(billing?.paymentMode || "Cash"),
        paymentType: "ADVANCE",
        productType,
        timestamp: order.createdAt,
        order,
      });
    }

    for (const payment of ledger) {
      rows.push({
        transactionId:
          payment.id ||
          `${order.id}-${payment.type}-${payment.mode}-${payment.amount}-${payment.timestamp}`,
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        staffName: order.createdBy || "Unknown",
        staffId: order.createdByUserId || "",
        amount: Number(payment.amount || 0),
        mode: normalizeMode(payment.mode),
        paymentType: normalizePaymentType(payment.type),
        productType,
        timestamp: payment.timestamp || order.createdAt,
        order,
      });
    }

    // Legacy safety net: when explicit payment rows are missing but paid amount exists,
    // synthesize one transaction from billing aggregates so the ledger isn't blank.
    if (ledger.length === 0) {
      const inferredPaid = Math.max(0, total - Math.max(0, balance));
      if (inferredPaid > 0) {
        rows.push({
          transactionId: `inferred-${order.id}`,
          orderId: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName,
          customerPhone: order.customerPhone,
          staffName: order.createdBy || "Unknown",
          staffId: order.createdByUserId || "",
          amount: inferredPaid,
          mode: normalizeMode(billing?.paymentMode || "Cash"),
          paymentType: "BALANCE",
          productType,
          timestamp: order.createdAt,
          order,
        });
      }
    }
  }

  return rows.sort((a, b) => {
    const ta = toSafeDate(a.timestamp)?.getTime() || 0;
    const tb = toSafeDate(b.timestamp)?.getTime() || 0;
    return tb - ta;
  });
};

const getTypeBadgeClasses = (productType: ProductTypeFilter) => {
  if (productType === "Contact Lens") return "bg-violet-50 text-violet-600 border-violet-100";
  if (productType === "Sunglasses") return "bg-pink-50 text-pink-600 border-pink-100";
  if (productType === "Accessory") return "bg-amber-50 text-amber-600 border-amber-100";
  if (productType === "Solution") return "bg-cyan-50 text-cyan-700 border-cyan-100";
  return "bg-blue-50 text-blue-600 border-blue-100";
};

const getModeBadgeClasses = (mode: PaymentMode) => {
  if (mode === "UPI") return "bg-emerald-50 text-emerald-600 border-emerald-100";
  if (mode === "Card") return "bg-blue-50 text-blue-600 border-blue-100";
  if (mode === "Bank Transfer") return "bg-violet-50 text-violet-600 border-violet-100";
  return "bg-amber-50 text-amber-600 border-amber-100";
};

const getPaymentSplit = (rows: TransactionRow[]) =>
  rows.reduce(
    (acc, row) => {
      if (row.mode === "Cash") acc.cash += row.amount;
      else acc.digital += row.amount;
      return acc;
    },
    { cash: 0, digital: 0 }
  );

const getOrderTotals = (order?: Order) => {
  const billing = asObject(order?.billing);
  const ledger = order ? getBillingPayments(billing, order) : [];
  const total = toNumberSafe(billing?.total);
  const paid = ledger.reduce((sum, payment) => sum + toNumberSafe(payment.amount), 0);
  return {
    total,
    paid,
    balance: Math.max(0, total - paid),
  };
};

const formatDateForReport = (raw: string) => {
  const d = parseFlexibleDate(raw);
  if (!d) return "";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

const escapeXml = (value: string) =>
  String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const getInvoiceDateForOrder = (order: Order, billing: Record<string, any>) =>
  String(
    // Existing invoices use billDate as their recorded invoice date.  New
    // database-issued invoices set this to the delivery timestamp.
    billing?.billDate ||
    order.deliveredAt ||
    order.deliveredDate ||
    billing?.deliveredAt ||
    billing?.deliveredDate ||
    ""
  );

const getInvoiceHsnCode = (order: Order) => {
  const codes = Array.from(
    new Set(
      (order.items || [])
        .map((item) => String(item?.hsn || "").trim())
        .filter(Boolean)
    )
  );
  return codes.join(", ");
};

export const TransactionsModule: React.FC<TransactionsModuleProps> = ({ user }) => {
  const isAdminUser =
    user.role === UserRole.ADMIN ||
    user.role === UserRole.SUPER_ADMIN ||
    String(user.role || "").toUpperCase().includes("ADMIN");
  const transactionScopeStoreId = isAdminUser ? "" : user.store_id;
  const [ledgerRows, setLedgerRows] = useState<any[]>(() =>
    (dataService as any).peekCachedTransactionLogs?.(transactionScopeStoreId) ||
    (dataService as any).peekCachedTransactionLogs?.(user.store_id || "") ||
    (dataService as any).peekCachedTransactionLogs?.("") ||
    []
  );
  const [orders, setOrders] = useState<Order[]>(() =>
    (dataService as any).peekCachedOrders?.(transactionScopeStoreId) ||
    (dataService as any).peekCachedOrders?.(user.store_id || "") ||
    (dataService as any).peekCachedOrders?.("") ||
    (dataService as any).peekCheckpointOrders?.(transactionScopeStoreId) ||
    (dataService as any).peekCheckpointOrders?.(user.store_id || "") ||
    (dataService as any).peekCheckpointOrders?.("") ||
    []
  );
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>("individual");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [productFilter, setProductFilter] = useState<ProductTypeFilter>("ALL");
  const [modeFilter, setModeFilter] = useState<PaymentModeFilter>("ALL");
  const [staffFilter, setStaffFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [minAmount, setMinAmount] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  const [previewOrder, setPreviewOrder] = useState<Order | null>(null);
  const [isGstExporting, setIsGstExporting] = useState(false);
  const [staffDirectory, setStaffDirectory] = useState<User[]>([]);
  const [transferOrder, setTransferOrder] = useState<Order | null>(null);
  const [transferToStaffId, setTransferToStaffId] = useState("");
  const [isTransferringOwnership, setIsTransferringOwnership] = useState(false);
  // Match dashboard scoping so admins always see the full payment ledger.
  const storeDisplayName = sanitizeStoreName(user.store_name || "OPTILLIO");

  useEffect(() => {
    let mounted = true;
    const altScopeStoreId = user.store_id || "";
    const mapRawOrder = (o: any): Order => ({
        id: String(o?.id || ""),
        orderNumber: String(o?.ordernumber || ""),
        customerId: String(o?.customerid || ""),
        customerName: String(o?.customername || ""),
        customerPhone: String(o?.customerphone || ""),
        customerAge: o?.customerage ?? "",
        storeId: String(o?.storeid || ""),
        items: Array.isArray(o?.items) ? o.items : [],
        prescription: (o?.prescription || {
          id: "",
          customerId: "",
          date: "",
          recordedBy: "",
          pd: "",
          rightEye: { sph: "", cyl: "", axis: "", add: "", prism: "" },
          leftEye: { sph: "", cyl: "", axis: "", add: "", prism: "" },
        }) as any,
        billing: (o?.billing || { subtotal: 0, discount: 0, gstPercent: 0, taxAmount: 0, cgstAmount: 0, sgstAmount: 0, total: 0, advance: 0, balance: 0, paymentMode: "Cash", payments: [] }) as any,
        status: (o?.status || "CREATED") as any,
        createdAt: String(o?.createdat || ""),
        createdBy: String(o?.createdby || ""),
        createdByUserId: String(o?.createdbyuserid || ""),
        trackingToken: String(o?.trackingtoken || ""),
        deliveryDate: String(o?.deliverydate || ""),
        deliveryTime: String(o?.deliverytime || ""),
        deliveredAt: String(o?.deliveredat || ""),
        deliveredDate: String(o?.delivereddate || ""),
        deliveredTime: String(o?.deliveredtime || ""),
      });
    const directOrdersFallback = async (forceGlobal = false): Promise<Order[]> => {
      let query = supabase.from("orders").select("*").order("createdat", { ascending: false }).limit(2000);
      const targetStore = !forceGlobal ? (transactionScopeStoreId || altScopeStoreId) : "";
      if (targetStore) query = query.eq("storeid", targetStore);
      const { data, error } = await query;
      if (error) return [];
      return (data || []).map(mapRawOrder);
    };
    const loadOrdersSafely = async () => {
      try {
        const primary = await ((dataService as any).getOrdersLive?.(transactionScopeStoreId) || dataService.getOrders(transactionScopeStoreId));
        if (Array.isArray(primary) && primary.length > 0) return primary;
        if (transactionScopeStoreId === "" && altScopeStoreId) {
          const scoped = await ((dataService as any).getOrdersLive?.(altScopeStoreId) || dataService.getOrders(altScopeStoreId));
          if (Array.isArray(scoped) && scoped.length > 0) return scoped;
        }
        // Final safety net: if a scoped fetch is empty (role/store drift), try global scope.
        if (transactionScopeStoreId && transactionScopeStoreId !== "") {
          const globalRows = await ((dataService as any).getOrdersLive?.("") || dataService.getOrders(""));
          if (Array.isArray(globalRows) && globalRows.length > 0) return globalRows;
        }
        return primary || [];
      } catch {
        try {
          const fromStandard = await dataService.getOrders(transactionScopeStoreId);
          if (Array.isArray(fromStandard) && fromStandard.length > 0) return fromStandard;
          if (transactionScopeStoreId === "" && altScopeStoreId) {
            const scoped = await dataService.getOrders(altScopeStoreId);
            if (Array.isArray(scoped) && scoped.length > 0) return scoped;
          }
          if (transactionScopeStoreId && transactionScopeStoreId !== "") {
            const globalRows = await dataService.getOrders("");
            if (Array.isArray(globalRows) && globalRows.length > 0) return globalRows;
          }
        } catch {
          // continue fallback
        }
        return (
          (dataService as any).peekCachedOrders?.(transactionScopeStoreId) ||
          (dataService as any).peekCachedOrders?.(altScopeStoreId) ||
          (dataService as any).peekCachedOrders?.("") ||
          (dataService as any).peekCheckpointOrders?.(transactionScopeStoreId) ||
          (dataService as any).peekCheckpointOrders?.(altScopeStoreId) ||
          (dataService as any).peekCheckpointOrders?.("") ||
          []
        ) as Order[];
      }
    };

    const loadLogsSafely = async () => {
      try {
        const primary =
          await ((dataService as any).getTransactionLogsLive?.(transactionScopeStoreId) || dataService.getTransactionLogs(transactionScopeStoreId));
        if (Array.isArray(primary) && primary.length > 0) return primary;
        if (transactionScopeStoreId && transactionScopeStoreId !== "") {
          const globalRows =
            await ((dataService as any).getTransactionLogsLive?.("") || dataService.getTransactionLogs(""));
          if (Array.isArray(globalRows) && globalRows.length > 0) return globalRows;
        }
        return primary || [];
      } catch {
        try {
          const primary = await dataService.getTransactionLogs(transactionScopeStoreId);
          if (Array.isArray(primary) && primary.length > 0) return primary;
          if (transactionScopeStoreId === "" && altScopeStoreId) {
            const scoped = await dataService.getTransactionLogs(altScopeStoreId);
            if (Array.isArray(scoped) && scoped.length > 0) return scoped;
          }
          if (transactionScopeStoreId && transactionScopeStoreId !== "") {
            const globalRows = await dataService.getTransactionLogs("");
            if (Array.isArray(globalRows) && globalRows.length > 0) return globalRows;
          }
          return primary || [];
        } catch {
          return (
            (dataService as any).peekCachedTransactionLogs?.(transactionScopeStoreId) ||
            (dataService as any).peekCachedTransactionLogs?.(altScopeStoreId) ||
            (dataService as any).peekCachedTransactionLogs?.("") ||
            []
          ) as any[];
        }
      }
    };

    const load = async () => {
      setIsLoading(true);
      try {
        const [logs, loadedOrders] = await Promise.all([
          loadLogsSafely(),
          loadOrdersSafely(),
        ]);
        let orderData = (loadedOrders && loadedOrders.length > 0) ? loadedOrders : await directOrdersFallback(false);
        if ((!orderData || orderData.length === 0) && (transactionScopeStoreId || altScopeStoreId)) {
          orderData = await directOrdersFallback(true);
        }
        if (!mounted) return;

        setOrders(orderData || []);
        setLedgerRows(logs || []);

        if (logs.length === 0 && orderData.length > 0 && typeof (dataService as any).backfillTransactionLogsFromOrders === "function") {
          try {
            await (dataService as any).backfillTransactionLogsFromOrders(transactionScopeStoreId);
            const refreshed = await dataService.getTransactionLogs(transactionScopeStoreId);
            if (mounted) setLedgerRows(refreshed || []);
          } catch {
            // Keep graceful order-derived fallback if backfill is not available.
          }
        }
      } finally {
        if (mounted) setIsLoading(false);
      }
    };

    void load();

    const unsubscribeOrders = subscribeToOrders(transactionScopeStoreId, async (data) => {
      if (!mounted) return;
      setOrders((prev) => {
        const next = (data || []) as Order[];
        // Realtime scoped fetch can occasionally return empty due scope drift;
        // avoid wiping already-loaded rows on a transient empty payload.
        if (next.length === 0 && prev.length > 0) return prev;
        return next;
      });
    });

    const unsubscribeTransactions = subscribeToTransactionLogs(transactionScopeStoreId, (data) => {
      if (!mounted) return;
      setLedgerRows((prev) => {
        const next = (data || []) as any[];
        if (next.length === 0 && prev.length > 0) return prev;
        return next;
      });
    });

    const refreshVisibleData = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void Promise.all([
        loadOrdersSafely(),
        loadLogsSafely(),
      ]).then(async ([loadedOrders, logsData]) => {
        if (!mounted) return;
        let orderData = (loadedOrders && loadedOrders.length > 0) ? loadedOrders : await directOrdersFallback(false);
        if ((!orderData || orderData.length === 0) && (transactionScopeStoreId || altScopeStoreId)) {
          orderData = await directOrdersFallback(true);
        }
        if (!mounted) return;
        setOrders(orderData || []);
        setLedgerRows(logsData || []);
      }).catch(() => {
        // keep current rendered rows if refresh fails
      });
    };

    // Realtime is the primary path; this recovery refresh avoids rebuilding
    // the complete ledger every few seconds on constrained devices.
    const refreshTimer = setInterval(refreshVisibleData, 90000);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refreshVisibleData();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      mounted = false;
      clearInterval(refreshTimer);
      unsubscribeOrders();
      unsubscribeTransactions();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [transactionScopeStoreId]);

  useEffect(() => {
    if (!isAdminUser) return;
    let mounted = true;
    dataService.getStaff(user.store_id)
      .then((list) => {
        if (!mounted) return;
        setStaffDirectory((list || []).filter((s) => s.active));
      })
      .catch((err) => {
        console.error("[TXN-STAFF-LIST] Error:", err);
      });
    return () => {
      mounted = false;
    };
  }, [isAdminUser, user.store_id]);

  const orderMap = useMemo(() => {
    const map = new Map<string, Order>();
    for (const order of orders) {
      if (order.id) map.set(order.id, order);
      if (order.orderNumber) map.set(order.orderNumber, order);
    }
    return map;
  }, [orders]);

  const orderDerivedRows = useMemo(() => asTransactionRows(orders), [orders]);

  const ledgerBackedRows = useMemo(() => {
    if (!ledgerRows.length) return [] as TransactionRow[];

    return (ledgerRows || [])
      .map((row) => {
        const eventType = String(row.eventtype || "");
        if (eventType === "PAYMENT_REMOVED") return null;
        const linkedOrder = orderMap.get(String(row.orderid || "")) || orderMap.get(String(row.ordernumber || ""));
        const timestamp = String(row.paymenttimestamp || row.createdat || linkedOrder?.createdAt || "");
        const amount = toNumberSafe(row.amount);

        if (!timestamp || amount <= 0) return null;

        return {
          transactionId: String(row.paymentid || row.id || `${row.orderid}-${timestamp}`),
          orderId: String(row.orderid || linkedOrder?.id || ""),
          orderNumber: String(row.ordernumber || linkedOrder?.orderNumber || ""),
          customerName: String(row.customername || linkedOrder?.customerName || "Walk-in Customer"),
          customerPhone: String(row.customerphone || linkedOrder?.customerPhone || "-"),
          staffName: String(row.createdby || linkedOrder?.createdBy || "Admin User"),
          staffId: String(row.createdbyuserid || linkedOrder?.createdByUserId || ""),
          amount,
          mode: normalizeMode(row.mode),
          paymentType: normalizePaymentType(row.type),
          productType: getOrderProductType(linkedOrder),
          timestamp,
          order: linkedOrder,
          eventType,
        } satisfies TransactionRow;
      })
      .filter(Boolean) as TransactionRow[];
  }, [ledgerRows, orderMap]);

  const allRows = useMemo(() => {
    const merged: TransactionRow[] = [];
    const seen = new Set<string>();

    for (const row of ledgerBackedRows) {
      const identity = getTransactionRowIdentity(row);
      if (seen.has(identity)) continue;
      merged.push(row);
      seen.add(identity);
    }

    for (const row of orderDerivedRows) {
      const identity = getTransactionRowIdentity(row);
      if (seen.has(identity)) continue;
      merged.push(row);
      seen.add(identity);
    }

    return merged.sort((a, b) => {
      const ta = toSafeDate(a.timestamp)?.getTime() || 0;
      const tb = toSafeDate(b.timestamp)?.getTime() || 0;
      return tb - ta;
    });
  }, [ledgerBackedRows, orderDerivedRows]);

  const sourceRows = useMemo(() => {
    return allRows;
  }, [allRows]);

  const staffOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of sourceRows) {
      const key = row.staffId || row.staffName || "Unknown";
      map.set(key, row.staffName || "Unknown");
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [sourceRows]);

  const filteredRows = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const digits = deferredSearch.replace(/\D/g, "");
    const min = amountFromText(minAmount);
    const max = amountFromText(maxAmount);
    const from = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : null;
    const to = toDate ? new Date(`${toDate}T23:59:59`).getTime() : null;

    const getSearchScore = (row: TransactionRow) => {
      if (!q && !digits) return 0;

      const orderDigits = row.orderNumber.replace(/\D/g, "");
      const orderNumber = row.orderNumber.toLowerCase();
      const customerName = row.customerName.toLowerCase();
      const customerPhone = row.customerPhone.replace(/\D/g, "");
      const staffName = row.staffName.toLowerCase();

      if (digits && orderDigits === digits) return 0;
      if (q && orderNumber === q) return 0;
      if (digits && orderDigits.startsWith(digits)) return 1;
      if (q && orderNumber.startsWith(q)) return 1;
      if (digits && orderDigits.includes(digits)) return 2;
      if (q && orderNumber.includes(q)) return 2;
      if (q && customerName.includes(q)) return 3;
      if (digits && customerPhone.includes(digits)) return 4;
      if (q && staffName.includes(q)) return 5;
      return 99;
    };

    const matched = sourceRows.filter((row) => {
      const t = toSafeDate(row.timestamp)?.getTime() || 0;
      const amount = row.amount;
      const staffKey = row.staffId || row.staffName || "Unknown";

      if (q) {
        const blob = `${row.orderNumber} ${row.customerName} ${row.customerPhone} ${row.staffName}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      if (digits) {
        const blobDigits = `${row.orderNumber} ${row.customerPhone}`.replace(/\D/g, "");
        if (!blobDigits.includes(digits)) return false;
      }
      if (productFilter !== "ALL" && row.productType !== productFilter) return false;
      if (modeFilter !== "ALL" && row.mode !== modeFilter) return false;
      if (staffFilter !== "ALL" && staffKey !== staffFilter) return false;
      if (from != null && t < from) return false;
      if (to != null && t > to) return false;
      if (!Number.isNaN(min) && amount < min) return false;
      if (!Number.isNaN(max) && amount > max) return false;
      return true;
    });

    return matched.sort((a, b) => {
      const scoreDiff = getSearchScore(a) - getSearchScore(b);
      if (scoreDiff !== 0) return scoreDiff;
      const ta = toSafeDate(a.timestamp)?.getTime() || 0;
      const tb = toSafeDate(b.timestamp)?.getTime() || 0;
      return tb - ta;
    });
  }, [sourceRows, deferredSearch, productFilter, modeFilter, staffFilter, fromDate, toDate, minAmount, maxAmount]);

  const groupedRows = useMemo(() => {
    const map = new Map<
      string,
      {
        order: Order | undefined;
        orderNumber: string;
        customerName: string;
        customerPhone: string;
        staffName: string;
        productType: ProductTypeFilter;
        latestTimestamp: string;
        txnCount: number;
        totalReceived: number;
        advanceTotal: number;
        balanceTotal: number;
      }
    >();

    for (const row of filteredRows) {
      const key = row.orderId || row.orderNumber;
      const prev = map.get(key);

      if (!prev) {
        map.set(key, {
          order: row.order,
          orderNumber: row.orderNumber,
          customerName: row.customerName,
          customerPhone: row.customerPhone,
          staffName: row.staffName,
          productType: row.productType,
          latestTimestamp: row.timestamp,
          txnCount: 1,
          totalReceived: row.amount,
          advanceTotal: row.paymentType === "ADVANCE" ? row.amount : 0,
          balanceTotal: row.paymentType === "BALANCE" ? row.amount : 0,
        });
      } else {
        const prevTime = toSafeDate(prev.latestTimestamp)?.getTime() || 0;
        const currTime = toSafeDate(row.timestamp)?.getTime() || 0;
        prev.latestTimestamp = currTime > prevTime ? row.timestamp : prev.latestTimestamp;
        prev.txnCount += 1;
        prev.totalReceived += row.amount;
        if (row.paymentType === "ADVANCE") prev.advanceTotal += row.amount;
        if (row.paymentType === "BALANCE") prev.balanceTotal += row.amount;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      const ta = toSafeDate(a.latestTimestamp)?.getTime() || 0;
      const tb = toSafeDate(b.latestTimestamp)?.getTime() || 0;
      return tb - ta;
    });
  }, [filteredRows]);

  const displayedRows = filteredRows;

  const totalReceived = displayedRows.reduce((sum, row) => sum + row.amount, 0);
  const totalsByMode = useMemo(() => getPaymentSplit(displayedRows), [displayedRows]);
  const totalOrders = useMemo(() => new Set(displayedRows.map((row) => row.orderId || row.orderNumber)).size, [displayedRows]);
  const txnDebugEnabled = typeof window !== "undefined" && window.location.search.includes("txnDebug=1");

  const gstReportRows = useMemo(() => {
    const from = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : null;
    const to = toDate ? new Date(`${toDate}T23:59:59`).getTime() : null;
    const reportRows: GstReportRow[] = [];

    for (const order of orders) {
      const billing = asObject(order.billing);
      const status = String(order.status || "").toUpperCase();
      const hasDeliveryProof = Boolean(
        String(order.deliveredAt || "").trim() ||
        String(order.deliveredDate || "").trim() ||
        String((billing as any)?.deliveredAt || "").trim() ||
        String((billing as any)?.deliveredDate || "").trim()
      );
      const total = toNumberSafe(billing.total);
      const paid = getBillingPayments(billing, order)
        .reduce((sum, payment) => sum + toNumberSafe(payment.amount), 0);
      const paymentStatus: GstReportRow["paymentStatus"] = paid + 0.5 >= total ? "Paid" : "Pending";
      const deliveryDateRaw = String(
        order.deliveredAt ||
        order.deliveredDate ||
        (billing as any)?.deliveredAt ||
        (billing as any)?.deliveredDate ||
        ""
      );
      const deliveryDateObj = parseFlexibleDate(deliveryDateRaw);
      const deliveryTime = deliveryDateObj?.getTime() || 0;
      const invoiceDateRaw = getInvoiceDateForOrder(order, billing);
      const invoiceDateObj = parseFlexibleDate(invoiceDateRaw);
      const invoiceTime = invoiceDateObj?.getTime() || 0;

      if (status !== "DELIVERED") continue;
      if (!hasDeliveryProof) continue;
      // A tax invoice remains reportable even when payment is outstanding.
      // Excluding part-paid invoices was the direct cause of skipped invoice
      // numbers in the exported spreadsheet.
      if (total <= 0) continue;
      if (!invoiceDateObj) continue;
      if (from != null && invoiceTime < from) continue;
      if (to != null && invoiceTime > to) continue;

      const invoiceNumber = String(billing.billNumber || "").trim();
      if (!invoiceNumber) continue;
      const invoiceDate = formatDateForReport(invoiceDateRaw);
      const invoiceValue = Number(total.toFixed(2));
      const recipientGstin = String(billing.customerGstin || "");
      const hsnCode = getInvoiceHsnCode(order);
      const gstBreakdown = getGstBreakdownForItems(order.items || [], toNumberSafe(billing.discount));

      if (gstBreakdown.length === 0) {
        reportRows.push({
          gstinUinOfRecipient: recipientGstin,
          invoiceNumber,
          invoiceDate,
          invoiceValue,
          hsnCode,
          placeOfSupply: "Bengaluru, Karnataka",
          reverseCharge: "N",
          applicablePercentOfTaxRate: Number(toNumberSafe(billing.gstPercent).toFixed(2)),
          invoiceType: "B2C",
          rate: Number(toNumberSafe(billing.gstPercent).toFixed(2)),
          cgstRate: Number((toNumberSafe(billing.gstPercent) / 2).toFixed(2)),
          cgstAmount: Number((toNumberSafe(billing.taxAmount) / 2).toFixed(2)),
          sgstRate: Number((toNumberSafe(billing.gstPercent) / 2).toFixed(2)),
          sgstAmount: Number((toNumberSafe(billing.taxAmount) / 2).toFixed(2)),
          taxableValue: Number((invoiceValue - toNumberSafe(billing.taxAmount)).toFixed(2)),
          cessAmount: 0,
          totalTax: Number(toNumberSafe(billing.taxAmount).toFixed(2)),
          netAmount: Math.round(invoiceValue),
          paymentStatus,
          deliverySortTime: deliveryTime || invoiceTime,
        });
        continue;
      }

      for (const slab of gstBreakdown) {
        const totalTax = Number((slab.cgstAmount + slab.sgstAmount).toFixed(2));
        const netAmount = Math.round(slab.taxableValue + totalTax);
        reportRows.push({
          gstinUinOfRecipient: recipientGstin,
          invoiceNumber,
          invoiceDate,
          invoiceValue,
          hsnCode,
          placeOfSupply: "Bengaluru, Karnataka",
          reverseCharge: "N",
          applicablePercentOfTaxRate: Number(slab.gstRate.toFixed(2)),
          invoiceType: "B2C",
          rate: Number(slab.gstRate.toFixed(2)),
          cgstRate: Number(slab.cgstRate.toFixed(2)),
          cgstAmount: Number(slab.cgstAmount.toFixed(2)),
          sgstRate: Number(slab.sgstRate.toFixed(2)),
          sgstAmount: Number(slab.sgstAmount.toFixed(2)),
          taxableValue: Number(slab.taxableValue.toFixed(2)),
          cessAmount: 0,
          totalTax,
          netAmount,
          paymentStatus,
          deliverySortTime: deliveryTime || invoiceTime,
        });
      }
    }

    const uniqueRows = Array.from(
      reportRows.reduce((map, row) => {
        const key = [
          row.gstinUinOfRecipient,
          row.invoiceNumber,
          row.invoiceDate,
          row.hsnCode,
          row.invoiceType,
          row.rate,
          row.taxableValue,
          row.cgstAmount,
          row.sgstAmount,
          row.totalTax,
          row.netAmount,
        ].join("::");
        if (!map.has(key)) map.set(key, row);
        return map;
      }, new Map<string, GstReportRow>())
      .values()
    );

    return uniqueRows.sort((a, b) => {
      const invoiceDiff = toNumberSafe(a.invoiceNumber) - toNumberSafe(b.invoiceNumber);
      if (invoiceDiff !== 0) return invoiceDiff;
      if (a.deliverySortTime !== b.deliverySortTime) return a.deliverySortTime - b.deliverySortTime;
      return String(a.invoiceNumber || "").localeCompare(String(b.invoiceNumber || ""), undefined, { numeric: true });
    });
  }, [orders, fromDate, toDate]);

  const resetFilters = () => {
    setSearch("");
    setProductFilter("ALL");
    setModeFilter("ALL");
    setStaffFilter("ALL");
    // Reset should show the full ledger history, not just today's records.
    setFromDate("");
    setToDate("");
    setMinAmount("");
    setMaxAmount("");
  };

  const handleDownloadGstReport = () => {
    if (isGstExporting) return;
    if (gstReportRows.length === 0) {
      alert("No eligible delivered and invoiced orders found for GST report.");
      return;
    }

    setIsGstExporting(true);
    try {
      const headers = [
        "GSTIN/UIN",
        "Invoice No",
        "Invoice date",
        "Invoice Value",
        "HSN Code",
        "Place Of Supply",
        "Reverse Charge",
        "Applicable %",
        "Invoice Type",
        "Rate",
        "CGST Rate",
        "CGST Amount",
        "SGST Rate",
        "SGST Amount",
        "Taxable Value",
        "Cess Amount",
        "Total Tax",
        "Net Amount",
        "Payment Status",
      ];

      const rowsXml = [
        `<Row>${headers.map((h) => `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`).join("")}</Row>`,
        ...gstReportRows.map(
          (row) => `<Row>
            <Cell><Data ss:Type="String">${escapeXml(row.gstinUinOfRecipient)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.invoiceNumber)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.invoiceDate)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.invoiceValue.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.hsnCode)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.placeOfSupply)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.reverseCharge)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.applicablePercentOfTaxRate.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.invoiceType)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.rate.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.cgstRate.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.cgstAmount.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.sgstRate.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.sgstAmount.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.taxableValue.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.cessAmount.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${row.totalTax.toFixed(2)}</Data></Cell>
            <Cell><Data ss:Type="Number">${Math.round(row.netAmount)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(row.paymentStatus)}</Data></Cell>
          </Row>`
        ),
      ].join("");

      const workbookXml = `<?xml version="1.0"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:html="http://www.w3.org/TR/REC-html40">
  <Worksheet ss:Name="GST Report">
    <Table>${rowsXml}</Table>
  </Worksheet>
</Workbook>`;

      const blob = new Blob([workbookXml], { type: "application/vnd.ms-excel;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
      const link = document.createElement("a");
      link.href = url;
      link.download = `gst-report-${stamp}.xls`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } finally {
      setIsGstExporting(false);
    }
  };

  const handlePrintOrder = (order?: Order) => {
    if (!order) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      alert("Popup blocked. Please allow popups to print receipts.");
      return;
    }

    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Receipt ${order.orderNumber}</title>
          <meta charset="utf-8" />
          <script src="https://cdn.tailwindcss.com"></script>
          <style>
            body { margin: 0; padding: 0; background: white; }
            @page { size: A4; margin: 0; }
            #print-root { width: 210mm; margin: 0 auto; }
          </style>
        </head>
        <body>
          <div id="print-root"></div>
        </body>
      </html>
    `);
    printWindow.document.close();

    const rootElement = printWindow.document.getElementById("print-root");
    if (!rootElement) return;

    const root = createRoot(rootElement);
    root.render(<ReceiptTemplate order={order} storeName={storeDisplayName} />);

    setTimeout(() => {
      printWindow.focus();
      printWindow.print();
    }, 600);
  };

  const openTransferOwnership = (order?: Order) => {
    if (!order) return;
    setTransferOrder(order);
    setTransferToStaffId(order.createdByUserId || "");
  };

  const handleTransferOwnership = async () => {
    if (!transferOrder || !transferToStaffId || isTransferringOwnership) return;
    const targetStaff = staffDirectory.find((s) => s.user_id === transferToStaffId);
    if (!targetStaff) {
      alert("Selected staff is invalid.");
      return;
    }
    if (targetStaff.user_id === transferOrder.createdByUserId) {
      setTransferOrder(null);
      return;
    }
    const ok = window.confirm(
      `Transfer complete ownership of ${transferOrder.orderNumber} to ${targetStaff.name} (${targetStaff.user_id})?`
    );
    if (!ok) return;

    setIsTransferringOwnership(true);
    try {
      const updated = await (dataService as any).transferOrderOwnership(
        transferOrder.id,
        targetStaff.user_id,
        targetStaff.name
      );
      if (!updated) throw new Error("Transfer failed");

      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      setLedgerRows((prev) =>
        (prev || []).map((row: any) =>
          String(row?.orderid || "") === updated.id
            ? { ...row, createdby: targetStaff.name, createdbyuserid: targetStaff.user_id }
            : row
        )
      );
      if (previewOrder?.id === updated.id) setPreviewOrder(updated);
      setTransferOrder(null);
    } catch (err: any) {
      console.error("[TXN-TRANSFER] Error:", err);
      alert(err?.message || "Unable to transfer ownership.");
    } finally {
      setIsTransferringOwnership(false);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-10">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-4xl font-black uppercase italic leading-none tracking-tight text-slate-950">Transactions</h1>
          <p className="mt-2 text-[11px] font-black uppercase tracking-[0.18em] text-slate-500">Payment Audit Ledger By Order</p>
        </div>
        <div className="w-full max-w-[230px] rounded-[24px] border border-slate-200 bg-white px-6 py-4 shadow-[0_10px_30px_rgba(15,23,42,0.06)]">
          <p className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-400">Total Received</p>
          <p className="mt-2 text-4xl font-black italic leading-none text-slate-950">{formatCurrency(totalReceived)}</p>
        </div>
      </header>

      <section className="rounded-[34px] border border-slate-200 bg-white p-5 shadow-[0_18px_40px_rgba(15,23,42,0.05)] md:p-7">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order / customer / phone / staff"
            className="min-w-0 flex-1 rounded-2xl border border-slate-200 bg-slate-50 px-5 py-4 text-base font-black italic text-slate-900 outline-none placeholder:text-slate-400 focus:border-[#1e3a8a]/30 focus:ring-4 focus:ring-[#1e3a8a]/10"
          />
          <div className="flex items-center rounded-2xl bg-slate-100 p-1.5 shadow-inner">
            <button
              onClick={() => setViewMode("individual")}
              className={`rounded-xl px-5 py-3 text-xs font-black uppercase italic transition-all ${viewMode === "individual" ? "bg-white text-[#1e3a8a] shadow-sm" : "text-slate-500"}`}
            >
              Individual
            </button>
            <button
              onClick={() => setViewMode("grouped")}
              className={`rounded-xl px-5 py-3 text-xs font-black uppercase italic transition-all ${viewMode === "grouped" ? "bg-white text-slate-700 shadow-sm" : "text-slate-500"}`}
              >
                Grouped
              </button>
            </div>
            <button
              onClick={resetFilters}
              className="rounded-2xl border border-slate-200 bg-white px-5 py-3 text-xs font-black uppercase italic text-slate-500 transition-all hover:border-[#1e3a8a]/30 hover:text-[#1e3a8a]"
            >
              Reset Filters
            </button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1fr_1fr_1fr_1.1fr]">
          <select
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value as ProductTypeFilter)}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black uppercase italic text-slate-900 outline-none focus:border-[#1e3a8a]/30"
          >
            {PRODUCT_TYPES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as PaymentModeFilter)}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black uppercase italic text-slate-900 outline-none focus:border-[#1e3a8a]/30"
          >
            {PAYMENT_MODES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <select
            value={staffFilter}
            onChange={(e) => setStaffFilter(e.target.value)}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black uppercase italic text-slate-900 outline-none focus:border-[#1e3a8a]/30"
          >
            <option value="ALL">All Staff</option>
            {staffOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black uppercase italic text-slate-900 outline-none focus:border-[#1e3a8a]/30"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black uppercase italic text-slate-900 outline-none focus:border-[#1e3a8a]/30"
          />
          <div className="grid grid-cols-2 gap-3 xl:col-span-2 xl:grid-cols-[1fr_1fr_1.1fr_1.2fr]">
            <input
              type="number"
              value={minAmount}
              onChange={(e) => setMinAmount(e.target.value)}
              placeholder="Min Rs."
              className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black italic text-slate-900 outline-none placeholder:text-slate-400 focus:border-[#1e3a8a]/30"
            />
            <input
              type="number"
              value={maxAmount}
              onChange={(e) => setMaxAmount(e.target.value)}
              placeholder="Max Rs."
              className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-black italic text-slate-900 outline-none placeholder:text-slate-400 focus:border-[#1e3a8a]/30"
            />
            <button
              onClick={resetFilters}
              className="rounded-2xl bg-slate-900 px-4 py-3.5 text-sm font-black uppercase italic text-white shadow-[0_12px_30px_rgba(15,23,42,0.22)] transition-all hover:bg-[#1e3a8a]"
            >
              Reset
            </button>
            <button
              onClick={handleDownloadGstReport}
              disabled={isGstExporting}
              className="col-span-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3.5 text-sm font-black uppercase italic text-emerald-700 shadow-[0_10px_24px_rgba(16,185,129,0.14)] transition-all hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50 xl:col-span-1"
            >
              {isGstExporting ? "Preparing GST..." : "Download GST Report"}
            </button>
          </div>
        </div>
      </section>

      {txnDebugEnabled && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-900">
          <p className="font-black uppercase tracking-[0.12em]">Transactions Debug</p>
          <p className="mt-1">
            role={String(user.role)} | userStore={String(user.store_id || "-")} | scopeStore={String(transactionScopeStoreId || "ALL")}
          </p>
          <p className="mt-1">
            orders={orders.length} | ledgerRows={ledgerRows.length} | orderDerived={orderDerivedRows.length} | ledgerBacked={ledgerBackedRows.length} | allRows={allRows.length} | filtered={filteredRows.length}
          </p>
          <p className="mt-1">
            filters: search="{search}" product={productFilter} mode={modeFilter} staff={staffFilter} from={fromDate || "-"} to={toDate || "-"} min={minAmount || "-"} max={maxAmount || "-"}
          </p>
        </section>
      )}

      {isLoading ? (
        <div className="rounded-[34px] border border-slate-200 bg-white p-12 text-center text-sm font-black uppercase italic tracking-[0.18em] text-slate-400 shadow-[0_18px_40px_rgba(15,23,42,0.05)]">
          Loading transactions...
        </div>
      ) : viewMode === "individual" ? (
        <section className="overflow-hidden rounded-[34px] border border-slate-200 bg-white shadow-[0_18px_40px_rgba(15,23,42,0.05)]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1220px]">
              <thead className="border-b border-slate-100 bg-slate-50">
                <tr className="text-left text-[11px] font-black uppercase tracking-[0.16em] text-slate-500">
                  <th className="px-6 py-5 italic">Date &amp; Time</th>
                  <th className="px-6 py-5 italic">Order No</th>
                  <th className="px-6 py-5 italic">Mode</th>
                  <th className="px-6 py-5 italic">Type</th>
                  <th className="px-6 py-5 italic">Amount</th>
                  <th className="px-6 py-5 italic">Customer</th>
                  <th className="px-6 py-5 italic">Phone</th>
                  <th className="px-6 py-5 italic">Staff</th>
                  <th className="px-6 py-5 italic">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-6 py-24 text-center text-2xl font-black uppercase italic text-slate-300">
                      No Transactions Found
                    </td>
                  </tr>
                ) : (
                  displayedRows.map((row) => {
                    const linkedOrder = row.order || orderMap.get(row.orderId);
                    const totals = getOrderTotals(linkedOrder);

                    return (
                      <tr
                        key={`${row.orderId}-${row.transactionId}`}
                        onClick={() => linkedOrder && setPreviewOrder(linkedOrder)}
                        className={`group text-sm text-slate-700 transition-colors ${linkedOrder ? "cursor-pointer hover:bg-slate-50" : ""}`}
                      >
                        <td className="px-6 py-5 align-top">
                          <p className="font-bold text-slate-800">{formatDateTime(row.timestamp)}</p>
                          <p className="mt-1 text-xs font-bold uppercase tracking-[0.12em] text-slate-400">{row.transactionId || "-"}</p>
                        </td>
                        <td className="px-6 py-5 align-top">
                          <p className="font-black text-[#2563eb]">{row.orderNumber || "-"}</p>
                          <p className="mt-1 text-xs font-bold text-slate-400">Total {formatCurrency(totals.total)}</p>
                        </td>
                        <td className="px-6 py-5 align-top">
                          <span className={`inline-flex rounded-xl border px-3 py-2 text-xs font-black ${getModeBadgeClasses(row.mode)}`}>
                            {row.mode}
                          </span>
                        </td>
                        <td className="px-6 py-5 align-top">
                          <div className="flex flex-wrap gap-2">
                            <span className={`inline-flex rounded-xl border px-3 py-2 text-xs font-black ${getTypeBadgeClasses(row.productType)}`}>
                              {row.productType}
                            </span>
                            <span className="inline-flex rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-600">
                              {row.paymentType}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-5 align-top text-lg font-black italic text-emerald-500">{formatCurrency(row.amount)}</td>
                        <td className="px-6 py-5 align-top">
                          <p className="font-bold text-slate-800">{row.customerName || "-"}</p>
                          <p className="mt-1 text-xs font-bold text-slate-400">Received {formatCurrency(totals.paid)}</p>
                        </td>
                        <td className="px-6 py-5 align-top font-bold text-slate-600">{formatPhoneDisplay(row.customerPhone) || row.customerPhone || "-"}</td>
                        <td className="px-6 py-5 align-top">
                          <p className="font-bold text-slate-700">{row.staffName || "-"}</p>
                          <p className="mt-1 text-xs font-bold text-slate-400">Pending {formatCurrency(totals.balance)}</p>
                        </td>
                        <td className="px-6 py-5 align-top">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                if (linkedOrder) setPreviewOrder(linkedOrder);
                              }}
                              disabled={!linkedOrder}
                              className="rounded-xl border border-slate-200 bg-white p-2.5 text-slate-500 shadow-sm transition-all hover:border-slate-300 hover:text-[#1e3a8a] disabled:cursor-not-allowed disabled:opacity-40"
                              title="View transaction"
                            >
                              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0Z" />
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M2.458 12C3.732 7.943 7.523 5 12 5s8.268 2.943 9.542 7c-1.274 4.057-5.065 7-9.542 7S3.732 16.057 2.458 12Z" />
                              </svg>
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePrintOrder(linkedOrder);
                              }}
                              disabled={!linkedOrder}
                              className="rounded-xl border border-slate-200 bg-white p-2.5 text-slate-500 shadow-sm transition-all hover:border-slate-300 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
                              title="Print receipt"
                            >
                              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 9V4h12v5M6 18h12v2H6zm0-4h12a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2Z" />
                              </svg>
                            </button>
                            {isAdminUser && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openTransferOwnership(linkedOrder);
                                }}
                                disabled={!linkedOrder}
                                className="rounded-xl border border-blue-200 bg-blue-50 px-2.5 py-2 text-[10px] font-black uppercase italic text-blue-700 shadow-sm transition-all hover:border-blue-300 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
                                title="Transfer order ownership"
                              >
                                Transfer
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-slate-100 bg-white px-5 py-5 md:grid-cols-4">
            <div className="flex items-center gap-3 rounded-2xl bg-slate-50 px-4 py-3">
              <div className="rounded-xl bg-blue-50 p-3 text-blue-600">
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 7h16M4 12h10M4 17h8" />
                </svg>
              </div>
              <div>
                <p className="text-xs font-black text-slate-400">Total Orders</p>
                <p className="text-3xl font-black italic text-slate-950">{totalOrders}</p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-2xl bg-slate-50 px-4 py-3">
              <div className="rounded-xl bg-emerald-50 p-3 text-emerald-600">
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1" />
                </svg>
              </div>
              <div>
                <p className="text-xs font-black text-slate-400">Total Received</p>
                <p className="text-3xl font-black italic text-emerald-500">{formatCurrency(totalReceived)}</p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-100 px-4 py-3">
              <p className="text-xs font-black text-slate-400">Cash</p>
              <p className="mt-2 text-3xl font-black italic text-amber-500">{formatCurrency(totalsByMode.cash)}</p>
            </div>
            <div className="rounded-2xl border border-slate-100 px-4 py-3">
              <p className="text-xs font-black text-slate-400">Digital</p>
              <p className="mt-2 text-3xl font-black italic text-emerald-500">{formatCurrency(totalsByMode.digital)}</p>
            </div>
          </div>
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {groupedRows.length === 0 ? (
            <div className="rounded-[34px] border border-slate-200 bg-white p-16 text-center text-2xl font-black uppercase italic text-slate-300 shadow-[0_18px_40px_rgba(15,23,42,0.05)] xl:col-span-2">
              No Grouped Records Found
            </div>
          ) : (
            groupedRows.map((group) => (
              <article key={group.orderNumber} className="rounded-[30px] border border-slate-200 bg-white p-6 shadow-[0_18px_40px_rgba(15,23,42,0.05)]">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">Order No</p>
                    <p className="mt-1 text-2xl font-black italic text-blue-600">{group.orderNumber}</p>
                    <p className="mt-3 text-lg font-black italic uppercase text-slate-950">{group.customerName}</p>
                    <p className="text-sm font-bold text-slate-500">{formatPhoneDisplay(group.customerPhone) || group.customerPhone}</p>
                  </div>
                  <div className="text-right">
                    <span className={`inline-flex rounded-xl border px-3 py-2 text-xs font-black ${getTypeBadgeClasses(group.productType)}`}>
                      {group.productType}
                    </span>
                    <p className="mt-3 text-xs font-black uppercase tracking-[0.16em] text-slate-400">{group.txnCount} Txn</p>
                  </div>
                </div>

                <div className="mt-5 grid grid-cols-3 gap-3">
                  <div className="rounded-2xl bg-slate-50 px-4 py-3">
                    <p className="text-[10px] font-black uppercase tracking-[0.16em] text-slate-400">Advance</p>
                    <p className="mt-2 text-lg font-black italic text-slate-950">{formatCurrency(group.advanceTotal)}</p>
                  </div>
                  <div className="rounded-2xl bg-slate-50 px-4 py-3">
                    <p className="text-[10px] font-black uppercase tracking-[0.16em] text-slate-400">Balance</p>
                    <p className="mt-2 text-lg font-black italic text-slate-950">{formatCurrency(group.balanceTotal)}</p>
                  </div>
                  <div className="rounded-2xl bg-slate-900 px-4 py-3">
                    <p className="text-[10px] font-black uppercase tracking-[0.16em] text-slate-300">Total</p>
                    <p className="mt-2 text-lg font-black italic text-white">{formatCurrency(group.totalReceived)}</p>
                  </div>
                </div>

                <div className="mt-5 flex items-center justify-between gap-4 text-sm font-bold text-slate-500">
                  <p>Staff: {group.staffName}</p>
                  <p>Last payment: {formatDateTime(group.latestTimestamp)}</p>
                </div>
              </article>
            ))
          )}
        </section>
      )}

      {previewOrder && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-3xl overflow-hidden rounded-[34px] border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-5">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-400">Transaction Preview</p>
                <h3 className="mt-2 text-2xl font-black uppercase italic text-slate-950">{previewOrder.orderNumber}</h3>
              </div>
              <button
                onClick={() => setPreviewOrder(null)}
                className="rounded-2xl border border-slate-200 p-2.5 text-slate-500 transition-all hover:border-slate-300 hover:text-slate-900"
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="grid gap-5 p-6 md:grid-cols-2">
              <div className="rounded-[28px] bg-slate-50 p-5">
                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">Customer</p>
                <p className="mt-2 text-xl font-black italic uppercase text-slate-950">{previewOrder.customerName}</p>
                <p className="mt-1 text-sm font-bold text-slate-500">{formatPhoneDisplay(previewOrder.customerPhone) || previewOrder.customerPhone}</p>
                <p className="mt-4 text-sm font-bold text-slate-500">Handled by {previewOrder.createdBy || "Admin User"}</p>
                <p className="mt-2 text-sm font-bold text-slate-500">Status: {previewOrder.status}</p>
              </div>

              <div className="rounded-[28px] bg-slate-50 p-5">
                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">Billing</p>
                <div className="mt-3 space-y-2 text-sm font-bold text-slate-600">
                  {getGstBreakdownForItems(previewOrder.items || [], previewOrder.billing?.discount || 0).map((entry) => (
                    <React.Fragment key={`txn-gst-${entry.gstRate}`}>
                      <div className="flex items-center justify-between">
                        <span>CGST ({entry.cgstRate}%)</span>
                        <span className="font-black italic text-slate-950">{formatCurrency(entry.cgstAmount)}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>SGST ({entry.sgstRate}%)</span>
                        <span className="font-black italic text-slate-950">{formatCurrency(entry.sgstAmount)}</span>
                      </div>
                    </React.Fragment>
                  ))}
                  <div className="flex items-center justify-between">
                    <span>Total</span>
                    <span className="font-black italic text-slate-950">{formatCurrency(previewOrder.billing?.total || 0)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Advance</span>
                    <span className="font-black italic text-slate-950">{formatCurrency(previewOrder.billing?.advance || 0)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Balance</span>
                    <span className="font-black italic text-slate-950">{formatCurrency(previewOrder.billing?.balance || 0)}</span>
                  </div>
                </div>
              </div>

              <div className="rounded-[28px] border border-slate-100 p-5 md:col-span-2">
                <div className="flex items-center justify-between gap-4">
                  <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">Order Items</p>
                  <button
                    onClick={() => handlePrintOrder(previewOrder)}
                    className="rounded-2xl bg-slate-900 px-4 py-2.5 text-xs font-black uppercase italic text-white transition-all hover:bg-[#1e3a8a]"
                  >
                    Print Receipt
                  </button>
                </div>
                <div className="mt-4 space-y-3">
                  {(previewOrder.items || []).map((item, index) => (
                    <div key={`${item.productId}-${index}`} className="flex items-center justify-between rounded-2xl bg-slate-50 px-4 py-3">
                      <div>
                        <p className="font-black italic text-slate-950">{item.productName}</p>
                        <p className="text-xs font-bold uppercase tracking-[0.12em] text-slate-400">{item.type}</p>
                      </div>
                      <p className="font-black italic text-slate-950">{formatCurrency((item.price || 0) * (item.quantity || 1))}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {isAdminUser && transferOrder && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-xl rounded-[28px] border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-400">Admin Transfer</p>
                <h3 className="mt-2 text-xl font-black uppercase italic text-slate-950">{transferOrder.orderNumber}</h3>
                <p className="mt-2 text-sm font-bold text-slate-500">Current owner: {transferOrder.createdBy || "Unknown"}</p>
              </div>
              <button
                onClick={() => setTransferOrder(null)}
                className="rounded-2xl border border-slate-200 p-2.5 text-slate-500 transition-all hover:border-slate-300 hover:text-slate-900"
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="mt-5">
              <label className="mb-2 block text-[10px] font-black uppercase tracking-[0.14em] text-slate-500">
                Transfer To Staff ID
              </label>
              <select
                value={transferToStaffId}
                onChange={(e) => setTransferToStaffId(e.target.value)}
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-black italic text-slate-900 outline-none focus:border-[#1e3a8a]/30"
              >
                <option value="">Select staff</option>
                {staffDirectory.map((s) => (
                  <option key={s.user_id} value={s.user_id}>
                    {s.name} ({s.user_id})
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                onClick={() => setTransferOrder(null)}
                className="rounded-2xl border border-slate-200 px-4 py-2.5 text-xs font-black uppercase italic text-slate-700"
              >
                Cancel
              </button>
              <button
                onClick={handleTransferOwnership}
                disabled={!transferToStaffId || isTransferringOwnership}
                className="rounded-2xl bg-[#1e3a8a] px-4 py-2.5 text-xs font-black uppercase italic text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isTransferringOwnership ? "Transferring..." : "Confirm Transfer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
