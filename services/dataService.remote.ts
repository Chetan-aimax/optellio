
import { supabase } from "./supabaseClient";
import { 
  InventoryItem, Customer, Order, OrderJob, OrderStatus, Prescription, User, DashboardSummary, StaffDashboardSummary, StaffSummary, Payment, PaymentMode, CommunicationType, UserRole, AuthResponse
} from '../types';

const CACHE_PREFIX = 'optillio-cache-v1';
const CHECKPOINT_PREFIX = 'optillio-checkpoint-v1';
// PostgREST applies a maximum number of rows to each response.  Keep this at
// the service default and explicitly walk every page so historical orders are
// never silently omitted from the Orders screen or its cache.
const ORDERS_PAGE_SIZE = 1_000;
const memoryCache = new Map<string, any>();
const pendingStorageWrites = new Map<string, unknown>();
const inFlightRequests = new Map<string, Promise<unknown>>();
// `null` means not checked yet. Older deployments without the payment RPC
// fall back once and avoid an extra failed network round trip thereafter.
let atomicPaymentRpcAvailable: boolean | null = null;
const ORDER_SELECT_COLUMNS = [
  "id",
  "ordernumber",
  "customerid",
  "customername",
  "customerphone",
  "customerage",
  "storeid",
  "items",
  "prescription",
  "billing",
  "status",
  "createdat",
  "createdby",
  "createdbyuserid",
  "trackingtoken",
  "deliverydate",
  "deliverytime",
  "deliveredat",
  "delivereddate",
  "deliveredtime",
  "jobs",
].join(", ");
const CUSTOMER_SELECT_COLUMNS = [
  "id",
  "name",
  "phone",
  "salutation",
  "dob",
  "age",
  "address",
  "gstin",
  "gstname",
  "gstrequired",
  "createdat",
].join(", ");

const getCacheKey = (scope: string, key: string) => `${CACHE_PREFIX}:${scope}:${key || 'ALL'}`;
const getCheckpointKey = (scope: string, key: string) => `${CHECKPOINT_PREFIX}:${scope}:${key || 'ALL'}`;

const normalizeDigits = (value: string) => String(value || '').replace(/\D/g, '');

const runOnce = <T,>(key: string, loader: () => Promise<T>): Promise<T> => {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const request = loader().finally(() => {
    if (inFlightRequests.get(key) === request) inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, request);
  return request;
};

let storageFlushScheduled = false;

const scheduleStorageFlush = () => {
  if (storageFlushScheduled || typeof localStorage === 'undefined') return;
  storageFlushScheduled = true;

  const flushOne = () => {
    storageFlushScheduled = false;
    const next = pendingStorageWrites.entries().next();
    if (next.done) return;

    const [key, data] = next.value;
    pendingStorageWrites.delete(key);
    try {
      // JSON.stringify/localStorage are synchronous. Run only one queued write
      // in an idle slice so large order histories never block an active form.
      localStorage.setItem(key, JSON.stringify({ updatedAt: Date.now(), data }));
    } catch {
      // Ignore storage quota and private-browsing errors.
    }
    if (pendingStorageWrites.size > 0) scheduleStorageFlush();
  };

  if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
    (window as any).requestIdleCallback(flushOne, { timeout: 1500 });
  } else {
    setTimeout(flushOne, 250);
  }
};

const persistLater = (key: string, data: unknown) => {
  if (typeof localStorage === 'undefined') return;
  pendingStorageWrites.set(key, data);
  scheduleStorageFlush();
};

const readCache = <T,>(scope: string, key: string): T | null => {
  const cacheKey = getCacheKey(scope, key);
  if (memoryCache.has(cacheKey)) return memoryCache.get(cacheKey) as T;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const data = parsed?.data ?? null;
    if (data != null) memoryCache.set(cacheKey, data);
    return data as T;
  } catch {
    return null;
  }
};

const writeCache = <T,>(scope: string, key: string, data: T) => {
  const cacheKey = getCacheKey(scope, key);
  memoryCache.set(cacheKey, data);
  persistLater(cacheKey, data);
};

const readCheckpoint = <T,>(scope: string, key: string): T | null => {
  const checkpointKey = getCheckpointKey(scope, key);
  if (memoryCache.has(checkpointKey)) return memoryCache.get(checkpointKey) as T;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(checkpointKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const data = (parsed?.data ?? null) as T | null;
    if (data != null) memoryCache.set(checkpointKey, data);
    return data;
  } catch {
    return null;
  }
};

const writeCheckpoint = <T,>(scope: string, key: string, data: T) => {
  const checkpointKey = getCheckpointKey(scope, key);
  memoryCache.set(checkpointKey, data);
  persistLater(checkpointKey, data);
};

const syncOrdersCache = (storeId: string, mutate: (orders: Order[]) => Order[]) => {
  const scopes = Array.from(new Set([storeId || "", ""]));
  for (const scope of scopes) {
    const current = readCache<Order[]>("orders", scope) || [];
    const next = mutate(current);
    writeCache("orders", scope, next);
    writeCheckpoint("orders", scope, next);
  }
};

const upsertOrderCache = (order: Order) => {
  syncOrdersCache(order.storeId || "", (orders) => {
    const idx = orders.findIndex((candidate) => candidate.id === order.id);
    if (idx === -1) return [order, ...orders];
    const next = [...orders];
    next[idx] = order;
    return next;
  });
};

const removeOrderCache = (orderId: string, storeId: string) => {
  syncOrdersCache(storeId || "", (orders) => orders.filter((candidate) => candidate.id !== orderId));
};

const mapOrderRow = (o: any): Order => ({
  id: String(o?.id || ""),
  orderNumber: String(o?.ordernumber || ""),
  customerId: String(o?.customerid || ""),
  customerName: String(o?.customername || ""),
  customerPhone: String(o?.customerphone || ""),
  customerAge: o?.customerage ?? "",
  storeId: String(o?.storeid || ""),
  items: Array.isArray(o?.items) ? o.items : [],
  prescription: o?.prescription || {
    pd: "",
    type: "Single Vision",
    notes: "",
    rightEye: { sph: "", cyl: "", axis: "", add: "", prism: "" },
    leftEye: { sph: "", cyl: "", axis: "", add: "", prism: "" },
  },
  billing: o?.billing || {
    subtotal: 0,
    discount: 0,
    total: 0,
    advance: 0,
    balance: 0,
    taxAmount: 0,
    cgstAmount: 0,
    sgstAmount: 0,
    paymentMode: "Cash",
    payments: [],
  },
  status: (o?.status || "CREATED") as OrderStatus,
  createdAt: String(o?.createdat || new Date(0).toISOString()),
  createdBy: String(o?.createdby || ""),
  createdByUserId: String(o?.createdbyuserid || ""),
  trackingToken: String(o?.trackingtoken || ""),
  deliveryDate: o?.deliverydate || "",
  deliveryTime: o?.deliverytime || "",
  deliveredAt: o?.deliveredat || "",
  deliveredDate: o?.delivereddate || "",
  deliveredTime: o?.deliveredtime || "",
  jobs: Array.isArray(o?.jobs) ? o.jobs : [],
});

const mapCustomerRow = (c: any): Customer => ({
  id: c.id,
  name: c.name,
  phone: c.phone,
  salutation: c.salutation,
  gender: c.salutation,
  dob: c.dob,
  age: c.age,
  address: c.address,
  gstin: c.gstin,
  gstName: c.gstname,
  gstRequired: c.gstrequired,
  createdAt: c.createdat,
});

const withCacheFallback = async <T,>(
  scope: string,
  key: string,
  loader: () => Promise<T>,
  fallback: T
): Promise<T> => {
  try {
    const data = await loader();
    writeCache(scope, key, data);
    return data;
  } catch (error) {
    const cached = readCache<T>(scope, key);
    if (cached != null) return cached;
    if (fallback !== undefined) return fallback;
    throw error;
  }
};

export const peekCachedOrders = (storeId: string) => readCache<Order[]>('orders', storeId) || [];
export const peekCheckpointOrders = (storeId: string) => readCheckpoint<Order[]>('orders', storeId) || [];
export const peekCachedInventory = (storeId: string) => readCache<InventoryItem[]>('inventory', storeId) || [];
export const peekCachedCustomers = () => readCache<Customer[]>('customers', 'all') || [];
export const peekCachedTransactionLogs = (storeId: string) => readCache<any[]>('transaction_logs', storeId) || [];
export const peekCachedStaff = (storeId: string) => readCache<User[]>('staff', storeId) || [];

const getPaidFromBilling = (billing: any) => {
  const payments: Payment[] = billing?.payments || [];
  const advancePaymentsTotal = payments
    .filter(p => p.type === 'ADVANCE')
    .reduce((sum, p) => sum + (p.amount ?? 0), 0);
  const nonAdvancePaymentsTotal = payments
    .filter(p => p.type !== 'ADVANCE')
    .reduce((sum, p) => sum + (p.amount ?? 0), 0);
  const advanceField = Number(billing?.advance ?? 0) || 0;
  const effectiveAdvance = advancePaymentsTotal > 0 ? advancePaymentsTotal : advanceField;
  return nonAdvancePaymentsTotal + effectiveAdvance;
};

type TransactionLogEventType = "PAYMENT_ADDED" | "PAYMENT_REMOVED" | "ORDER_CREATED_ADVANCE";

const logTransactionEvent = async (
  eventType: TransactionLogEventType,
  payload: {
    orderId: string;
    orderNumber?: string;
    storeId?: string;
    customerName?: string;
    customerPhone?: string;
    createdBy?: string;
    createdByUserId?: string;
    payment: Partial<Payment> & { amount: number; timestamp: string };
    note?: string;
  }
) => {
  try {
    await supabase.from("transaction_logs").insert([
      {
        id: `TXN-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        orderid: payload.orderId,
        ordernumber: payload.orderNumber || "",
        storeid: payload.storeId || "",
        customername: payload.customerName || "",
        customerphone: payload.customerPhone || "",
        eventtype: eventType,
        amount: payload.payment.amount || 0,
        mode: payload.payment.mode || "Cash",
        type: payload.payment.type || "ADVANCE",
        paymentid: payload.payment.id || "",
        paymenttimestamp: payload.payment.timestamp,
        createdby: payload.createdBy || "",
        createdbyuserid: payload.createdByUserId || "",
        note: payload.note || "",
        createdat: new Date().toISOString(),
      },
    ]);
  } catch (e) {
    console.warn("transaction log write skipped:", e);
  }
};

const syncTransactionLogsForOrder = async (order: Order) => {
  try {
    const { data: existingLogs, error } = await supabase
      .from("transaction_logs")
      .select("id, paymentid, eventtype, amount, mode, type, paymenttimestamp, createdat")
      .eq("orderid", order.id);

    if (error) {
      console.warn("[TXN-SYNC] Existing transaction lookup failed:", error);
      return;
    }

    const logs = Array.isArray(existingLogs) ? existingLogs : [];
    if (logs.length > 0) {
      const { error: updateError } = await supabase
        .from("transaction_logs")
        .update({
          ordernumber: order.orderNumber,
          storeid: order.storeId,
          customername: order.customerName,
          customerphone: order.customerPhone,
          createdby: order.createdBy || "",
          createdbyuserid: order.createdByUserId || "",
        })
        .eq("orderid", order.id);

      if (updateError) {
        console.warn("[TXN-SYNC] Transaction metadata refresh failed:", updateError);
      }
      return;
    }

    const ledger: Payment[] = Array.isArray(order.billing?.payments) ? order.billing.payments : [];
    const advance = Number(order.billing?.advance || 0);
    const hasAdvancePayment = ledger.some((p) => p?.type === "ADVANCE");

    if (advance > 0 && !hasAdvancePayment) {
      await logTransactionEvent("ORDER_CREATED_ADVANCE", {
        orderId: order.id,
        orderNumber: order.orderNumber,
        storeId: order.storeId,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        createdBy: order.createdBy,
        createdByUserId: order.createdByUserId,
        payment: {
          id: `ADV-${order.id}`,
          amount: advance,
          mode: (order.billing?.paymentMode as PaymentMode) || "Cash",
          type: "ADVANCE",
          timestamp: order.createdAt,
        },
        note: "Backfilled opening advance after order edit.",
      });
    }

    for (const payment of ledger) {
      await logTransactionEvent("PAYMENT_ADDED", {
        orderId: order.id,
        orderNumber: order.orderNumber,
        storeId: order.storeId,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        createdBy: order.createdBy,
        createdByUserId: order.createdByUserId,
        payment: {
          ...payment,
          amount: Number(payment.amount || 0),
          timestamp: payment.timestamp || order.createdAt,
        },
        note: "Backfilled payment after order edit.",
      });
    }
  } catch (e) {
    console.warn("[TXN-SYNC] Transaction ledger sync skipped:", e);
  }
};

export async function login(phone: string, orderRef?: string): Promise<AuthResponse> {
  try {
    const normalizedPhone = normalizeDigits(phone).slice(-10);
    const loginTimeout = AbortSignal.timeout(8000);

    // Customer verification does not need a staff lookup. Keeping this branch
    // separate avoids an unnecessary network request on the public login flow.
    if (orderRef) {
      const normalizedRef = normalizeDigits(orderRef);

      if (normalizedPhone.length < 10 || normalizedRef.length < 1) {
        return { success: false, message: 'Invalid Order ID reference. Please check your receipt.' };
      }

      const { data: candidateOrders, error: candidateError } = await supabase
        .from("orders")
        .select("*")
        .like("ordernumber", `%${normalizedRef}`)
        .order("createdat", { ascending: false })
        .limit(50)
        .abortSignal(loginTimeout);

      if (candidateError) return { success: false, message: "Security verification failed." };

      const matched = (candidateOrders || []).find((o: any) => {
        const rowPhone = normalizeDigits(o.customerphone).slice(-10);
        const rowOrderNumber = normalizeDigits(o.ordernumber);
        return rowPhone === normalizedPhone && rowOrderNumber.endsWith(normalizedRef);
      });

      if (!matched) {
        return { success: false, message: 'Invalid Order ID reference. Please check your receipt.' };
      }

      const order: Order = {
        id: matched.id,
        orderNumber: matched.ordernumber,
        customerId: matched.customerid,
        customerName: matched.customername,
        customerPhone: matched.customerphone,
        customerAge: matched.customerage,
        storeId: matched.storeid,
        items: matched.items,
        prescription: matched.prescription,
        billing: matched.billing,
        status: matched.status,
        createdAt: matched.createdat,
        createdBy: matched.createdby,
        createdByUserId: matched.createdbyuserid,
        trackingToken: matched.trackingtoken,
        deliveryDate: matched.deliverydate,
        deliveryTime: matched.deliverytime
      };

      return {
        success: true,
        user: {
          user_id: matched.customerid || `CP-${normalizedPhone}`,
          store_id: 'CUSTOMER_PORTAL',
          name: matched.customername || 'Customer',
          phone: matched.customerphone || phone,
          role: UserRole.STAFF,
          active: true,
          created_at: matched.createdat || new Date().toISOString()
        },
        order
      };
    }

    // Staff/admin login uses one normalized partial match so legacy phone
    // formats (10 digits, 91..., or +91...) all work without a retry query.
    const { data: userData, error: userError } = await supabase
      .from("users")
      .select("user_id, store_id, name, phone, role, active, created_at")
      .ilike("phone", `%${normalizedPhone}%`)
      .eq("active", true)
      .limit(5)
      .abortSignal(loginTimeout);

    if (userError) return { success: false, message: userError.message };

    const matchedUser = (userData || []).find((u: any) => normalizeDigits(u.phone).slice(-10) === normalizedPhone) || null;

    if (matchedUser) {
      return {
        success: true,
        user: {
          user_id: matchedUser.user_id,
          store_id: matchedUser.store_id,
          name: matchedUser.name,
          phone: matchedUser.phone,
          role: matchedUser.role as UserRole,
          active: matchedUser.active,
          created_at: matchedUser.created_at,
          store_name: 'OPTILLIO Branch'
        }
      };
    }

    return { success: false, message: 'Identity not recognized in the cloud database.' };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError' || err?.code === '20';
    return {
      success: false,
      message: isTimeout
        ? 'Cloud database timed out. Please check the connection and try again.'
        : 'Cloud connection error. Please check the connection and try again.'
    };
  }
}

export async function getInventory(storeId: string): Promise<InventoryItem[]> {
  return withCacheFallback("inventory", storeId, async () => getInventoryLive(storeId), []);
}

export async function getInventoryLive(storeId: string): Promise<InventoryItem[]> {
  return runOnce(`inventory:${storeId}`, async () => {
    const { data, error } = await supabase.from("inventory").select("*").eq("storeid", storeId).neq("status", "DELETED").order("createdat", { ascending: false });
    if (error) throw error;
    const rows = (data ?? []).map((i: any) => ({
      id: i.id, skuCode: i.skucode, productName: i.productname, brand: i.brand,
      modelNo: i.modelno, colourCode: i.colourcode, category: i.category,
      barcodeValue: i.barcodevalue, costPrice: Number(i.costprice), sellingPrice: Number(i.sellingprice),
      reportDetails: i.reportdetails && typeof i.reportdetails === 'object' ? i.reportdetails : {},
      storeId: i.storeid, status: i.status, createdAt: i.createdat, updatedAt: i.updatedat,
      barcodePrintedAt: i.barcodeprintedat || '', createdBy: i.createdby
    }));
    writeCache("inventory", storeId, rows);
    return rows;
  });
}

export async function addInventoryItem(storeId: string, data: any, creatorId: string): Promise<InventoryItem> {
  const newItem = {
    id: `I-${Math.random().toString(36).substring(7).toUpperCase()}`,
    skucode: `SKU-${Math.random().toString(36).substring(7).toUpperCase()}`,
    productname: data.productName, brand: data.brand, modelno: data.modelNo,
    colourcode: data.colourCode, category: data.category,
    barcodevalue: data.barcodeValue || `OPTILLIO-${Math.random().toString(36).substring(7).toUpperCase()}`,
    costprice: data.costPrice, sellingprice: data.sellingPrice,
    ...(data.reportDetails ? { reportdetails: data.reportDetails } : {}),
    storeid: storeId, status: 'AVAILABLE', createdat: new Date().toISOString(), createdby: creatorId
  };
  const { error } = await supabase.from("inventory").insert([newItem]);
  if (error) throw error;
  return { ...data, ...newItem, skuCode: newItem.skucode, productName: newItem.productname,
    modelNo: newItem.modelno, colourCode: newItem.colourcode, barcodeValue: newItem.barcodevalue,
    costPrice: newItem.costprice, sellingPrice: newItem.sellingprice, storeId: newItem.storeid,
    createdAt: newItem.createdat, status: newItem.status as any };
}

export async function addInventoryItems(storeId: string, entries: any[], creatorId: string): Promise<InventoryItem[]> {
  if (!entries.length) return [];
  const createdAt = new Date().toISOString();
  const rows = entries.map((data) => ({
    id: `I-${Math.random().toString(36).substring(2, 10).toUpperCase()}`,
    skucode: `SKU-${Math.random().toString(36).substring(2, 10).toUpperCase()}`,
    productname: data.productName,
    brand: data.brand,
    modelno: data.modelNo || '',
    colourcode: data.colourCode || '',
    category: data.category,
    barcodevalue: data.barcodeValue || `OPTILLIO-${Math.random().toString(36).substring(2, 10).toUpperCase()}`,
    costprice: Number(data.costPrice) || 0,
    sellingprice: Number(data.sellingPrice) || 0,
    ...(data.reportDetails ? { reportdetails: data.reportDetails } : {}),
    storeid: storeId,
    status: 'AVAILABLE',
    createdat: createdAt,
    createdby: creatorId
  }));
  const { error } = await supabase.from("inventory").insert(rows);
  if (error) throw error;
  return rows.map((row) => ({
    id: row.id,
    skuCode: row.skucode,
    productName: row.productname,
    brand: row.brand,
    modelNo: row.modelno,
    colourCode: row.colourcode,
    category: row.category as InventoryItem['category'],
    barcodeValue: row.barcodevalue,
    costPrice: row.costprice,
    sellingPrice: row.sellingprice,
    reportDetails: row.reportdetails || {},
    storeId: row.storeid,
    status: row.status as InventoryItem['status'],
    createdAt: row.createdat,
    createdBy: row.createdby
  }));
}

export async function updateInventoryItem(id: string, data: any): Promise<{ success: boolean; message?: string }> {
  const { error } = await supabase.from("inventory").update({
    productname: data.productName,
    brand: data.brand,
    modelno: data.modelNo,
    colourcode: data.colourCode,
    category: data.category,
    costprice: data.costPrice,
    sellingprice: data.sellingPrice,
    ...(data.reportDetails ? { reportdetails: data.reportDetails } : {}),
    updatedat: new Date().toISOString()
  }).eq("id", id);
  if (error) return { success: false, message: error.message };
  return { success: true };
}

export async function deleteInventoryItem(id: string): Promise<{ success: boolean; message?: string }> {
  // Keep the database record for audit and order-history references while
  // removing it from every active inventory query.
  const { error } = await supabase
    .from("inventory")
    .update({ status: 'DELETED', updatedat: new Date().toISOString() })
    .eq("id", id);
  if (error) return { success: false, message: error.message };
  return { success: true };
}

export async function markBarcodeLabelsPrinted(ids: string[]): Promise<InventoryItem[]> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (!uniqueIds.length) return [];
  const printedAt = new Date().toISOString();
  const { data, error } = await supabase
    .from("inventory")
    .update({ barcodeprintedat: printedAt, updatedat: printedAt })
    .in("id", uniqueIds)
    .select("*");
  if (error) throw error;
  const updated = (data || []).map((item: any) => ({
    id: item.id, skuCode: item.skucode, productName: item.productname, brand: item.brand,
    modelNo: item.modelno, colourCode: item.colourcode, category: item.category,
    barcodeValue: item.barcodevalue, costPrice: Number(item.costprice), sellingPrice: Number(item.sellingprice),
    reportDetails: item.reportdetails && typeof item.reportdetails === 'object' ? item.reportdetails : {},
    storeId: item.storeid, status: item.status, createdAt: item.createdat, updatedAt: item.updatedat,
    barcodePrintedAt: item.barcodeprintedat || printedAt, createdBy: item.createdby,
  }));
  return updated;
}

export async function getOrders(storeId: string): Promise<Order[]> {
  try {
    const live = await getOrdersLive(storeId);
    return live;
  } catch (error) {
    const cached = readCache<Order[]>("orders", storeId);
    if (cached != null && cached.length > 0) return cached;
    const checkpoint = readCheckpoint<Order[]>("orders", storeId);
    if (checkpoint != null && checkpoint.length > 0) return checkpoint;
    // Global checkpoint fallback helps admins survive scope regressions.
    const globalCheckpoint = readCheckpoint<Order[]>("orders", "");
    if (globalCheckpoint != null && globalCheckpoint.length > 0) return globalCheckpoint;
    console.error("[OPTILLIO][Orders] live+cache+checkpoint failed", error);
    return [];
  }
}

export async function getOrdersLive(storeId: string): Promise<Order[]> {
  return runOnce(`orders:${storeId}`, async () => {
    const allRows: any[] = [];

    for (let offset = 0; ; offset += ORDERS_PAGE_SIZE) {
      let query = supabase
        .from("orders")
        // Avoid transferring compatibility and unused columns with every
        // historical refresh; order JSON is already the dominant payload.
        .select(ORDER_SELECT_COLUMNS)
        // The secondary key makes the page boundary deterministic when orders
        // share the same creation timestamp.
        .order("createdat", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + ORDERS_PAGE_SIZE - 1);
      if (storeId && storeId !== 'CUSTOMER_PORTAL') query = query.eq("storeid", storeId);

      const { data, error } = await query;
      if (error) throw error;

      const page = data ?? [];
      allRows.push(...page);
      if (page.length < ORDERS_PAGE_SIZE) break;
    }

    const rows = allRows.map(mapOrderRow);
    writeCache("orders", storeId, rows);
    if (rows.length > 0) {
      // Keep a durable checkpoint of last known-good business-critical data.
      writeCheckpoint("orders", storeId, rows.slice(0, 1500));
    }
    return rows;
  });
}

export async function backfillDeliveredInvoiceNumbers(storeId: string): Promise<{ updated: number; scanned: number }> {
  // Kept as a compatibility no-op for older admin screens.  Invoice numbers
  // are legal records and must never be recalculated or reassigned.
  const orders = await getOrdersLive(storeId || "");
  return { updated: 0, scanned: orders.length };
}

export async function getTransactionLogs(storeId: string): Promise<any[]> {
  return withCacheFallback("transaction_logs", storeId, async () => getTransactionLogsLive(storeId), []);
}

export async function getTransactionLogsLive(storeId: string): Promise<any[]> {
  return runOnce(`transaction-logs:${storeId}`, async () => {
    let query = supabase.from("transaction_logs").select("*").order("createdat", { ascending: false });
    if (storeId && storeId !== "CUSTOMER_PORTAL") query = query.eq("storeid", storeId);
    const { data, error } = await query;
    if (error) {
      const code = (error as any)?.code;
      // 42P01: missing table in Postgres
      // PGRST205: table missing in PostgREST schema cache / not exposed yet
      if (code === "42P01" || code === "PGRST205") return [];
      throw error;
    }
    const rows = data ?? [];
    writeCache("transaction_logs", storeId, rows);
    return rows;
  });
}

const paymentKey = (orderId: string, payment: Partial<Payment>, index: number) =>
  `${orderId}::${payment.id || "NOID"}::${payment.type || "ADVANCE"}::${payment.mode || "Cash"}::${payment.amount || 0}::${payment.timestamp || ""}::${index}`;

const txIdFromKey = (key: string) => {
  let h = 0;
  for (let i = 0; i < key.length; i += 1) {
    h = (h << 5) - h + key.charCodeAt(i);
    h |= 0;
  }
  return `TXN-${Math.abs(h)}`;
};

export async function backfillTransactionLogsFromOrders(storeId: string): Promise<{ inserted: number; scanned: number }> {
  const orders = await getOrders(storeId);
  const rows: any[] = [];

  for (const order of orders) {
    const ledger: Payment[] = Array.isArray(order.billing?.payments) ? order.billing.payments : [];
    const hasAdvancePayment = ledger.some((p) => p?.type === "ADVANCE");
    const advance = Number(order.billing?.advance || 0);

    if (advance > 0 && !hasAdvancePayment) {
      const key = paymentKey(order.id, { id: `ADV-${order.id}`, type: "ADVANCE", mode: (order.billing?.paymentMode as any) || "Cash", amount: advance, timestamp: order.createdAt }, 0);
      rows.push({
        id: txIdFromKey(key),
        orderid: order.id,
        ordernumber: order.orderNumber,
        storeid: order.storeId,
        customername: order.customerName,
        customerphone: order.customerPhone,
        eventtype: "ORDER_CREATED_ADVANCE",
        amount: advance,
        mode: (order.billing?.paymentMode as any) || "Cash",
        type: "ADVANCE",
        paymentid: `ADV-${order.id}`,
        paymenttimestamp: order.createdAt,
        createdby: order.createdBy || "",
        createdbyuserid: order.createdByUserId || "",
        note: "Backfilled opening advance from legacy order.",
        createdat: order.createdAt || new Date().toISOString(),
      });
    }

    ledger.forEach((p, idx) => {
      const key = paymentKey(order.id, p, idx + 1);
      rows.push({
        id: txIdFromKey(key),
        orderid: order.id,
        ordernumber: order.orderNumber,
        storeid: order.storeId,
        customername: order.customerName,
        customerphone: order.customerPhone,
        eventtype: "PAYMENT_ADDED",
        amount: Number(p.amount || 0),
        mode: p.mode || "Cash",
        type: p.type || "ADVANCE",
        paymentid: p.id || "",
        paymenttimestamp: p.timestamp || order.createdAt,
        createdby: order.createdBy || "",
        createdbyuserid: order.createdByUserId || "",
        note: "Backfilled payment from order billing ledger.",
        createdat: p.timestamp || order.createdAt || new Date().toISOString(),
      });
    });
  }

  if (rows.length === 0) return { inserted: 0, scanned: 0 };

  const { data, error } = await supabase
    .from("transaction_logs")
    .upsert(rows, { onConflict: "id" })
    .select("id");

  if (error) throw error;
  return { inserted: data?.length || 0, scanned: rows.length };
}

export async function createOrder(storeId: string, user: User, data: any): Promise<Order> {
  const orderId = `ORD-${Math.random().toString(36).substring(7).toUpperCase()}`;
  const createdAt = new Date().toISOString();

  const placeOrderWithDbSequence = async () => {
    // An invoice is a legal record and is allocated only by
    // update_order_status_tx when the order is delivered.  Never accept an
    // invoice number supplied by a form, cache, or stale client.
    const { billNumber: _billNumber, billGenerated: _billGenerated, billDate: _billDate, ...newOrderBilling } = data.billing || {};
    const fullOrder = {
      ...data,
      billing: newOrderBilling,
      id: orderId,
      orderNumber: '',
      storeId,
      status: 'CREATED',
      createdAt,
      createdBy: user.name,
      createdByUserId: user.user_id,
      trackingToken: '',
      // The database creates job codes only after it has atomically allocated
      // the permanent parent order number.  This flag means historical orders
      // are never backfilled or altered.
      jobTrackingEnabled: true,
    };
    const { data: inserted, error } = await supabase.rpc("place_order_tx", { p_order: fullOrder });
    if (error) throw error;
    const raw = Array.isArray(inserted) ? inserted[0] : inserted;
    if (!raw) throw new Error('Order insert returned no data.');
    const createdOrder = mapOrderRow(raw);
    return createdOrder;
  };

  // Number allocation is database-owned. Never fall back to a client-side
  // MAX()+1 calculation: it can race and can reuse a number after deletion.
  const createdOrder = await placeOrderWithDbSequence();

  upsertOrderCache(createdOrder);

  const openingAdvance = Number(createdOrder?.billing?.advance || 0);
  if (openingAdvance > 0) {
    await logTransactionEvent("ORDER_CREATED_ADVANCE", {
      orderId: createdOrder.id,
      orderNumber: createdOrder.orderNumber,
      storeId: createdOrder.storeId,
      customerName: createdOrder.customerName,
      customerPhone: createdOrder.customerPhone,
      createdBy: createdOrder.createdBy,
      createdByUserId: createdOrder.createdByUserId,
      payment: {
        id: `ADV-${createdOrder.id}`,
        amount: openingAdvance,
        mode: (createdOrder?.billing?.paymentMode as PaymentMode) || "Cash",
        type: "ADVANCE",
        timestamp: createdOrder.createdAt,
      },
      note: "Auto-captured opening advance at order creation.",
    });
  }
  return createdOrder;
}

export async function updateOrder(id: string, data: Partial<Order>): Promise<Order | undefined> {
  const payload: any = {};
  if (data.customerId !== undefined) {
    payload.customerid = data.customerId;
    payload.customerId = data.customerId;
  }
  if (data.customerName !== undefined) {
    payload.customername = data.customerName;
    payload.customerName = data.customerName;
  }
  if (data.customerPhone !== undefined) {
    // Keep both legacy DB columns in sync in the same UPDATE. The compatibility
    // trigger otherwise copies the old camelCase value over a new snake_case
    // value before the row is saved.
    payload.customerphone = data.customerPhone;
    payload.customerPhone = data.customerPhone;
  }
  if (data.customerAge !== undefined) {
    payload.customerage = data.customerAge;
    payload.customerAge = data.customerAge;
  }
  if (data.items !== undefined) payload.items = data.items;
  if (data.prescription !== undefined) payload.prescription = data.prescription;
  if (data.billing !== undefined) {
    const { data: currentBillingRow, error: currentBillingError } = await supabase
      .from("orders")
      .select("billing")
      .eq("id", id)
      .maybeSingle();
    if (currentBillingError) throw currentBillingError;

    const currentBilling = currentBillingRow?.billing || {};
    const currentPayments: Payment[] = Array.isArray(currentBilling.payments) ? currentBilling.payments : [];
    const incomingPayments: Payment[] = Array.isArray(data.billing.payments) ? data.billing.payments : [];
    let logPayments: Payment[] = [];
    if (incomingPayments.length === 0 && currentPayments.length === 0) {
      const { data: currentLogRows, error: currentLogError } = await supabase
        .from("transaction_logs")
        .select("id, eventtype, amount, mode, type, paymentid, paymenttimestamp, createdat")
        .eq("orderid", id);
      if (currentLogError && !["42P01", "PGRST205"].includes((currentLogError as any)?.code)) throw currentLogError;

      const removedPaymentIds = new Set(
        (currentLogRows || [])
          .filter((row: any) => String(row.eventtype || "") === "PAYMENT_REMOVED")
          .map((row: any) => String(row.paymentid || ""))
          .filter(Boolean)
      );
      const seenLogPayments = new Set<string>();
      logPayments = (currentLogRows || [])
        .filter((row: any) => ["PAYMENT_ADDED", "ORDER_CREATED_ADVANCE"].includes(String(row.eventtype || "")))
        .filter((row: any) => !removedPaymentIds.has(String(row.paymentid || "")))
        .map((row: any) => ({
          id: String(row.paymentid || row.id || `PAY-${row.createdat || Date.now()}`),
          amount: Number(row.amount || 0),
          mode: (row.mode || "Cash") as PaymentMode,
          type: (row.type || "ADVANCE") as Payment["type"],
          timestamp: String(row.paymenttimestamp || row.createdat || new Date().toISOString()),
        }))
        .filter((payment) => {
          if (payment.amount <= 0) return false;
          const key = `${payment.id}::${payment.amount}::${payment.mode}::${payment.type}::${payment.timestamp}`;
          if (seenLogPayments.has(key)) return false;
          seenLogPayments.add(key);
          return true;
        });
    }

    const preservedPayments = [incomingPayments, currentPayments, logPayments]
      .sort((a, b) => b.length - a.length)[0];
    const totalPaid = getPaidFromBilling({ ...data.billing, payments: preservedPayments });
    const nextBalance = Math.max(0, Number(data.billing.total ?? currentBilling.total ?? 0) - totalPaid);

    const { billNumber: _billNumber, billGenerated: _billGenerated, billDate: _billDate, ...editableBilling } = data.billing;
    payload.billing = {
      ...currentBilling,
      ...editableBilling,
      payments: preservedPayments,
      balance: nextBalance,
    };
  }
  if (data.deliveryDate !== undefined) {
    payload.deliverydate = data.deliveryDate;
    payload.deliveryDate = data.deliveryDate;
  }
  if (data.deliveryTime !== undefined) {
    payload.deliverytime = data.deliveryTime;
    payload.deliveryTime = data.deliveryTime;
  }
  if (data.deliveredAt !== undefined) payload.deliveredat = data.deliveredAt;
  if (data.deliveredDate !== undefined) payload.delivereddate = data.deliveredDate;
  if (data.deliveredTime !== undefined) payload.deliveredtime = data.deliveredTime;

  let updated: any = null;
  {
    const primary = await supabase.from("orders").update(payload).eq("id", id).select("*").single();
    if (!primary.error) {
      updated = primary.data;
    } else if ((primary.error as any)?.code === "42703") {
      // Older DB schemas may not have delivered* columns yet.
      const fallbackPayload = { ...payload };
      delete fallbackPayload.deliveredat;
      delete fallbackPayload.delivereddate;
      delete fallbackPayload.deliveredtime;
      const fallback = await supabase.from("orders").update(fallbackPayload).eq("id", id).select("*").single();
      if (fallback.error) throw fallback.error;
      updated = fallback.data;
    } else {
      throw primary.error;
    }
  }
  if (!updated) return undefined;
  const mapped = mapOrderRow(updated);
  upsertOrderCache(mapped);

  // The order is already committed at this point.  Ledger maintenance,
  // invoice resequencing, and a cache refresh can take noticeably longer on
  // stores with a large history, so they must not keep the edit dialog in its
  // "Syncing..." state. They update the cache when complete instead.
  void (async () => {
    try {
      await syncTransactionLogsForOrder(mapped);
      const { data: refreshed, error: refreshError } = await supabase
        .from("orders")
        .select(ORDER_SELECT_COLUMNS)
        .eq("id", id)
        .single();
      if (refreshError) {
        console.warn("[ORDER-UPDATE] Background refresh skipped:", refreshError);
        return;
      }
      if (refreshed) upsertOrderCache(mapOrderRow(refreshed));
    } catch (error) {
      console.warn("[ORDER-UPDATE] Background maintenance skipped:", error);
    }
  })();

  return mapped;
}

export async function transferOrderOwnership(
  orderId: string,
  newOwnerUserId: string,
  newOwnerName: string
): Promise<Order | undefined> {
  const safeOwnerId = String(newOwnerUserId || "").trim();
  const safeOwnerName = String(newOwnerName || "").trim();
  if (!safeOwnerId || !safeOwnerName) {
    throw new Error("A valid staff ID and staff name are required for ownership transfer.");
  }

  const { data: updated, error } = await supabase
    .from("orders")
    .update({ createdbyuserid: safeOwnerId, createdby: safeOwnerName })
    .eq("id", orderId)
    .select(ORDER_SELECT_COLUMNS)
    .single();
  if (error) throw error;

  // Keep ledger owner metadata aligned with the order's new owner.
  const { error: logError } = await supabase
    .from("transaction_logs")
    .update({ createdbyuserid: safeOwnerId, createdby: safeOwnerName })
    .eq("orderid", orderId);
  if (logError) {
    console.warn("[TRANSFER-OWNERSHIP] Transaction log owner sync failed:", logError);
  }

  const mapped = mapOrderRow(updated);
  upsertOrderCache(mapped);
  return mapped;
}

export async function addPayment(orderId: string, payment: Omit<Payment, 'id' | 'timestamp'>): Promise<Order | undefined> {
  const newPay: Payment = {
    ...payment,
    id: `PAY-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    timestamp: new Date().toISOString(),
  };

  // Newer databases serialize the read/append/log sequence in one
  // transaction. This stops a status update or a second terminal from
  // overwriting a payment that was just added.
  if (atomicPaymentRpcAvailable !== false) {
    const atomic = await supabase.rpc("append_order_payment_tx", {
      p_order_id: orderId,
      p_payment_id: newPay.id,
      p_amount: newPay.amount,
      p_mode: newPay.mode,
      p_type: newPay.type,
      p_timestamp: newPay.timestamp,
    });
    if (!atomic.error && atomic.data) {
      atomicPaymentRpcAvailable = true;
      const raw = Array.isArray(atomic.data) ? atomic.data[0] : atomic.data;
      const mapped = mapOrderRow(raw);
      upsertOrderCache(mapped);
      return mapped;
    }
    // A manual ledger entry must not depend on the optional atomic/audit RPC.
    // If it is unavailable or has a server-side configuration problem, retain
    // the original direct order update below so staff can still log a payment.
    // The RPC is retried after the next page load, rather than blocking sales.
    console.warn("[PAYMENT] Atomic payment save failed; using direct ledger save.", atomic.error);
    atomicPaymentRpcAvailable = false;
  }

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, ordernumber, storeid, customername, customerphone, createdby, createdbyuserid, billing")
    .eq("id", orderId)
    .single();
  if (orderError) throw orderError;
  if (!order) return undefined;
  const billing = order.billing || {};
  const existing = Array.isArray(billing.payments) ? billing.payments : [];
  const payments = [...existing, newPay];
  const totalPaid = getPaidFromBilling({ ...billing, payments });
  const balance = Math.max(0, Number(billing.total ?? 0) - totalPaid);
  const { data: updated, error } = await supabase.from("orders").update({ billing: { ...billing, payments, balance, paymentMode: payment.mode || billing.paymentMode || "Cash" } }).eq("id", orderId).select(ORDER_SELECT_COLUMNS).single();
  if (error) throw error;
  // Compatibility path only. The transactional path above records the audit
  // event as part of the same database commit.
  void logTransactionEvent("PAYMENT_ADDED", {
    orderId: order.id,
    orderNumber: order.ordernumber,
    storeId: order.storeid,
    customerName: order.customername,
    customerPhone: order.customerphone,
    createdBy: order.createdby,
    createdByUserId: order.createdbyuserid,
    payment: newPay,
  });
  // FIX: Correct property names to match Order interface and include missing optional fields
  const mapped = mapOrderRow(updated);
  upsertOrderCache(mapped);
  return mapped;
}

export async function updatePayment(
  orderId: string,
  paymentId: string,
  payment: Omit<Payment, 'id' | 'timestamp'>
): Promise<Order | undefined> {
  const { data: order } = await supabase
    .from("orders")
    .select("billing")
    .eq("id", orderId)
    .single();
  if (!order) return undefined;

  const billing = order.billing || {};
  const originalPayments: Payment[] = Array.isArray(billing.payments) ? billing.payments : [];
  const paymentIndex = originalPayments.findIndex((p: Payment) => p.id === paymentId);
  if (paymentIndex === -1) return undefined;

  const originalPayment = originalPayments[paymentIndex];
  const nextPayments = [...originalPayments];
  nextPayments[paymentIndex] = {
    ...originalPayment,
    amount: payment.amount,
    mode: payment.mode,
    type: payment.type,
  };

  const totalPaid = getPaidFromBilling({ ...billing, payments: nextPayments });
  const balance = Math.max(0, Number(billing.total ?? 0) - totalPaid);
  const { data: updated, error } = await supabase
    .from("orders")
    .update({ billing: { ...billing, payments: nextPayments, balance, paymentMode: payment.mode || billing.paymentMode || "Cash" } })
    .eq("id", orderId)
    .select(ORDER_SELECT_COLUMNS)
    .single();
  if (error) throw error;
  const mapped = mapOrderRow(updated);
  upsertOrderCache(mapped);
  return mapped;
}

export async function updatePaymentByMatch(
  orderId: string,
  original: Partial<Payment>,
  next: Omit<Payment, 'id' | 'timestamp'>
): Promise<Order | undefined> {
  const { data: order } = await supabase
    .from("orders")
    .select("billing")
    .eq("id", orderId)
    .single();
  if (!order) return undefined;

  const billing = order.billing || {};
  const payments: Payment[] = Array.isArray(billing.payments) ? billing.payments : [];
  const matchIndex = payments.findIndex((p) => {
    if (original.amount !== undefined && p.amount !== original.amount) return false;
    if (original.mode && p.mode !== original.mode) return false;
    if (original.type && p.type !== original.type) return false;
    if (original.timestamp && p.timestamp !== original.timestamp) return false;
    return true;
  });
  if (matchIndex === -1) return undefined;

  const nextPayments = [...payments];
  nextPayments[matchIndex] = {
    ...nextPayments[matchIndex],
    amount: next.amount,
    mode: next.mode,
    type: next.type,
  };
  const totalPaid = getPaidFromBilling({ ...billing, payments: nextPayments });
  const balance = Math.max(0, Number(billing.total ?? 0) - totalPaid);
  const { data: updated, error } = await supabase
    .from("orders")
    .update({ billing: { ...billing, payments: nextPayments, balance, paymentMode: next.mode || billing.paymentMode || "Cash" } })
    .eq("id", orderId)
    .select(ORDER_SELECT_COLUMNS)
    .single();
  if (error) throw error;
  const mapped = mapOrderRow(updated);
  upsertOrderCache(mapped);
  return mapped;
}

export async function updateOrderStatus(orderId: string, status: OrderStatus): Promise<Order | undefined> {
  const updateWithDbSequence = async () => {
    const { data, error } = await supabase.rpc("update_order_status_tx", {
      p_order_id: orderId,
      p_status: status,
      p_delivered_at: status === "DELIVERED" ? new Date().toISOString() : null,
      p_delivered_date: status === "DELIVERED" ? new Date().toISOString().slice(0, 10) : null,
      p_delivered_time: status === "DELIVERED" ? new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : null
    });
    if (error) throw error;
    const raw = Array.isArray(data) ? data[0] : data;
    return raw ? mapOrderRow(raw) : undefined;
  };

  return await updateWithDbSequence();
}

/** Update exactly one new-format production job.  The database derives the
 * parent order status and allocates the one invoice only when every job is
 * delivered, so concurrent terminals cannot issue an invoice early. */
export async function updateOrderJobStatus(
  orderId: string,
  jobId: string,
  status: OrderStatus
): Promise<Order | undefined> {
  const now = new Date();
  const { data, error } = await supabase.rpc("update_order_job_status_tx", {
    p_order_id: orderId,
    p_job_id: jobId,
    p_status: status,
    p_delivered_at: status === "DELIVERED" ? now.toISOString() : null,
    p_delivered_date: status === "DELIVERED" ? now.toISOString().slice(0, 10) : null,
    p_delivered_time: status === "DELIVERED" ? now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : null,
  });
  if (error) throw error;
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw) return undefined;
  const mapped = mapOrderRow(raw);
  upsertOrderCache(mapped);
  return mapped;
}

export async function deleteOrder(id: string): Promise<{ success: boolean; message?: string }> {
  const { data: existing } = await supabase.from("orders").select("storeid").eq("id", id).maybeSingle();
  const { error } = await supabase.from("orders").delete().eq("id", id);
  if (error) return { success: false, message: error.message };
  removeOrderCache(id, String(existing?.storeid || ""));
  return { success: true };
}

export async function getOrderByNumber(num: string): Promise<Order | undefined> {
  const { data, error } = await supabase.from("orders").select(ORDER_SELECT_COLUMNS).eq("ordernumber", num).maybeSingle();
  if (error || !data) return undefined;
  return mapOrderRow(data);
}

export async function getCustomers(): Promise<Customer[]> {
  return withCacheFallback("customers", "all", async () => getCustomersLive(), []);
}

export async function getCustomersLive(): Promise<Customer[]> {
  return runOnce("customers:all", async () => {
    const { data, error } = await supabase.from("customers").select(CUSTOMER_SELECT_COLUMNS).order("name", { ascending: true });
    if (error) throw error;
    const rows = (data ?? []).map(mapCustomerRow);
    writeCache("customers", "all", rows);
    return rows;
  });
}

export async function createCustomer(data: Partial<Customer>): Promise<Customer> {
  const newCust = {
    id: `C-${Date.now()}`,
    name: data.name || 'Unknown',
    phone: data.phone || '',
    salutation: data.salutation || data.gender,
    dob: data.dob,
    age: data.age,
    address: data.address,
    gstin: data.gstin,
    gstname: data.gstName,
    gstrequired: data.gstRequired,
    createdat: new Date().toISOString()
  };
  const { error } = await supabase.from("customers").insert([newCust]);
  if (error) throw error;
  return {
    id: newCust.id,
    name: newCust.name,
    phone: newCust.phone,
    salutation: newCust.salutation,
    gender: newCust.salutation,
    dob: newCust.dob,
    age: newCust.age,
    address: newCust.address,
    gstin: newCust.gstin,
    gstName: newCust.gstname,
    gstRequired: newCust.gstrequired,
    createdAt: newCust.createdat
  };
}

export async function removePayment(orderId: string, paymentId: string): Promise<Order | undefined> {
  const { data: order } = await supabase
    .from("orders")
    .select("id, ordernumber, storeid, customername, customerphone, createdby, createdbyuserid, billing")
    .eq("id", orderId)
    .single();
  if (!order) return undefined;
  const billing = order.billing || {};
  const originalPayments: Payment[] = Array.isArray(billing.payments) ? billing.payments : [];
  const removed = originalPayments.find((p: Payment) => p.id === paymentId);
  const payments: Payment[] = originalPayments.filter((p: Payment) => p.id !== paymentId);
  const totalPaid = getPaidFromBilling({ ...billing, payments });
  const balance = Math.max(0, Number(billing.total ?? 0) - totalPaid);
  const { data: updated, error } = await supabase
    .from("orders")
    .update({ billing: { ...billing, payments, balance } })
    .eq("id", orderId)
    .select(ORDER_SELECT_COLUMNS)
    .single();
  if (error) throw error;
  if (removed) {
    await logTransactionEvent("PAYMENT_REMOVED", {
      orderId: order.id,
      orderNumber: order.ordernumber,
      storeId: order.storeid,
      customerName: order.customername,
      customerPhone: order.customerphone,
      createdBy: order.createdby,
      createdByUserId: order.createdbyuserid,
      payment: removed,
      note: "Payment removed from order ledger.",
    });
  }
  return mapOrderRow(updated);
}

export async function removePaymentByMatch(orderId: string, payment: Partial<Payment>): Promise<Order | undefined> {
  const { data: order } = await supabase
    .from("orders")
    .select("id, ordernumber, storeid, customername, customerphone, createdby, createdbyuserid, billing")
    .eq("id", orderId)
    .single();
  if (!order) return undefined;
  const billing = order.billing || {};
  const payments: Payment[] = Array.isArray(billing.payments) ? billing.payments : [];
  const matchIndex = payments.findIndex(p => {
    if (payment.amount !== undefined && p.amount !== payment.amount) return false;
    if (payment.mode && p.mode !== payment.mode) return false;
    if (payment.type && p.type !== payment.type) return false;
    if (payment.timestamp && p.timestamp !== payment.timestamp) return false;
    return true;
  });
  if (matchIndex === -1) return undefined;
  const removed = payments[matchIndex];
  const nextPayments = payments.filter((_, idx) => idx != matchIndex);
  const totalPaid = getPaidFromBilling({ ...billing, payments: nextPayments });
  const balance = Math.max(0, Number(billing.total ?? 0) - totalPaid);
  const { data: updated, error } = await supabase
    .from("orders")
    .update({ billing: { ...billing, payments: nextPayments, balance } })
    .eq("id", orderId)
    .select(ORDER_SELECT_COLUMNS)
    .single();
  if (error) throw error;
  if (removed) {
    await logTransactionEvent("PAYMENT_REMOVED", {
      orderId: order.id,
      orderNumber: order.ordernumber,
      storeId: order.storeid,
      customerName: order.customername,
      customerPhone: order.customerphone,
      createdBy: order.createdby,
      createdByUserId: order.createdbyuserid,
      payment: removed,
      note: "Payment removed by matching details.",
    });
  }
  return mapOrderRow(updated);
}

export async function updateCustomer(id: string, data: Partial<Customer>): Promise<{ success: boolean; message?: string }> {
  const payload: any = {};
  if (data.name !== undefined) payload.name = data.name;
  if (data.phone !== undefined) payload.phone = data.phone;
  if (data.salutation !== undefined) payload.salutation = data.salutation;
  if (data.gender !== undefined) payload.salutation = data.gender;
  if (data.dob !== undefined) payload.dob = data.dob;
  if (data.age !== undefined) payload.age = data.age;
  if (data.address !== undefined) payload.address = data.address;
  if (data.gstin !== undefined) payload.gstin = data.gstin;
  if (data.gstName !== undefined) payload.gstname = data.gstName;
  if (data.gstRequired !== undefined) payload.gstrequired = data.gstRequired;

  const { data: updatedCustomer, error } = await supabase
    .from("customers")
    .update(payload)
    .eq("id", id)
    .select("id, phone")
    .maybeSingle();
  if (error) return { success: false, message: error.message };
  if (!updatedCustomer) return { success: false, message: "The linked customer record was not found, so its contact details were not changed." };
  if (data.phone !== undefined && normalizeDigits(updatedCustomer.phone) !== normalizeDigits(data.phone)) {
    return { success: false, message: "The saved contact phone did not match the edited number." };
  }

  // Keep the in-memory and persisted customer lookup cache aligned with the
  // database. Otherwise an order edit can appear to save, then a subsequent
  // lookup rehydrates the customer's previous phone number.
  const cachedCustomers = readCache<Customer[]>("customers", "all");
  if (cachedCustomers) {
    const next = cachedCustomers.map(customer => customer.id === id
      ? {
          ...customer,
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.phone !== undefined ? { phone: data.phone } : {}),
          ...(data.salutation !== undefined ? { salutation: data.salutation } : {}),
          ...(data.gender !== undefined ? { gender: data.gender } : {}),
          ...(data.dob !== undefined ? { dob: data.dob } : {}),
          ...(data.age !== undefined ? { age: data.age } : {}),
          ...(data.address !== undefined ? { address: data.address } : {}),
          ...(data.gstin !== undefined ? { gstin: data.gstin } : {}),
          ...(data.gstName !== undefined ? { gstName: data.gstName } : {}),
          ...(data.gstRequired !== undefined ? { gstRequired: data.gstRequired } : {})
        }
      : customer);
    writeCache("customers", "all", next);
  }
  return { success: true };
}

export async function getPrescriptionsByCustomer(id: string): Promise<Prescription[]> {
  return withCacheFallback("prescriptions_by_customer", id, async () => {
    const { data, error } = await supabase.from("prescriptions").select("*").eq("customerid", id).order("date", { ascending: false });
    if (error) throw error;
    return (data ?? []).map((p: any) => ({ id: p.id, customerId: p.customerid, date: p.date, recordedBy: p.recordedby, pd: p.pd, type: p.type, notes: p.notes, rightEye: p.righteye, leftEye: p.lefteye }));
  }, []);
}

export async function getAllPrescriptions(): Promise<Prescription[]> {
  return withCacheFallback("prescriptions_all", "all", async () => {
    const { data, error } = await supabase.from("prescriptions").select("*").order("date", { ascending: false });
    if (error) throw error;
    return (data ?? []).map((p: any) => ({
      id: p.id,
      customerId: p.customerid,
      date: p.date,
      recordedBy: p.recordedby,
      pd: p.pd,
      notes: p.notes,
      type: p.type,
      rightEye: p.righteye,
      leftEye: p.lefteye
    }));
  }, []);
}

export async function savePrescription(data: any): Promise<Prescription> {
  const newRx = { id: `RX-${Date.now()}`, customerid: data.customerId, date: new Date().toISOString(), recordedby: data.recordedBy, pd: data.pd, type: data.type, notes: data.notes, righteye: data.rightEye, lefteye: data.leftEye };
  const { error } = await supabase.from("prescriptions").insert([newRx]);
  if (error) throw error;
  return { id: newRx.id, customerId: newRx.customerid, date: newRx.date, recordedBy: newRx.recordedby, pd: newRx.pd, type: newRx.type, notes: newRx.notes, rightEye: newRx.righteye, leftEye: newRx.lefteye };
}

export async function updatePrescription(id: string, data: Partial<Prescription>): Promise<Prescription> {
  const payload: any = {};
  if (data.recordedBy !== undefined) payload.recordedby = data.recordedBy;
  if (data.pd !== undefined) payload.pd = data.pd;
  if (data.type !== undefined) payload.type = data.type;
  if (data.notes !== undefined) payload.notes = data.notes;
  if (data.rightEye !== undefined) payload.righteye = data.rightEye;
  if (data.leftEye !== undefined) payload.lefteye = data.leftEye;

  const { data: updated, error } = await supabase
    .from("prescriptions")
    .update(payload)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return {
    id: updated.id,
    customerId: updated.customerid,
    date: updated.date,
    recordedBy: updated.recordedby,
    pd: updated.pd,
    type: updated.type,
    notes: updated.notes,
    rightEye: updated.righteye,
    leftEye: updated.lefteye
  };
}

export async function deletePrescription(id: string): Promise<{ success: boolean; message?: string }> {
  const { error } = await supabase.from("prescriptions").delete().eq("id", id);
  if (error) return { success: false, message: error.message };
  return { success: true };
}

export async function deleteCustomer(id: string): Promise<{ success: boolean; message?: string }> {
  const { error: rxError } = await supabase.from("prescriptions").delete().eq("customerid", id);
  if (rxError) return { success: false, message: rxError.message };

  const { error: orderError } = await supabase.from("orders").delete().eq("customerid", id);
  if (orderError) return { success: false, message: orderError.message };

  const { error } = await supabase.from("customers").delete().eq("id", id);
  if (error) return { success: false, message: error.message };
  return { success: true };
}

export async function getCustomerFullHistory(id: string): Promise<{ orders: Order[]; prescriptions: Prescription[] }> {
  const { data: orderRows, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("customerid", id)
    .order("createdat", { ascending: false });
  if (error) throw error;
  const orders = (orderRows ?? []).map(mapOrderRow);
  const filtered = orders.filter(o => o.customerId === id);
  const prescriptions = await getPrescriptionsByCustomer(id);
  return {
    orders: filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    prescriptions: prescriptions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
  };
}

export async function getCustomerFullHistoryByPhone(phone: string): Promise<{ orders: Order[]; prescriptions: Prescription[] }> {
  const normalizeDigits = (value: string) => String(value || '').replace(/\D/g, '');
  const normalizedPhone = normalizeDigits(phone).slice(-10);
  const phoneCandidates = [phone, normalizedPhone];
  if (normalizedPhone.length === 10) {
    phoneCandidates.push(`+91${normalizedPhone}`, `91${normalizedPhone}`);
  }
  const { data: orderRows, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .in("customerphone", Array.from(new Set(phoneCandidates.filter(Boolean))))
    .order("createdat", { ascending: false });
  if (error) throw error;
  const orders = (orderRows ?? []).map(mapOrderRow);

  const phoneOrders = orders
    .filter(o => normalizeDigits(o.customerPhone).slice(-10) === normalizedPhone)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const customerIds = Array.from(new Set(phoneOrders.map(o => o.customerId).filter(Boolean)));
  const rxLists = await Promise.all(customerIds.map(cid => getPrescriptionsByCustomer(cid).catch(() => [])));
  const prescriptions = rxLists
    .flat()
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return { orders: phoneOrders, prescriptions };
}

export async function getStaff(storeId: string): Promise<User[]> {
  return withCacheFallback("staff", storeId, async () => {
    const { data, error } = await supabase.from("users").select("*").eq("store_id", storeId);
    if (error) throw error;
    return (data ?? []).map((u: any) => ({ user_id: u.user_id, store_id: u.store_id, name: u.name, phone: u.phone, role: u.role as UserRole, active: u.active, created_at: u.created_at }));
  }, []);
}

export async function addStaff(storeId: string, name: string, phone: string, role: UserRole): Promise<{ success: boolean; user?: User; message?: string }> {
  const user = { user_id: `U-${Date.now()}`, store_id: storeId, name, phone, role, active: true, created_at: new Date().toISOString() };
  const { error } = await supabase.from("users").insert([user]);
  if (error) return { success: false, message: error.message };
  return { success: true, user: { ...user, role: user.role as UserRole } };
}

export async function updateStaff(id: string, name: string, phone: string, role: UserRole): Promise<{ success: boolean; message?: string }> {
  const { error } = await supabase.from("users").update({ name, phone, role }).eq("user_id", id);
  if (error) return { success: false, message: error.message };
  return { success: true };
}

export async function toggleStaffStatus(id: string, active: boolean): Promise<{ success: boolean; message?: string }> {
  const { error } = await supabase.from("users").update({ active }).eq("user_id", id);
  if (error) return { success: false, message: error.message };
  return { success: true };
}

export async function getDashboardSummary(storeId: string, sharedOrders?: Promise<Order[]>): Promise<DashboardSummary> {
  const [inv, staff, orders] = await Promise.all([
    supabase.from("inventory").select("status").eq("storeid", storeId),
    supabase.from("users").select("user_id").eq("store_id", storeId),
    sharedOrders || getOrders(storeId),
  ]);
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  return {
    totalStaff: staff.data?.length || 0,
    inventoryItems: inv.data?.filter(i => i.status === 'AVAILABLE').length || 0,
    totalInventoryInCatalog: inv.data?.length || 0,
    ordersToday: orders.filter(o => new Date(o.createdAt).getTime() >= todayStart.getTime()).length,
    pendingOrders: orders.filter(o => o.status !== 'DELIVERED').length,
    recentOrders: orders.slice(0, 5),
    lowStockItems: []
  };
}

export async function getStaffDashboardSummary(id: string, storeId: string, sharedOrders?: Promise<Order[]>): Promise<StaffDashboardSummary> {
  const deliveredDateFor = (order: Order) => {
    const stamp = order.deliveredAt || order.deliveredDate || order.billing?.deliveredAt || order.billing?.deliveredDate;
    const parsed = stamp ? new Date(stamp) : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
  };
  const deliveredOrders = (await (sharedOrders || getOrders(storeId))).filter((order) => (
    order.createdByUserId === id &&
    order.status === 'DELIVERED' &&
    !!deliveredDateFor(order)
  ));
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const monthlyBusiness = deliveredOrders
    .filter((o) => {
      const t = deliveredDateFor(o)?.getTime() || 0;
      return Number.isFinite(t) && t >= monthStart && t < monthEnd;
    })
    .reduce((sum, o) => sum + (o.billing?.total || 0), 0);
  return {
    customersServed: new Set(deliveredOrders.map(o => o.customerId)).size,
    totalBusiness: deliveredOrders.reduce((s, o) => s + (o.billing?.total || 0), 0),
    monthlyBusiness,
    itemsSoldLast10Days: [],
    recentOrders: deliveredOrders
      .slice()
      .sort((a, b) => (deliveredDateFor(b)?.getTime() || 0) - (deliveredDateFor(a)?.getTime() || 0))
      .slice(0, 5)
  };
}

export async function getStaffSummary(storeId: string): Promise<StaffSummary> {
  const { data } = await supabase.from("users").select("active").eq("store_id", storeId);
  return { activeStaff: data?.filter(u => u.active).length || 0, inactiveStaff: data?.filter(u => !u.active).length || 0, totalStaff: data?.length || 0 };
}

export async function performInitialSetup(data: any): Promise<{ success: boolean }> { return { success: true }; }
export async function logCommunication(id: string, type: any, status: any, mb: string, mbn: string): Promise<{ success: boolean }> { return { success: true }; }

export const remoteDataService = {
  peekCachedOrders,
  peekCachedInventory,
  peekCachedCustomers,
  peekCachedTransactionLogs,
  peekCachedStaff,
  getTransactionLogs,
  getTransactionLogsLive,
  backfillTransactionLogsFromOrders,
  backfillDeliveredInvoiceNumbers,
  getInventory,
  getInventoryLive,
  addInventoryItem,
  addInventoryItems,
  updateInventoryItem,
  deleteInventoryItem,
  markBarcodeLabelsPrinted,
  getOrders,
  getOrdersLive,
  createOrder,
  updateOrder,
  transferOrderOwnership,
  addPayment,
  updatePayment,
  updatePaymentByMatch,
  removePayment,
  removePaymentByMatch,
  updateOrderStatus,
  updateOrderJobStatus,
  deleteOrder,
  getOrderByNumber,
  getCustomers,
  getCustomersLive,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  getPrescriptionsByCustomer,
  savePrescription,
  updatePrescription,
  deletePrescription,
  getCustomerFullHistory,
  getCustomerFullHistoryByPhone,
  getAllPrescriptions,
  getStaff, addStaff, updateStaff, toggleStaffStatus, login, getStaffSummary, getDashboardSummary, getStaffDashboardSummary,
  performInitialSetup, logCommunication
};
