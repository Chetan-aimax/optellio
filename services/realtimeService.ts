import { supabase } from "./supabaseClient";
import {
  getInventoryLive,
  getOrdersLive,
  getCustomersLive,
  getTransactionLogsLive,
  peekCachedInventory,
  peekCachedOrders,
  peekCachedCustomers,
  peekCachedTransactionLogs,
} from "./dataService.remote";

type Listener = (data: any[]) => void;
type ChangePayload = { eventType?: string; new?: any; old?: any };

type ScopedRealtime<T = any> = {
  channel: any;
  timer: ReturnType<typeof setTimeout> | null;
  listeners: Set<Listener>;
  refresh: () => Promise<void>;
  refreshInFlight: Promise<void> | null;
  refreshRequested: boolean;
  active: boolean;
  data: T[] | null;
  applyChange: (payload: ChangePayload) => boolean;
};

type ScopeOptions<T> = {
  map: Map<string, ScopedRealtime<T>>;
  key: string;
  channelName: string;
  table: string;
  filter?: string;
  load: () => Promise<T[]>;
  cached: () => T[];
  mapRow: (row: any) => T | null;
  sort: (a: T, b: T) => number;
};

const inventoryScopes = new Map<string, ScopedRealtime>();
const ordersScopes = new Map<string, ScopedRealtime>();
const customerScopeKey = "customers:all";
const customerScopes = new Map<string, ScopedRealtime>();
const transactionScopes = new Map<string, ScopedRealtime>();

const scopeKeyForStore = (scope: string, storeId: string) => `${scope}:${storeId || "ALL"}`;

const broadcast = (listeners: Set<Listener>, data: any[]) => {
  listeners.forEach((listener) => {
    try {
      listener(data);
    } catch (error) {
      console.error("Realtime listener callback failed", error);
    }
  });
};

const cleanupScope = <T,>(map: Map<string, ScopedRealtime<T>>, key: string) => {
  const scoped = map.get(key);
  if (!scoped) return;
  if (scoped.timer) clearTimeout(scoped.timer);
  scoped.timer = null;
  scoped.active = false;
  scoped.refreshRequested = false;
  if (scoped.channel) void supabase.removeChannel(scoped.channel);
  map.delete(key);
};

const queueRefresh = <T,>(scoped: ScopedRealtime<T>, delayMs = 0) => {
  if (!scoped.active) return;
  if (scoped.refreshInFlight) {
    scoped.refreshRequested = true;
    return;
  }
  if (scoped.timer) clearTimeout(scoped.timer);
  scoped.timer = setTimeout(() => {
    scoped.timer = null;
    if (!scoped.active) return;
    if (scoped.refreshInFlight) {
      scoped.refreshRequested = true;
      return;
    }
    const task = scoped.refresh();
    scoped.refreshInFlight = task;
    void task.finally(() => {
      scoped.refreshInFlight = null;
      if (scoped.refreshRequested) {
        scoped.refreshRequested = false;
        queueRefresh(scoped, 100);
      }
    });
  }, delayMs);
};

const createScope = <T,>(options: ScopeOptions<T>) => {
  const existing = options.map.get(options.key);
  if (existing) return existing;
  const initialData = options.cached();

  const scoped: ScopedRealtime<T> = {
    channel: null,
    timer: null,
    listeners: new Set(),
    refreshInFlight: null,
    refreshRequested: false,
    active: true,
    // An empty cache is not proof that the remote table is empty. Keep it
    // unresolved until the initial screen load or a realtime refresh finishes.
    data: initialData.length > 0 ? initialData : null,
    refresh: async () => {
      try {
        const data = await options.load();
        scoped.data = data;
        broadcast(scoped.listeners, data);
      } catch (error) {
        console.error(`Realtime ${options.table} refresh failed`, error);
      }
    },
    applyChange: (payload) => {
      const current = scoped.data;
      if (!current) return false;

      const rowId = String(payload.eventType === "DELETE" ? payload.old?.id : payload.new?.id || "");
      if (!rowId) return false;

      if (payload.eventType === "DELETE") {
        const next = current.filter((row: any) => String(row?.id || "") !== rowId);
        if (next.length === current.length) return true;
        scoped.data = next;
        broadcast(scoped.listeners, next);
        return true;
      }

      const mapped = options.mapRow(payload.new);
      const withoutCurrent = current.filter((row: any) => String(row?.id || "") !== rowId);
      // Inventory rows marked deleted are excluded by the regular query too.
      const next = mapped ? [...withoutCurrent, mapped].sort(options.sort) : withoutCurrent;
      scoped.data = next;
      broadcast(scoped.listeners, next);
      return true;
    },
  };

  scoped.channel = supabase
    .channel(options.channelName)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: options.table, filter: options.filter },
      (payload: ChangePayload) => {
        // The Postgres payload already carries the changed row. Applying it
        // immediately avoids a costly full-table fetch for each update.
        if (!scoped.applyChange(payload)) queueRefresh(scoped);
      },
    )
    .subscribe((status) => {
      if (!scoped.active) return;
      // Components load their initial data themselves. Only fill a genuinely
      // empty scope after subscription, preventing duplicate startup queries.
      if (status === "SUBSCRIBED" && !scoped.data) {
        const cached = options.cached();
        if (cached.length > 0) scoped.data = cached;
        else queueRefresh(scoped, 400);
      }
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        queueRefresh(scoped, 1500);
      }
    });

  options.map.set(options.key, scoped);
  return scoped;
};

const newestFirst = (a: any, b: any) =>
  new Date(b?.createdAt || b?.createdat || 0).getTime() - new Date(a?.createdAt || a?.createdat || 0).getTime();

const mapInventoryRow = (row: any) => {
  if (!row || row.status === "DELETED") return null;
  return {
    id: row.id,
    skuCode: row.skucode,
    productName: row.productname,
    brand: row.brand,
    modelNo: row.modelno,
    colourCode: row.colourcode,
    category: row.category,
    barcodeValue: row.barcodevalue,
    costPrice: Number(row.costprice),
    sellingPrice: Number(row.sellingprice),
    storeId: row.storeid,
    status: row.status,
    createdAt: row.createdat,
    updatedAt: row.updatedat,
    barcodePrintedAt: row.barcodeprintedat || "",
    createdBy: row.createdby,
  };
};

const mapOrderRow = (row: any) => {
  if (!row) return null;
  return {
    id: String(row.id || ""),
    orderNumber: String(row.ordernumber || ""),
    customerId: String(row.customerid || ""),
    customerName: String(row.customername || ""),
    customerPhone: String(row.customerphone || ""),
    customerAge: row.customerage ?? "",
    storeId: String(row.storeid || ""),
    items: Array.isArray(row.items) ? row.items : [],
    prescription: row.prescription || {},
    billing: row.billing || {},
    status: row.status || "CREATED",
    createdAt: String(row.createdat || new Date(0).toISOString()),
    createdBy: String(row.createdby || ""),
    createdByUserId: String(row.createdbyuserid || ""),
    trackingToken: String(row.trackingtoken || ""),
    deliveryDate: row.deliverydate || "",
    deliveryTime: row.deliverytime || "",
    deliveredAt: row.deliveredat || "",
    deliveredDate: row.delivereddate || "",
    deliveredTime: row.deliveredtime || "",
    jobs: Array.isArray(row.jobs) ? row.jobs : [],
  };
};

const mapCustomerRow = (row: any) => {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    salutation: row.salutation,
    gender: row.salutation,
    dob: row.dob,
    age: row.age,
    address: row.address,
    gstin: row.gstin,
    gstName: row.gstname,
    gstRequired: row.gstrequired,
    createdAt: row.createdat,
  };
};

export function subscribeToInventory(storeId: string, onChange: Listener) {
  const key = scopeKeyForStore("inventory", storeId);
  const scoped = createScope({
    map: inventoryScopes,
    key,
    channelName: `inventory-realtime-${storeId || "ALL"}`,
    table: "inventory",
    filter: storeId ? `storeid=eq.${storeId}` : undefined,
    load: () => getInventoryLive(storeId),
    cached: () => peekCachedInventory(storeId),
    mapRow: mapInventoryRow,
    sort: newestFirst,
  });
  scoped.listeners.add(onChange);
  return () => {
    scoped.listeners.delete(onChange);
    if (scoped.listeners.size === 0) cleanupScope(inventoryScopes, key);
  };
}

export function subscribeToOrders(storeId: string, onChange: Listener) {
  const key = scopeKeyForStore("orders", storeId);
  const scoped = createScope({
    map: ordersScopes,
    key,
    channelName: `orders-realtime-${storeId || "ALL"}`,
    table: "orders",
    filter: storeId ? `storeid=eq.${storeId}` : undefined,
    load: () => getOrdersLive(storeId),
    cached: () => peekCachedOrders(storeId),
    mapRow: mapOrderRow,
    sort: newestFirst,
  });
  scoped.listeners.add(onChange);
  return () => {
    scoped.listeners.delete(onChange);
    if (scoped.listeners.size === 0) cleanupScope(ordersScopes, key);
  };
}

export function subscribeToCustomers(onChange: Listener) {
  const scoped = createScope({
    map: customerScopes,
    key: customerScopeKey,
    channelName: "customers-realtime",
    table: "customers",
    load: getCustomersLive,
    cached: peekCachedCustomers,
    mapRow: mapCustomerRow,
    sort: (a: any, b: any) => String(a?.name || "").localeCompare(String(b?.name || "")),
  });
  scoped.listeners.add(onChange);
  return () => {
    scoped.listeners.delete(onChange);
    if (scoped.listeners.size === 0) cleanupScope(customerScopes, customerScopeKey);
  };
}

export function subscribeToTransactionLogs(storeId: string, onChange: Listener) {
  const key = scopeKeyForStore("transaction_logs", storeId);
  const scoped = createScope({
    map: transactionScopes,
    key,
    channelName: `transaction-realtime-${storeId || "ALL"}`,
    table: "transaction_logs",
    filter: storeId ? `storeid=eq.${storeId}` : undefined,
    load: () => getTransactionLogsLive(storeId),
    cached: () => peekCachedTransactionLogs(storeId),
    mapRow: (row) => row || null,
    sort: newestFirst,
  });
  scoped.listeners.add(onChange);
  return () => {
    scoped.listeners.delete(onChange);
    if (scoped.listeners.size === 0) cleanupScope(transactionScopes, key);
  };
}

export function unsubscribeRealtime() {
  Array.from(inventoryScopes.keys()).forEach((key) => cleanupScope(inventoryScopes, key));
  Array.from(ordersScopes.keys()).forEach((key) => cleanupScope(ordersScopes, key));
  Array.from(customerScopes.keys()).forEach((key) => cleanupScope(customerScopes, key));
  Array.from(transactionScopes.keys()).forEach((key) => cleanupScope(transactionScopes, key));
}
