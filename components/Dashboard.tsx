
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { User, UserRole, DashboardSummary, StaffDashboardSummary, Order } from '../types';
import { dataService } from '../services/dataService';
import { subscribeToOrders, subscribeToInventory } from '../services/realtimeService';
import { getOrderNumberDisplay } from '../utils/orderLabel';
import { allocateDiscountAcrossItems } from '../utils/tax';

interface DashboardProps {
  user: User;
}

const normalizeDate = (value: string | Date) => {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? new Date() : d;
};

const CATEGORY_ORDER = ['Lens', 'Frame', 'Sunglasses', 'Accessory', 'Solution'] as const;
const CATEGORY_COLORS: Record<string, string> = {
  Lens: 'bg-emerald-500',
  Frame: 'bg-blue-500',
  Sunglasses: 'bg-amber-500',
  Accessory: 'bg-violet-500',
  Solution: 'bg-rose-500',
};

const moneyFormat = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

const toPaise = (value: number) => Math.round((Number(value) || 0) * 100);
const fromPaise = (value: number) => value / 100;
const sumMoney = (values: number[]) => roundMoney(fromPaise(values.reduce((sum, value) => sum + toPaise(value), 0)));
const formatMoney = (value: number) => `₹${moneyFormat.format(Number(value) || 0)}`;
const roundMoney = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const escapeCsv = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;

type CustomerExportFilter = "ALL" | "SUNGLASSES" | "FRAME_10K";

type CustomerExportRow = {
  customerName: string;
  customerPhone: string;
  customerId: string;
  orderNumbers: string;
  orderDates: string;
  productsOrdered: string;
  categoriesOrdered: string;
  orderCount: number;
  highestOrderValue: number;
  totalOrderValue: number;
  matchingReason: string;
};

const getOrderRevenue = (order: Order) => {
  const allocatedItems = allocateDiscountAcrossItems(order.items || [], order.billing?.discount ?? 0);
  const fromItems = sumMoney(allocatedItems.map((item) => item.netRevenue));
  if (allocatedItems.length > 0) return roundMoney(fromItems);
  return roundMoney(order.billing?.total ?? 0);
};

const getOrderTotal = (order: Order) => roundMoney(Number(order.billing?.total ?? 0));

const getOrderItemSummary = (order: Order) => {
  const items = Array.isArray(order.items) ? order.items : [];
  const productsOrdered = Array.from(
    new Set(items.map((item) => String(item.productName || "").trim()).filter(Boolean))
  );
  const categoriesOrdered = Array.from(
    new Set(items.map((item) => String(item.type || "").trim()).filter(Boolean))
  );
  return {
    productsOrdered,
    categoriesOrdered,
    hasSunglasses: categoriesOrdered.includes("Sunglasses"),
    hasFrame: categoriesOrdered.includes("Frame"),
  };
};

const ORDER_FOLLOW_UP_INTERVAL_DAYS = 4;
const ORDER_FOLLOW_UP_DAY_MS = 24 * 60 * 60 * 1000;

type OrderActionFollowUp = {
  order: Order;
  elapsedDays: number;
  followUpNumber: number;
};

const getOrderActionFollowUps = (orders: Order[], staffUserId?: string): OrderActionFollowUp[] => {
  const now = Date.now();
  return orders
    .filter((order) => order.status !== 'DELIVERED' && (!staffUserId || order.createdByUserId === staffUserId))
    .map((order) => {
      const bookedAt = new Date(order.createdAt).getTime();
      const silencedUntil = new Date(order.billing?.followUpSilencedUntil || '').getTime();
      if (!Number.isFinite(bookedAt)) return null;
      if (Number.isFinite(silencedUntil) && silencedUntil > now) return null;
      const elapsedDays = Math.floor((now - bookedAt) / ORDER_FOLLOW_UP_DAY_MS);
      if (elapsedDays < ORDER_FOLLOW_UP_INTERVAL_DAYS) return null;
      return {
        order,
        elapsedDays,
        followUpNumber: Math.floor(elapsedDays / ORDER_FOLLOW_UP_INTERVAL_DAYS),
      };
    })
    .filter((followUp): followUp is OrderActionFollowUp => Boolean(followUp))
    .sort((a, b) => b.elapsedDays - a.elapsedDays || new Date(a.order.createdAt).getTime() - new Date(b.order.createdAt).getTime());
};

const OrderActionNudges: React.FC<{
  followUps: OrderActionFollowUp[];
  onCalled: (order: Order) => void;
  callingOrderId: string | null;
}> = ({ followUps, onCalled, callingOrderId }) => {
  if (followUps.length === 0) return null;

  return (
    <section className="bg-amber-50 border border-amber-200 rounded-[32px] p-6 md:p-8 shadow-sm">
      <div className="flex items-start gap-4">
        <div className="w-11 h-11 shrink-0 rounded-2xl bg-amber-500 text-white flex items-center justify-center shadow-lg shadow-amber-200">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        </div>
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-sm font-black text-amber-950 uppercase tracking-widest italic">Order Action Nudges</h2>
            <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[9px] font-black uppercase tracking-widest">{followUps.length}</span>
          </div>
          <p className="mt-1 text-[10px] font-bold text-amber-800 uppercase tracking-widest">Follow up every 4 days until the order is delivered</p>
        </div>
      </div>
      <div className="mt-5 max-h-[360px] overflow-y-auto space-y-3 pr-1">
        {followUps.map(({ order, elapsedDays, followUpNumber }) => {
          const attendant = String(order.createdBy || '').trim();
          return (
            <div key={order.id} className="bg-white border border-amber-100 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <p className="text-[9px] font-black text-amber-700 uppercase tracking-widest">4-Day Follow-up #{followUpNumber} · Day {elapsedDays}</p>
                <p className="mt-1 text-sm font-black text-slate-900 uppercase italic">{attendant ? `${attendant}, take action on this order.` : 'Assign a staff member and take action on this order.'}</p>
                <p className="mt-1 text-[10px] font-bold text-slate-500 uppercase tracking-widest">{order.customerName} · {getOrderNumberDisplay(order)}</p>
              </div>
              <div className="self-start sm:self-auto flex items-center gap-2">
                <button
                  onClick={() => onCalled(order)}
                  disabled={callingOrderId === order.id}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[9px] font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-60"
                >
                  {callingOrderId === order.id ? 'Saving...' : 'Called'}
                </button>
                <span className="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-800 text-[9px] font-black uppercase tracking-widest">{order.status.replace('_', ' ')}</span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

const buildCustomerExportRows = (orders: Order[], filter: CustomerExportFilter): CustomerExportRow[] => {
  const grouped = new Map<string, CustomerExportRow & { orderDatesList: string[] }>();

  for (const order of orders) {
    const total = getOrderTotal(order);
    const { productsOrdered, categoriesOrdered, hasSunglasses, hasFrame } = getOrderItemSummary(order);
    const matchesFilter =
      filter === "ALL" ||
      (filter === "SUNGLASSES" && hasSunglasses) ||
      (filter === "FRAME_10K" && hasFrame && total > 10000);

    if (!matchesFilter) continue;

    const key = order.customerId || `${order.customerName}::${order.customerPhone}`;
    const existing = grouped.get(key);
    const orderDate = order.deliveredAt || order.deliveredDate || order.createdAt || "";
    const matchingReason =
      filter === "SUNGLASSES"
        ? "Bought sunglasses"
        : filter === "FRAME_10K"
          ? "Bought frame order above 10000"
          : "All customers with order history";

    if (!existing) {
      grouped.set(key, {
        customerName: order.customerName || "-",
        customerPhone: order.customerPhone || "-",
        customerId: order.customerId || "",
        orderNumbers: order.orderNumber || "",
        orderDates: orderDate ? orderDate : "",
        productsOrdered: productsOrdered.join(", "),
        categoriesOrdered: categoriesOrdered.join(", "),
        orderCount: 1,
        highestOrderValue: total,
        totalOrderValue: total,
        matchingReason,
        orderDatesList: orderDate ? [orderDate] : [],
      });
      continue;
    }

    existing.orderNumbers = Array.from(
      new Set([existing.orderNumbers, order.orderNumber].filter(Boolean))
    ).join(", ");
    if (orderDate) existing.orderDatesList.push(orderDate);
    existing.productsOrdered = Array.from(
      new Set([existing.productsOrdered, ...productsOrdered].flatMap((entry) => String(entry).split(",")).map((entry) => entry.trim()).filter(Boolean))
    ).join(", ");
    existing.categoriesOrdered = Array.from(
      new Set([existing.categoriesOrdered, ...categoriesOrdered].flatMap((entry) => String(entry).split(",")).map((entry) => entry.trim()).filter(Boolean))
    ).join(", ");
    existing.orderCount += 1;
    existing.highestOrderValue = Math.max(existing.highestOrderValue, total);
    existing.totalOrderValue = roundMoney(existing.totalOrderValue + total);
  }

  return Array.from(grouped.values())
    .map(({ orderDatesList, ...row }) => ({
      ...row,
      orderDates: Array.from(new Set(orderDatesList.filter(Boolean))).join(", "),
    }))
    .sort((a, b) => a.customerName.localeCompare(b.customerName));
};

const downloadCustomerExport = (rows: CustomerExportRow[], fileName: string) => {
  const headers = [
    "Customer Name",
    "Customer Phone",
    "Customer ID",
    "Order Numbers",
    "Order Dates",
    "Products Ordered",
    "Categories Ordered",
    "Order Count",
    "Highest Order Value",
    "Total Order Value",
    "Matching Reason",
  ];
  const csv = [
    headers.map(escapeCsv).join(","),
    ...rows.map((row) => [
      row.customerName,
      row.customerPhone,
      row.customerId,
      row.orderNumbers,
      row.orderDates,
      row.productsOrdered,
      row.categoriesOrdered,
      row.orderCount,
      row.highestOrderValue.toFixed(2),
      row.totalOrderValue.toFixed(2),
      row.matchingReason,
    ].map(escapeCsv).join(",")),
  ].join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
};

const getDeliveredAt = (order: Order) => {
  const stamp = order.deliveredAt || order.deliveredDate || order.billing?.deliveredAt || order.billing?.deliveredDate;
  if (!stamp) return null;
  const d = new Date(stamp);
  return Number.isNaN(d.getTime()) ? null : d;
};

const getMonthKey = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`;
const getMonthLabel = (value: string) => {
  const [year, month] = value.split('-').map(Number);
  if (!year || !month) return value;
  return new Date(year, month - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
};

const normalizeRevenueCategory = (type: string) => {
  const raw = String(type || '').trim();
  if (raw === 'Lens' || raw === 'Contact Lens' || raw === 'Sunglass Lens') return 'Lens';
  if (raw === 'Frame') return 'Frame';
  if (raw === 'Sunglasses') return 'Sunglasses';
  if (raw === 'Solution') return 'Solution';
  if (raw === 'Accessory') return 'Accessory';
  return 'Accessory';
};

const toDateInputValue = (value: Date) => {
  const y = value.getFullYear();
  const m = `${value.getMonth() + 1}`.padStart(2, '0');
  const d = `${value.getDate()}`.padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const startOfDay = (value: Date) => {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d;
};

const endOfDay = (value: Date) => {
  const d = new Date(value);
  d.setHours(23, 59, 59, 999);
  return d;
};

const EMPTY_SUMMARY: DashboardSummary = {
  totalStaff: 0,
  inventoryItems: 0,
  totalInventoryInCatalog: 0,
  ordersToday: 0,
  pendingOrders: 0,
  recentOrders: [],
  lowStockItems: []
};

const EMPTY_STAFF_SUMMARY: StaffDashboardSummary = {
  customersServed: 0,
  totalBusiness: 0,
  monthlyBusiness: 0,
  itemsSoldLast10Days: [],
  recentOrders: []
};

interface ChartLineProps {
  series: number[];
  labels: string[];
  format?: (value: number) => string;
}

const ChartLine: React.FC<ChartLineProps> = ({ series, labels, format }) => {
  const points = series.length > 0 ? series : [0];
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const range = max - min || 1;
  const width = 420;
  const height = 140;
  const step = points.length > 1 ? width / (points.length - 1) : width;
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const coords = points.map((v, i) => {
    const x = i * step;
    const y = height - ((v - min) / range) * height;
    return { x, y };
  });

  const smoothPath = (pts: { x: number; y: number }[]) => {
    if (pts.length === 0) return '';
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
    }
    return d;
  };

  const path = smoothPath(coords);
  const areaPath = `${path} L ${width} ${height} L 0 ${height} Z`;
  const activeIndex = hoverIndex === null ? points.length - 1 : hoverIndex;
  const activeX = coords[activeIndex]?.x ?? 0;
  const activeY = coords[activeIndex]?.y ?? height;
  const label = labels[activeIndex] ?? '';
  const value = format ? format(points[activeIndex]) : points[activeIndex].toLocaleString();

  return (
    <div className="relative">
      <div className="absolute top-2 right-3 bg-white/95 border border-slate-200 rounded-xl px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-600 shadow-sm">
        {label} • {value}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-40"
        onMouseLeave={() => setHoverIndex(null)}
        onMouseMove={(e) => {
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const x = e.clientX - rect.left;
          const idx = Math.round((x / rect.width) * (points.length - 1));
          const safe = Math.min(points.length - 1, Math.max(0, idx));
          setHoverIndex(safe);
        }}
      >
      <defs>
        <linearGradient id="lineFill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#22c55e" stopOpacity="0.25" />
          <stop offset="100%" stopColor="#22c55e" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#lineFill)" />
      <path d={path} fill="none" stroke="#22c55e" strokeWidth="3" strokeLinecap="round" />
      <line x1={activeX} y1={0} x2={activeX} y2={height} stroke="#94a3b8" strokeDasharray="4 4" />
      <circle cx={activeX} cy={activeY} r="4" fill="#22c55e" stroke="#fff" strokeWidth="2" />
    </svg>
    </div>
  );
};

const ChartLineMulti: React.FC<{ seriesA: number[]; seriesB: number[]; labels: string[]; format?: (value: number) => string; labelA: string; labelB: string }> = ({ seriesA, seriesB, labels, format, labelA, labelB }) => {
  const a = seriesA.length > 0 ? seriesA : [0];
  const b = seriesB.length > 0 ? seriesB : [0];
  const max = Math.max(...a, ...b, 1);
  const min = Math.min(...a, ...b, 0);
  const range = max - min || 1;
  const width = 420;
  const height = 140;
  const step = a.length > 1 ? width / (a.length - 1) : width;
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const coordsFor = (points: number[]) => points.map((v, i) => {
    const x = i * step;
    const y = height - ((v - min) / range) * height;
    return { x, y };
  });
  const smoothPath = (pts: { x: number; y: number }[]) => {
    if (pts.length === 0) return '';
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
    }
    return d;
  };
  const coordsA = coordsFor(a);
  const coordsB = coordsFor(b);
  const pathA = smoothPath(coordsA);
  const pathB = smoothPath(coordsB);
  const activeIndex = hoverIndex === null ? a.length - 1 : hoverIndex;
  const activeX = coordsA[activeIndex]?.x ?? 0;
  const valueA = format ? format(a[activeIndex]) : a[activeIndex].toLocaleString();
  const valueB = format ? format(b[activeIndex]) : b[activeIndex].toLocaleString();
  const label = labels[activeIndex] ?? '';

  return (
    <div className="relative">
      <div className="absolute top-2 right-3 bg-white/95 border border-slate-200 rounded-xl px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-600 shadow-sm">
        {label} • {labelA}: {valueA} • {labelB}: {valueB}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-40"
        onMouseLeave={() => setHoverIndex(null)}
        onMouseMove={(e) => {
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const x = e.clientX - rect.left;
          const idx = Math.round((x / rect.width) * (a.length - 1));
          const safe = Math.min(a.length - 1, Math.max(0, idx));
          setHoverIndex(safe);
        }}
      >
        <path d={pathA} fill="none" stroke="#2563eb" strokeWidth="3" strokeLinecap="round" />
        <path d={pathB} fill="none" stroke="#ef4444" strokeWidth="3" strokeLinecap="round" />
        <line x1={activeX} y1={0} x2={activeX} y2={height} stroke="#94a3b8" strokeDasharray="4 4" />
      </svg>
    </div>
  );
};

const ChartBar: React.FC<ChartLineProps & { color?: string; valueLabel?: string }> = ({ series, labels, format, color = '#22c55e', valueLabel = 'Value' }) => {
  const points = series.length > 0 ? series : [0];
  const max = Math.max(...points, 1);
  const width = 420;
  const height = 140;
  const step = width / points.length;
  const barWidth = Math.max(4, step * 0.72);
  const gap = Math.max(2, step - barWidth);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const activeIndex = hoverIndex === null ? points.length - 1 : hoverIndex;
  const activeValue = points[activeIndex] ?? 0;
  const label = labels[activeIndex] ?? '';

  return (
    <div className="relative">
      <div className="absolute top-2 right-3 bg-white/95 border border-slate-200 rounded-xl px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-600 shadow-sm">
        {label}  |  {valueLabel}: {format ? format(activeValue) : activeValue.toLocaleString()}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-40"
        onMouseLeave={() => setHoverIndex(null)}
      >
        <line x1="0" y1={height} x2={width} y2={height} stroke="#e2e8f0" strokeWidth="1" />
        {points.map((value, index) => {
          const barHeight = Math.max(2, (value / max) * (height - 12));
          const x = index * step + (step - barWidth) / 2;
          const y = height - barHeight;
          const isActive = activeIndex === index;
          return (
            <rect
              key={`${labels[index] || index}-${index}`}
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              rx="5"
              fill={color}
              opacity={isActive ? 1 : 0.78}
              onMouseEnter={() => setHoverIndex(index)}
            />
          );
        })}
      </svg>
    </div>
  );
};

const Dashboard: React.FC<DashboardProps> = ({ user }) => {
  const [summary, setSummary] = useState<DashboardSummary>(EMPTY_SUMMARY);
  const [staffSummary, setStaffSummary] = useState<StaffDashboardSummary>(EMPTY_STAFF_SUMMARY);
  const [staffSummaryLoaded, setStaffSummaryLoaded] = useState(false);
  const [orders, setOrders] = useState<Order[]>(() => (dataService as any).peekCachedOrders?.(((user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN) ? '' : user.store_id)) || []);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [range, setRange] = useState<'1D' | '7D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'CUSTOM'>('1M');
  const [customStart, setCustomStart] = useState(() => toDateInputValue(startOfDay(new Date(new Date().getFullYear(), new Date().getMonth(), 1))));
  const [customEnd, setCustomEnd] = useState(() => toDateInputValue(startOfDay(new Date())));
  const [staffCompareMonthA, setStaffCompareMonthA] = useState(() => getMonthKey(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)));
  const [staffCompareMonthB, setStaffCompareMonthB] = useState(() => getMonthKey(new Date()));
  const [callingOrderId, setCallingOrderId] = useState<string | null>(null);

  const isStaff = user.role === UserRole.STAFF;
  const ordersStoreId = (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN) ? '' : user.store_id;
  const orderActionFollowUps = useMemo(
    () => getOrderActionFollowUps(orders, isStaff ? user.user_id : undefined),
    [orders, isStaff, user.user_id]
  );

  const handleFollowUpCalled = async (order: Order) => {
    const silencedUntil = new Date(Date.now() + (3 * ORDER_FOLLOW_UP_DAY_MS)).toISOString();
    setCallingOrderId(order.id);
    try {
      const updated = await dataService.updateOrder(order.id, {
        billing: { ...order.billing, followUpSilencedUntil: silencedUntil },
      });
      if (updated) {
        setOrders((previous) => previous.map((entry) => entry.id === updated.id ? updated : entry));
      }
    } catch (error) {
      console.error('[ORDER-FOLLOW-UP] Could not save called status:', error);
      alert('Could not save the follow-up call. Please try again.');
    } finally {
      setCallingOrderId(null);
    }
  };

  const loadData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const ordersPromise = dataService.getOrders(ordersStoreId || user.store_id);
      if (isStaff) {
        const [data, ord] = await Promise.all([
          dataService.getStaffDashboardSummary(user.user_id, user.store_id, ordersPromise),
          ordersPromise,
        ]);
        setStaffSummary(data);
        setStaffSummaryLoaded(true);
        setOrders(ord || []);
      } else {
        const [data, ord] = await Promise.all([
          dataService.getDashboardSummary(ordersStoreId || user.store_id, ordersPromise),
          ordersPromise,
        ]);
        setSummary(data);
        try {
          const next = ord || [];
          if (next.length === 0 && (data.recentOrders || []).length > 0) {
            setOrders(data.recentOrders);
          } else {
            setOrders(next);
          }
        } catch (err) {
          console.error("[DASHBOARD-ORDERS] Error:", err);
          if ((data.recentOrders || []).length > 0) {
            setOrders(data.recentOrders);
          } else {
            setOrders([]);
          }
        }
      }
    } catch (err) {
      console.error("[DASHBOARD-LOAD] Error:", err);
      if (isStaff) {
        setStaffSummary(EMPTY_STAFF_SUMMARY);
        setStaffSummaryLoaded(true);
      } else {
        setSummary(EMPTY_SUMMARY);
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [isStaff, ordersStoreId, user.store_id, user.user_id]);

  useEffect(() => {
    let mounted = true;
    loadData();

    const unsubscribeOrders = subscribeToOrders(ordersStoreId, (data) => {
      if (!mounted) return;
      if (Array.isArray(data)) {
        setOrders(data as Order[]);
        setSummary(prev => ({
          ...prev,
          ordersToday: (data as Order[]).filter(o => normalizeDate(o.createdAt).getTime() >= new Date().setHours(0,0,0,0)).length,
          pendingOrders: (data as Order[]).filter(o => o.status !== 'DELIVERED').length,
          recentOrders: (data as Order[]).slice().sort((a, b) => normalizeDate(b.createdAt).getTime() - normalizeDate(a.createdAt).getTime()).slice(0, 5)
        }));
      } else {
        loadData();
      }
    });
    const unsubscribeInventory = subscribeToInventory(user.store_id, () => { if (mounted) loadData(); });

    const handleVisibilityChange = () => {
      if (mounted && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void loadData();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      mounted = false;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof unsubscribeOrders === 'function') unsubscribeOrders();
      if (typeof unsubscribeInventory === 'function') unsubscribeInventory();
    };
  }, [isStaff, loadData, ordersStoreId, user.store_id]);

  if (isStaff) {
    const getOrderPaid = (order: Order) => {
      const payments = order.billing?.payments || [];
      const hasAdvance = payments.some(p => p.type === 'ADVANCE');
      const advance = hasAdvance ? 0 : Number(order.billing?.advance ?? 0);
      return sumMoney([...payments.map((payment) => Number(payment.amount ?? 0)), advance]);
    };

    const deliveredOrders = orders.filter((order) => (
      order.createdByUserId === user.user_id &&
      order.status === 'DELIVERED' &&
      !!getDeliveredAt(order)
    ));

    const staffRangeBounds = (() => {
      const now = new Date();
      let start = new Date(now);
      let end = endOfDay(now);
      if (range === '1D') {
        start = startOfDay(now);
      } else if (range === '7D') {
        start.setDate(start.getDate() - 6);
        start = startOfDay(start);
      } else if (range === '1M') {
        start.setMonth(start.getMonth() - 1);
      } else if (range === '3M') {
        start.setMonth(start.getMonth() - 3);
      } else if (range === '6M') {
        start.setMonth(start.getMonth() - 6);
      } else if (range === 'YTD') {
        start = new Date(now.getFullYear(), 0, 1);
      } else if (range === '1Y') {
        start.setFullYear(start.getFullYear() - 1);
      } else {
        start = startOfDay(normalizeDate(`${customStart}T00:00:00`));
        end = endOfDay(normalizeDate(`${customEnd}T23:59:59`));
      }
      return start.getTime() <= end.getTime() ? { start, end } : { start: end, end: start };
    })();

    const staffMonthOptions = Array.from(new Set([
      ...deliveredOrders.map((order) => getMonthKey(getDeliveredAt(order) || new Date())),
      getMonthKey(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)),
      getMonthKey(new Date()),
    ])).sort();

    const staffAnalytics = (() => {
      const ordersInRange = deliveredOrders
        .filter((order) => {
          const deliveredAt = getDeliveredAt(order);
          return deliveredAt && deliveredAt.getTime() >= staffRangeBounds.start.getTime() && deliveredAt.getTime() <= staffRangeBounds.end.getTime();
        })
        .sort((a, b) => (getDeliveredAt(b)?.getTime() || 0) - (getDeliveredAt(a)?.getTime() || 0));

      const deliveredRevenue = sumMoney(ordersInRange.map((order) => getOrderRevenue(order)));
      const deliveredPaid = sumMoney(ordersInRange.map((order) => getOrderPaid(order)));
      const customersServed = new Set(ordersInRange.map((order) => order.customerId)).size;
      const averageTicket = ordersInRange.length > 0 ? roundMoney(deliveredRevenue / ordersInRange.length) : 0;

      const bucketKey = (d: Date) => range === '1D'
        ? `${d.getHours().toString().padStart(2, '0')}:00`
        : `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;

      const buckets: Record<string, { sales: number; orders: number }> = {};
      ordersInRange.forEach((order) => {
        const deliveredAt = getDeliveredAt(order);
        if (!deliveredAt) return;
        const key = bucketKey(deliveredAt);
        if (!buckets[key]) buckets[key] = { sales: 0, orders: 0 };
        buckets[key].sales = sumMoney([buckets[key].sales, getOrderRevenue(order)]);
        buckets[key].orders += 1;
      });

      const seriesLabels: string[] = [];
      if (range === '1D') {
        const cursor = new Date(staffRangeBounds.start);
        while (cursor.getTime() <= staffRangeBounds.end.getTime()) {
          seriesLabels.push(bucketKey(cursor));
          cursor.setHours(cursor.getHours() + 1);
        }
      } else {
        const cursor = new Date(staffRangeBounds.start.getFullYear(), staffRangeBounds.start.getMonth(), staffRangeBounds.start.getDate());
        while (cursor.getTime() <= staffRangeBounds.end.getTime()) {
          seriesLabels.push(bucketKey(cursor));
          cursor.setDate(cursor.getDate() + 1);
        }
      }

      const series = seriesLabels.map((label) => ({
        label,
        sales: buckets[label]?.sales || 0,
        orders: buckets[label]?.orders || 0,
      }));

      const monthTotals: Record<string, number> = {};
      deliveredOrders.forEach((order) => {
        const deliveredAt = getDeliveredAt(order);
        if (!deliveredAt) return;
        const key = getMonthKey(deliveredAt);
        monthTotals[key] = sumMoney([monthTotals[key] || 0, getOrderRevenue(order)]);
      });

      const currentMonthKey = getMonthKey(new Date());
      const previousMonthKey = getMonthKey(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1));
      const compareA = monthTotals[staffCompareMonthA] || 0;
      const compareB = monthTotals[staffCompareMonthB] || 0;

      return {
        ordersInRange,
        deliveredRevenue,
        deliveredPaid,
        customersServed,
        averageTicket,
        series,
        currentMonthSales: monthTotals[currentMonthKey] || 0,
        previousMonthSales: monthTotals[previousMonthKey] || 0,
        compareA,
        compareB,
        monthDelta: compareA > 0 ? roundMoney(((compareB - compareA) / compareA) * 100) : 0,
        outstanding: Math.max(0, roundMoney(deliveredRevenue - deliveredPaid)),
      };
    })();

    const staffStats = [
      { title: 'Customers Served', value: staffAnalytics.customersServed, color: 'bg-indigo-600', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z' },
      { title: 'Delivered Sales', value: formatMoney(staffAnalytics.deliveredRevenue), color: 'bg-amber-500', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
      { title: 'Current Month', value: formatMoney(staffAnalytics.currentMonthSales), color: 'bg-emerald-500', icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z' },
      { title: 'Average Ticket', value: formatMoney(staffAnalytics.averageTicket), color: 'bg-blue-600', icon: 'M7 8h10M7 12h6m-8 9h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z' },
    ];

    return (
      <div className="space-y-10 animate-in fade-in slide-in-from-bottom-4 duration-500">
        <header className="flex justify-between items-end">
          <div>
            <h1 className="text-3xl font-black text-slate-900 tracking-tight italic uppercase leading-none">My Performance</h1>
            <p className="text-slate-500 font-bold uppercase tracking-widest text-[10px] mt-2">Individual Store Contribution</p>
            {!staffSummaryLoaded && (
              <p className="text-[9px] font-black uppercase tracking-[0.25em] text-slate-400 mt-2 italic">
                Loading staff analytics...
              </p>
            )}
          </div>
          <button 
            onClick={loadData} 
            className={`p-3 rounded-2xl bg-white border border-slate-100 text-slate-400 hover:text-indigo-600 transition-all ${isRefreshing ? 'animate-spin' : ''}`}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </header>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
          {staffStats.map((stat) => (
            <div key={stat.title} className="bg-white p-8 rounded-[32px] border border-slate-100 shadow-sm flex items-center justify-between group hover:shadow-xl transition-all">
              <div><p className="text-[10px] font-black text-slate-400 mb-2 uppercase tracking-widest">{stat.title}</p><p className="text-3xl font-black text-slate-900 tracking-tighter italic">{stat.value}</p></div>
              <div className={`w-14 h-14 rounded-2xl ${stat.color} flex items-center justify-center text-white shadow-lg`}><svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d={stat.icon} /></svg></div>
            </div>
          ))}
        </div>
        <OrderActionNudges followUps={orderActionFollowUps} onCalled={handleFollowUpCalled} callingOrderId={callingOrderId} />
        <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30 flex flex-col gap-4">
            <div className="flex justify-between items-end gap-4">
              <div>
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Delivered Performance</h3>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">SUMIFS logic: your orders + delivered status + delivered date in range</p>
              </div>
              <div className="flex gap-2 flex-wrap">
                {(['1D', '7D', '1M', '3M', '6M', 'YTD', '1Y'] as const).map((key) => (
                  <button key={key} onClick={() => setRange(key)} className={`px-4 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest italic border ${range === key ? 'bg-[#1e3a8a] text-white border-[#1e3a8a]' : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300'}`}>
                    {key}
                  </button>
                ))}
                <button onClick={() => setRange('CUSTOM')} className={`px-4 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest italic border ${range === 'CUSTOM' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300'}`}>
                  Custom
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-2">Date Range</p>
                <p className="text-sm font-black italic text-slate-900">{range === 'CUSTOM' ? `${customStart} to ${customEnd}` : range}</p>
              </div>
              <label className="bg-white border border-slate-100 rounded-2xl p-4 flex flex-col gap-2">
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">From</span>
                <input type="date" value={customStart} onChange={(e) => { setCustomStart(e.target.value); setRange('CUSTOM'); }} className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#1e3a8a]/10" />
              </label>
              <label className="bg-white border border-slate-100 rounded-2xl p-4 flex flex-col gap-2">
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">To</span>
                <input type="date" value={customEnd} onChange={(e) => { setCustomEnd(e.target.value); setRange('CUSTOM'); }} className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#1e3a8a]/10" />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-slate-900 text-white rounded-[28px] p-6 shadow-xl">
                <p className="text-[10px] font-black uppercase tracking-widest text-blue-300">Delivered Revenue</p>
                <p className="text-2xl font-black italic mt-2">{formatMoney(staffAnalytics.deliveredRevenue)}</p>
              </div>
              <div className="bg-white border border-slate-100 rounded-[28px] p-6">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Delivered Orders</p>
                <p className="text-2xl font-black italic mt-2">{staffAnalytics.ordersInRange.length}</p>
              </div>
              <div className="bg-white border border-slate-100 rounded-[28px] p-6">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Outstanding</p>
                <p className="text-2xl font-black italic mt-2">{formatMoney(staffAnalytics.outstanding)}</p>
              </div>
            </div>
          </div>
          <div className="p-8 grid grid-cols-1 xl:grid-cols-2 gap-8">
            <div className="bg-white border border-slate-100 rounded-[32px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Delivered Sales by Date</p>
              <ChartBar series={staffAnalytics.series.map((point) => point.sales)} labels={staffAnalytics.series.map((point) => point.label)} format={formatMoney} color="#22c55e" valueLabel="Sales" />
            </div>
            <div className="bg-white border border-slate-100 rounded-[32px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Delivered Orders by Date</p>
              <ChartBar series={staffAnalytics.series.map((point) => point.orders)} labels={staffAnalytics.series.map((point) => point.label)} color="#2563eb" valueLabel="Orders" />
            </div>
          </div>
        </div>
        <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30 flex flex-col gap-4">
            <div>
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Month Comparison</h3>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Compare any two delivered-sales months</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="bg-white border border-slate-100 rounded-2xl p-4 flex flex-col gap-2">
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">Month A</span>
                <select value={staffCompareMonthA} onChange={(e) => setStaffCompareMonthA(e.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#1e3a8a]/10">
                  {staffMonthOptions.map((monthKey) => <option key={monthKey} value={monthKey}>{getMonthLabel(monthKey)}</option>)}
                </select>
              </label>
              <label className="bg-white border border-slate-100 rounded-2xl p-4 flex flex-col gap-2">
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">Month B</span>
                <select value={staffCompareMonthB} onChange={(e) => setStaffCompareMonthB(e.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#1e3a8a]/10">
                  {staffMonthOptions.map((monthKey) => <option key={monthKey} value={monthKey}>{getMonthLabel(monthKey)}</option>)}
                </select>
              </label>
            </div>
          </div>
          <div className="p-8 grid grid-cols-1 xl:grid-cols-[1.2fr_0.8fr] gap-8">
            <div className="bg-white border border-slate-100 rounded-[32px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Month vs Month Sales</p>
              <ChartBar
                series={[staffAnalytics.compareA, staffAnalytics.compareB]}
                labels={[getMonthLabel(staffCompareMonthA), getMonthLabel(staffCompareMonthB)]}
                format={formatMoney}
                color="#f59e0b"
                valueLabel="Sales"
              />
            </div>
            <div className="bg-slate-900 text-white rounded-[32px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-blue-300">Comparison Result</p>
              <p className="mt-3 text-2xl font-black italic">{formatMoney(staffAnalytics.compareB)}</p>
              <p className="text-[10px] font-bold uppercase tracking-widest text-blue-200 mt-1">{getMonthLabel(staffCompareMonthB)}</p>
              <p className="mt-6 text-lg font-black italic">{staffAnalytics.monthDelta >= 0 ? '+' : ''}{staffAnalytics.monthDelta}%</p>
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-300 mt-1">vs {getMonthLabel(staffCompareMonthA)}</p>
              <div className="mt-6 grid grid-cols-2 gap-3">
                <div className="rounded-[22px] bg-white/10 border border-white/10 p-4">
                  <p className="text-[9px] font-black uppercase tracking-widest text-blue-200">Current Month</p>
                  <p className="mt-2 text-xl font-black italic">{formatMoney(staffAnalytics.currentMonthSales)}</p>
                </div>
                <div className="rounded-[22px] bg-white/10 border border-white/10 p-4">
                  <p className="text-[9px] font-black uppercase tracking-widest text-blue-200">Previous Month</p>
                  <p className="mt-2 text-xl font-black italic">{formatMoney(staffAnalytics.previousMonthSales)}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden flex flex-col">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Delivered Orders Credited To You</h3>
          </div>
          <div className="flex-1">
             {staffAnalytics.ordersInRange.length > 0 ? (
               <div className="divide-y divide-slate-50">
                  {staffAnalytics.ordersInRange.slice(0, 8).map(order => (
                    <div key={order.id} className="p-6 flex items-center justify-between hover:bg-slate-50 transition-colors">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center font-black italic text-xs uppercase">{order.customerName?.charAt(0) || 'C'}</div>
                        <div><p className="text-sm font-black text-slate-900 italic uppercase">{order.customerName}</p><p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{getOrderNumberDisplay(order)}</p><p className="text-[8px] font-bold text-slate-400 uppercase tracking-widest mt-1">Delivered {getDeliveredAt(order)?.toLocaleDateString('en-IN')}</p></div>
                      </div>
                      <div className="text-right"><p className="text-sm font-black text-slate-900 italic">{formatMoney(getOrderRevenue(order))}</p><p className="text-[8px] font-bold uppercase tracking-widest text-emerald-600 mt-1">Credited</p></div>
                    </div>
                  ))}
               </div>
             ) : <p className="p-20 text-center text-slate-300 font-black uppercase text-[10px] italic">No delivered orders in this range.</p>}
          </div>
        </div>
      </div>
    );
  }

  if (!summary) return (
    <div className="p-10">
      <p className="text-slate-400 font-black uppercase tracking-widest text-[10px]">Loading dashboard...</p>
    </div>
  );
  const getMetricDate = (order: Order) => {
    // Use booking time as the ground truth for all dashboard aggregation.
    // Delivery timestamps can drift and make date filters look misleading.
    return normalizeDate(order.createdAt);
  };

  const getRangeBounds = (key: typeof range) => {
    const now = new Date();
    const start = new Date(now);
    if (key === '1D') {
      start.setHours(0, 0, 0, 0);
      return { start, end: endOfDay(now) };
    }
    if (key === '7D') { start.setDate(start.getDate() - 6); start.setHours(0, 0, 0, 0); return { start, end: endOfDay(now) }; }
    if (key === '1M') { start.setMonth(start.getMonth() - 1); return { start, end: endOfDay(now) }; }
    if (key === '3M') { start.setMonth(start.getMonth() - 3); return { start, end: endOfDay(now) }; }
    if (key === '6M') { start.setMonth(start.getMonth() - 6); return { start, end: endOfDay(now) }; }
    if (key === 'YTD') { return { start: new Date(now.getFullYear(), 0, 1), end: endOfDay(now) }; }
    if (key === '1Y') { start.setFullYear(start.getFullYear() - 1); return { start, end: endOfDay(now) }; }
    const customStartDate = normalizeDate(`${customStart}T00:00:00`);
    const customEndDate = normalizeDate(`${customEnd}T23:59:59`);
    return {
      start: startOfDay(customStartDate),
      end: endOfDay(customEndDate),
    };
  };

  const getOrderPaid = (order: Order) => {
    const payments = order.billing?.payments || [];
    const hasAdvance = payments.some(p => p.type === 'ADVANCE');
    const advance = hasAdvance ? 0 : (order.billing?.advance ?? 0);
    return payments.reduce((s, p) => s + (p.amount ?? 0), 0) + advance;
  };

  const emptyAnalytics = {
    ordersInRange: [] as Order[],
    salesToday: 0,
    ordersToday: 0,
    salesMTD: 0,
    ordersMTD: 0,
    salesYTD: 0,
    ordersYTD: 0,
    series: [] as { label: string; sales: number; orders: number; paid: number; outstanding: number; advance: number; balance: number }[],
    momChange: 0,
    yoyChange: 0,
    bestDayIdx: undefined as string | undefined,
    worstDayIdx: undefined as string | undefined,
    peakHour: undefined as string | undefined,
    categoryTotals: { Lens: 0, Frame: 0, Sunglasses: 0, Accessory: 0, Solution: 0 } as Record<string, number>,
    topProductsByRevenue: [] as [string, number][],
    topProductsByUnits: [] as [string, number][],
    topBrands: [] as [string, number][],
    repeatCustomers: 0,
    newCustomers: 0,
    ltv: 0,
    currentMonthSales: 0,
    prevMonthSales: 0,
    lastYearSales: 0,
    revenueInRange: 0,
    paidInRange: 0,
    billedInRange: 0
  };

  const analytics = useMemo(() => {
    try {
    const now = new Date();
    const bounds = getRangeBounds(range);
    const start = bounds.start.getTime() <= bounds.end.getTime() ? bounds.start : bounds.end;
    const end = bounds.start.getTime() <= bounds.end.getTime() ? bounds.end : bounds.start;
    const ordersInRange = orders
      .filter(o => {
        const d = getMetricDate(o);
        return d.getTime() >= start.getTime() && d.getTime() <= end.getTime();
      });

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const yearStart = new Date(now.getFullYear(), 0, 1);

    const totalPaid = (list: Order[]) => list.reduce((s, o) => s + getOrderPaid(o), 0);
    const totalRevenue = (list: Order[]) => list.reduce((s, o) => s + getOrderRevenue(o), 0);
    const ordersToday = orders.filter(o => getMetricDate(o).getTime() >= todayStart.getTime());
    const ordersMTD = orders.filter(o => getMetricDate(o).getTime() >= monthStart.getTime());
    const ordersYTD = orders.filter(o => getMetricDate(o).getTime() >= yearStart.getTime());

    const salesToday = totalRevenue(ordersInRange);
    const salesMTD = totalRevenue(ordersInRange);
    const salesYTD = totalRevenue(ordersInRange);

    const bucketKey = (d: Date) => range === '1D'
      ? `${d.getHours().toString().padStart(2, '0')}:00`
      : `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;

    const buckets: Record<string, { sales: number; orders: number; paid: number; outstanding: number; advance: number; balance: number }> = {};
    ordersInRange.forEach(o => {
      const d = getMetricDate(o);
      const key = bucketKey(d);
      if (!buckets[key]) buckets[key] = { sales: 0, orders: 0, paid: 0, outstanding: 0, advance: 0, balance: 0 };
      const total = getOrderRevenue(o);
      const paid = getOrderPaid(o);
      const balance = Math.max(0, total - paid);
      const payments = o.billing?.payments || [];
      const hasAdvance = payments.some(p => p.type === 'ADVANCE');
      const advance = hasAdvance ? payments.filter(p => p.type === 'ADVANCE').reduce((s, p) => s + (p.amount ?? 0), 0) : (o.billing?.advance ?? 0);
      buckets[key].sales += total;
      buckets[key].orders += 1;
      buckets[key].paid += paid;
      buckets[key].outstanding += balance;
      buckets[key].advance += advance;
      buckets[key].balance += balance;
    });

    const seriesLabels: string[] = [];
    if (range === '1D') {
      const cursor = new Date(start);
      while (cursor.getTime() <= end.getTime()) {
        seriesLabels.push(bucketKey(cursor));
        cursor.setHours(cursor.getHours() + 1);
      }
    } else {
      const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      while (cursor.getTime() <= end.getTime()) {
        seriesLabels.push(bucketKey(cursor));
        cursor.setDate(cursor.getDate() + 1);
      }
    }

    const series = seriesLabels.map(label => ({ label, ...(buckets[label] || { sales: 0, orders: 0, paid: 0, outstanding: 0, advance: 0, balance: 0 }) }));

    const monthKey = (d: Date) => `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}`;
    const currentMonthKey = monthKey(now);
    const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevMonthKey = monthKey(prevMonth);
    const lastYearSameMonthKey = monthKey(new Date(now.getFullYear() - 1, now.getMonth(), 1));

    const monthTotals: Record<string, number> = {};
    orders.forEach(o => {
      const d = getMetricDate(o);
      const key = monthKey(d);
      monthTotals[key] = (monthTotals[key] || 0) + getOrderRevenue(o);
    });
    const currentMonthSales = monthTotals[currentMonthKey] || 0;
    const prevMonthSales = monthTotals[prevMonthKey] || 0;
    const lastYearSales = monthTotals[lastYearSameMonthKey] || 0;
    const momChange = prevMonthSales > 0 ? ((currentMonthSales - prevMonthSales) / prevMonthSales) * 100 : 0;
    const yoyChange = lastYearSales > 0 ? ((currentMonthSales - lastYearSales) / lastYearSales) * 100 : 0;

    const dayTotals: Record<number, number> = {};
    const hourTotals: Record<number, number> = {};
    ordersInRange.forEach(o => {
      const d = getMetricDate(o);
      const day = d.getDay();
      const hour = d.getHours();
      dayTotals[day] = (dayTotals[day] || 0) + getOrderRevenue(o);
      hourTotals[hour] = (hourTotals[hour] || 0) + getOrderRevenue(o);
    });
    const bestDayIdx = Object.keys(dayTotals).sort((a, b) => dayTotals[Number(b)] - dayTotals[Number(a)])[0];
    const worstDayIdx = Object.keys(dayTotals).sort((a, b) => dayTotals[Number(a)] - dayTotals[Number(b)])[0];
    const peakHour = Object.keys(hourTotals).sort((a, b) => hourTotals[Number(b)] - hourTotals[Number(a)])[0];

    const categoryTotals: Record<string, number> = { Lens: 0, Frame: 0, Sunglasses: 0, Accessory: 0, Solution: 0 };
    const productRevenue: Record<string, number> = {};
    const productUnits: Record<string, number> = {};
    const brandTotals: Record<string, number> = {};
    const brandList = ['ESSILOR', 'ZEISS', 'NIKON', 'VRX', 'HOYA', 'PRIME', 'TRANSEE', 'TOKO', 'GENERIC', 'RAYBAN', 'OAKLEY'];

    ordersInRange.forEach(o => {
      const allocatedItems = allocateDiscountAcrossItems(o.items || [], o.billing?.discount ?? 0);
      allocatedItems.forEach(item => {
        const revenue = item.netRevenue;
        const name = item.productName || 'Unknown';
        const category = normalizeRevenueCategory(item.type);
        productRevenue[name] = roundMoney((productRevenue[name] || 0) + revenue);
        productUnits[name] = (productUnits[name] || 0) + (item.quantity ?? 1);
        categoryTotals[category] = roundMoney((categoryTotals[category] || 0) + revenue);

        const upper = name.toUpperCase();
        const brand = brandList.find(b => upper.includes(b)) || 'OTHER';
        brandTotals[brand] = roundMoney((brandTotals[brand] || 0) + revenue);
      });
    });

    const topProductsByRevenue = Object.entries(productRevenue).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const topProductsByUnits = Object.entries(productUnits).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const topBrands = Object.entries(brandTotals).sort((a, b) => b[1] - a[1]).slice(0, 8);

    const revenueInRange = totalRevenue(ordersInRange);
    const customersInRange = new Set(ordersInRange.map(o => o.customerId));
    const customersBefore = new Set(orders.filter(o => getMetricDate(o).getTime() < start.getTime()).map(o => o.customerId));
    let repeat = 0;
    customersInRange.forEach(id => { if (customersBefore.has(id)) repeat += 1; });
    const newCustomers = customersInRange.size - repeat;
    const ltv = customersInRange.size > 0 ? revenueInRange / customersInRange.size : 0;

    return {
      ordersInRange,
      salesToday, ordersToday: ordersToday.length, salesMTD, ordersMTD: ordersMTD.length, salesYTD, ordersYTD: ordersYTD.length,
      series, momChange, yoyChange, bestDayIdx, worstDayIdx, peakHour,
      categoryTotals, topProductsByRevenue, topProductsByUnits, topBrands,
      repeatCustomers: repeat, newCustomers, ltv, currentMonthSales, prevMonthSales, lastYearSales,
      revenueInRange,
      paidInRange: totalPaid(ordersInRange),
      billedInRange: revenueInRange
    };
    } catch (err) {
      console.error("[DASHBOARD-ANALYTICS] Error:", err);
      return emptyAnalytics;
    }
  }, [orders, range, customStart, customEnd]);

  const todayLensBookings = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayStart = new Date(todayStart);
    yesterdayStart.setDate(yesterdayStart.getDate() - 1);
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);

    const isSpecLensItem = (item: Order['items'][number]) => item.type === 'Lens';
    const brandList = ['ESSILOR', 'ZEISS', 'NIKON', 'VRX', 'HOYA', 'PRIME', 'TRANSEE', 'TOKO', 'GENERIC', 'RAYBAN', 'OAKLEY'];
    const getLensBrandLabel = (item: Order['items'][number]) => {
      const source = `${item.productName || ''} ${item.sku || ''}`.toUpperCase();
      const matchedBrand = brandList.find((brand) => source.includes(brand));
      if (matchedBrand) return matchedBrand;
      const firstToken = String(item.productName || '').trim().split(/\s+/)[0];
      return firstToken ? firstToken.toUpperCase() : 'UNBRANDED';
    };

    const buildDaySummary = (start: Date, end: Date) => {
      const dayOrders = orders.filter((order) => {
        const created = normalizeDate(order.createdAt);
        return created.getTime() >= start.getTime() && created.getTime() < end.getTime();
      });

      const lensOrders = dayOrders.filter((order) => (order.items || []).some(isSpecLensItem));
      const brandTotals: Record<string, { units: number; bookings: number }> = {};

      const bookings = lensOrders
        .slice()
        .sort((a, b) => normalizeDate(b.createdAt).getTime() - normalizeDate(a.createdAt).getTime())
        .map((order) => {
          const lensItems = (order.items || []).filter(isSpecLensItem);
          const units = lensItems.reduce((sum, item) => sum + (item.quantity || 1), 0);
          const brands = Array.from(new Set(lensItems.map((item) => getLensBrandLabel(item)).filter(Boolean)));

          brands.forEach((brand) => {
            if (!brandTotals[brand]) brandTotals[brand] = { units: 0, bookings: 0 };
            brandTotals[brand].bookings += 1;
          });

          lensItems.forEach((item) => {
            const brand = getLensBrandLabel(item);
            if (!brandTotals[brand]) brandTotals[brand] = { units: 0, bookings: 0 };
            brandTotals[brand].units += item.quantity || 1;
          });

          return {
            id: order.id,
            orderNumber: order.orderNumber,
            customerName: order.customerName,
            createdAt: order.createdAt,
            units,
            brands: brands.length > 0 ? brands : ['Unbranded'],
          };
        });

      const lensUnits = lensOrders.reduce(
        (sum, order) =>
          sum +
          (order.items || [])
            .filter(isSpecLensItem)
            .reduce((itemSum, item) => itemSum + (item.quantity || 1), 0),
        0
      );

      const topBrands = Object.entries(brandTotals)
        .sort((a, b) => b[1].units - a[1].units || b[1].bookings - a[1].bookings)
        .slice(0, 6)
        .map(([brand, data]) => ({ brand, ...data }));

      return {
        ordersCount: dayOrders.length,
        lensOrdersCount: lensOrders.length,
        lensUnits,
        bookings,
        topBrands,
      };
    };

    const today = buildDaySummary(todayStart, tomorrowStart);
    const yesterday = buildDaySummary(yesterdayStart, todayStart);

    const bookings = [...today.bookings, ...yesterday.bookings]
      .map((booking) => ({
        ...booking,
        dayLabel: normalizeDate(booking.createdAt).getTime() >= todayStart.getTime() ? 'Today' : 'Yesterday',
      }))
      .sort((a, b) => normalizeDate(b.createdAt).getTime() - normalizeDate(a.createdAt).getTime());

    const topBrands = today.topBrands;

    return {
      today,
      yesterday,
      bookings,
      topBrands,
    };
  }, [orders]);

  const stats = [
    { title: 'Live Orders Today', value: summary.ordersToday ?? 0, color: 'bg-indigo-600', icon: 'M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5' },
    { title: 'Live Inventory', value: summary.inventoryItems ?? 0, color: 'bg-emerald-500', icon: 'M20 7l-8-4-8 4m16 0l-8 4' },
    { title: 'Total Staff', value: summary.totalStaff ?? 0, color: 'bg-blue-600', icon: 'M16 7a4 4 0 11-8 0' },
    { title: 'Awaiting Action', value: summary.pendingOrders ?? 0, color: 'bg-rose-500', icon: 'M12 8v4l3 3m6-3' },
  ];

  const categoryBars = CATEGORY_ORDER.map((label) => ({
    label,
    value: roundMoney(analytics.categoryTotals[label] || 0),
  }));
  const categoryPeak = Math.max(...categoryBars.map((entry) => entry.value), 1);
  const activeRangeLabel = range === 'CUSTOM'
    ? `${customStart} to ${customEnd}`
    : range;
  const outstandingInRange = Math.max(0, roundMoney(analytics.revenueInRange - analytics.paidInRange));
  const customerExportCounts = useMemo(() => {
    const all = buildCustomerExportRows(orders, "ALL");
    const sunglasses = buildCustomerExportRows(orders, "SUNGLASSES");
    const frame10k = buildCustomerExportRows(orders, "FRAME_10K");
    return { all: all.length, sunglasses: sunglasses.length, frame10k: frame10k.length };
  }, [orders]);

  const handleCustomerExport = (filter: CustomerExportFilter) => {
    const stamp = new Date().toISOString().split("T")[0];
    const rows = buildCustomerExportRows(orders, filter);
    const suffix =
      filter === "SUNGLASSES" ? "Sunglasses_Customers" :
      filter === "FRAME_10K" ? "Frame_Above_10000_Customers" :
      "All_Customers";
    downloadCustomerExport(rows, `OPTILLIO_${suffix}_${stamp}.csv`);
  };

  return (
    <div className="space-y-10 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-10">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-black text-slate-900 tracking-tight italic uppercase leading-none">Enterprise Dashboard</h1>
          <p className="text-slate-500 font-bold uppercase tracking-widest text-[10px] mt-2">Real-time Global Store Intelligence</p>
        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          <button 
            onClick={loadData} 
            className={`px-6 py-2.5 bg-white border border-slate-200 text-slate-900 rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-slate-50 transition-all flex items-center gap-2 italic ${isRefreshing ? 'opacity-50' : ''}`}
          >
            {isRefreshing ? 'Syncing...' : 'Refresh Data'}
          </button>
          <button
            onClick={() => handleCustomerExport("ALL")}
            className="px-5 py-2.5 bg-slate-900 text-white rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-slate-800 transition-all italic"
          >
            Download All Customers ({customerExportCounts.all})
          </button>
          <button
            onClick={() => handleCustomerExport("SUNGLASSES")}
            className="px-5 py-2.5 bg-amber-500 text-white rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-amber-600 transition-all italic"
          >
            Sunglasses Buyers ({customerExportCounts.sunglasses})
          </button>
          <button
            onClick={() => handleCustomerExport("FRAME_10K")}
            className="px-5 py-2.5 bg-blue-600 text-white rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-blue-700 transition-all italic"
          >
            Frames Above 10k ({customerExportCounts.frame10k})
          </button>
        </div>
      </header>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        {stats.map((stat) => (
          <div key={stat.title} className="bg-white p-8 rounded-[32px] border border-slate-100 shadow-sm flex items-center justify-between group hover:shadow-xl transition-all">
            <div>
              <p className="text-[10px] font-black text-slate-400 mb-2 uppercase tracking-widest">{stat.title}</p>
              <p className="text-4xl font-black text-slate-900 tracking-tighter italic">{stat.value}</p>
            </div>
            <div className={`w-14 h-14 rounded-2xl ${stat.color} flex items-center justify-center text-white shadow-lg`}><svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d={stat.icon} /></svg></div>
          </div>
        ))}
      </div>
      <OrderActionNudges followUps={orderActionFollowUps} onCalled={handleFollowUpCalled} callingOrderId={callingOrderId} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-slate-900 text-white rounded-[40px] p-8 shadow-2xl overflow-hidden relative">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.25),transparent_40%),radial-gradient(circle_at_bottom_left,rgba(16,185,129,0.18),transparent_35%)] pointer-events-none" />
          <div className="relative flex flex-col gap-6">
            <div>
              <p className="text-[10px] font-black uppercase tracking-[0.22em] text-blue-200">Yesterday + Today Lens Bookings</p>
              <h2 className="mt-3 text-3xl font-black italic uppercase leading-none">Specs lens flow by day</h2>
              <p className="mt-2 text-sm font-bold text-slate-300">Only spectacle lens orders are counted here. Contact lens orders are excluded.</p>
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {[
                { label: 'Today', data: todayLensBookings.today },
                { label: 'Yesterday', data: todayLensBookings.yesterday },
              ].map(({ label, data }) => (
                <div key={label} className="rounded-[30px] bg-white/10 border border-white/10 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-widest text-blue-200">{label} Lens Orders</p>
                      <p className="mt-2 text-3xl font-black italic">{data.lensOrdersCount}</p>
                      <p className="mt-1 text-[9px] font-bold uppercase tracking-widest text-slate-300">Spectacle lens bookings</p>
                    </div>
                    <span className="rounded-full border border-white/10 bg-white/10 px-3 py-1 text-[9px] font-black uppercase tracking-widest text-slate-200">
                      {data.ordersCount} total
                    </span>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div className="rounded-[22px] bg-slate-950/35 border border-white/10 p-4">
                      <p className="text-[9px] font-black uppercase tracking-widest text-blue-200">Units</p>
                      <p className="mt-2 text-2xl font-black italic">{data.lensUnits}</p>
                    </div>
                    <div className="rounded-[22px] bg-slate-950/35 border border-white/10 p-4">
                      <p className="text-[9px] font-black uppercase tracking-widest text-blue-200">Brands</p>
                      <p className="mt-2 text-2xl font-black italic">{data.topBrands.length}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-[0.18em] text-blue-200 mb-4">Top Lens Brands Today</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {todayLensBookings.today.topBrands.length > 0 ? (
                  todayLensBookings.today.topBrands.map((entry) => (
                    <div key={entry.brand} className="rounded-[24px] bg-white/10 border border-white/10 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-black italic uppercase tracking-wider truncate">{entry.brand}</p>
                        <span className="text-[9px] font-black uppercase tracking-[0.18em] text-blue-200">{entry.units} units</span>
                      </div>
                      <p className="mt-2 text-[10px] font-bold uppercase tracking-widest text-slate-300">{entry.bookings} booking{entry.bookings === 1 ? '' : 's'} today</p>
                    </div>
                  ))
                ) : (
                  <div className="rounded-[24px] bg-white/10 border border-white/10 p-4 text-[10px] font-black uppercase tracking-widest text-slate-300">
                    No lens bookings today.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Lens Bookings List</h3>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Today and yesterday spectacle lens orders</p>
          </div>
          <div className="max-h-[460px] overflow-y-auto">
            {todayLensBookings.bookings.length > 0 ? (
              <div className="divide-y divide-slate-50">
                {todayLensBookings.bookings.map((booking) => (
                  <div key={booking.id} className="p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-black text-slate-900 italic uppercase truncate">{booking.customerName}</p>
                        <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{booking.orderNumber}</p>
                        <p className="mt-1 text-[9px] font-bold text-slate-500 uppercase tracking-widest">
                          {booking.dayLabel} • {new Date(booking.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-black italic text-indigo-600">{booking.units} lens{booking.units === 1 ? '' : 'es'}</p>
                        <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{booking.brands.join(', ')}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="p-10 text-center text-slate-300 font-black uppercase text-[10px] italic">No lens bookings today.</p>
            )}
          </div>
        </div>
      </div>

      <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden">
        <div className="p-8 border-b border-slate-50 bg-slate-50/30 flex flex-col gap-4">
          <div className="flex justify-between items-end">
            <div>
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Sales Analytics</h3>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Mathematical view of revenue, volume and cash flow</p>
            </div>
            <div className="flex gap-2 flex-wrap">
              {(['1D', '7D', '1M', '3M', '6M', 'YTD', '1Y'] as const).map(key => (
                <button key={key} onClick={() => setRange(key)} className={`px-4 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest italic border ${range === key ? 'bg-[#1e3a8a] text-white border-[#1e3a8a]' : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300'}`}>
                  {key}
                </button>
              ))}
              <button
                onClick={() => setRange('CUSTOM')}
                className={`px-4 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest italic border ${range === 'CUSTOM' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300'}`}
              >
                Custom
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-slate-50 border border-slate-100 rounded-2xl p-4">
              <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-2">Date Range</p>
              <p className="text-sm font-black italic text-slate-900">{activeRangeLabel}</p>
            </div>
            <label className="bg-white border border-slate-100 rounded-2xl p-4 flex flex-col gap-2">
              <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">From</span>
              <input
                type="date"
                value={customStart}
                onChange={(e) => { setCustomStart(e.target.value); setRange('CUSTOM'); }}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#1e3a8a]/10"
              />
            </label>
            <label className="bg-white border border-slate-100 rounded-2xl p-4 flex flex-col gap-2">
              <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">To</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => { setCustomEnd(e.target.value); setRange('CUSTOM'); }}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-[#1e3a8a]/10"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-slate-900 text-white rounded-[28px] p-6 shadow-xl">
              <p className="text-[10px] font-black uppercase tracking-widest text-blue-300">Booked Revenue</p>
              <p className="text-2xl font-black italic mt-2">{formatMoney(analytics.revenueInRange)}</p>
              <p className="text-[9px] uppercase tracking-widest text-blue-200 mt-1">{activeRangeLabel}</p>
              <p className="text-sm font-black italic mt-3">{formatMoney(analytics.paidInRange)} <span className="text-[9px] uppercase tracking-widest text-blue-200 ml-2">Paid</span></p>
              <p className="text-sm font-black italic mt-1">{formatMoney(outstandingInRange)} <span className="text-[9px] uppercase tracking-widest text-blue-200 ml-2">Outstanding</span></p>
            </div>
            <div className="bg-white border border-slate-100 rounded-[28px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Orders Count</p>
              <p className="text-2xl font-black italic mt-2">{analytics.ordersInRange.length}</p>
              <p className="text-[9px] uppercase tracking-widest text-slate-400 mt-1">{activeRangeLabel}</p>
              <p className="text-sm font-black italic mt-3">{analytics.ordersInRange.filter((o) => getOrderPaid(o) > 0).length} <span className="text-[9px] uppercase tracking-widest text-slate-400 ml-2">With Payment</span></p>
              <p className="text-sm font-black italic mt-1">{analytics.ordersInRange.filter((o) => getOrderPaid(o) <= 0).length} <span className="text-[9px] uppercase tracking-widest text-slate-400 ml-2">Unpaid</span></p>
            </div>
            <div className="bg-white border border-slate-100 rounded-[28px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Paid Received</p>
              <p className="text-2xl font-black italic mt-2">{formatMoney(analytics.paidInRange)}</p>
              <p className="text-[9px] uppercase tracking-widest text-slate-400 mt-1">{activeRangeLabel}</p>
              <p className="text-sm font-black italic mt-3">{formatMoney(outstandingInRange)} <span className="text-[9px] uppercase tracking-widest text-slate-400 ml-2">Outstanding</span></p>
            </div>
            <div className="bg-white border border-slate-100 rounded-[28px] p-6">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Average Ticket</p>
              <p className="text-2xl font-black italic mt-2">{analytics.ordersInRange.length > 0 ? formatMoney(analytics.revenueInRange / analytics.ordersInRange.length) : formatMoney(0)}</p>
              <p className="text-[9px] uppercase tracking-widest text-slate-400 mt-1">{activeRangeLabel}</p>
              <p className="text-sm font-black italic mt-3">{analytics.ordersInRange.length} <span className="text-[9px] uppercase tracking-widest text-slate-400 ml-2">Orders in Range</span></p>
            </div>
          </div>
        </div>
        <div className="p-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Sales Over Time</p>
            <ChartBar series={analytics.series.map(p => p.sales)} labels={analytics.series.map(p => p.label)} format={formatMoney} color="#22c55e" valueLabel="Sales" />
          </div>
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Orders Over Time</p>
            <ChartBar series={analytics.series.map(p => p.orders)} labels={analytics.series.map(p => p.label)} color="#2563eb" valueLabel="Orders" />
          </div>
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Paid vs Outstanding</p>
            <ChartLineMulti seriesA={analytics.series.map(p => p.paid)} seriesB={analytics.series.map(p => p.outstanding)} labels={analytics.series.map(p => p.label)} labelA="Paid" labelB="Outstanding" format={formatMoney} />
          </div>
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Advance vs Balance</p>
            <ChartLineMulti seriesA={analytics.series.map(p => p.advance)} seriesB={analytics.series.map(p => p.balance)} labels={analytics.series.map(p => p.label)} labelA="Advance" labelB="Balance" format={formatMoney} />
          </div>
          
        </div>
        <div className="px-8 pb-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-slate-900 text-white rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-blue-300">Comparisons</p>
            <div className="mt-4 space-y-3 text-sm font-black italic">
              <div className="flex justify-between"><span>MoM Change</span><span className={analytics.momChange >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{analytics.momChange.toFixed(1)}%</span></div>
              <div className="flex justify-between"><span>YoY Change</span><span className={analytics.yoyChange >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{analytics.yoyChange.toFixed(1)}%</span></div>
              <div className="flex justify-between"><span>Best Day</span><span>{analytics.bestDayIdx !== undefined ? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][Number(analytics.bestDayIdx)] : '--'}</span></div>
              <div className="flex justify-between"><span>Worst Day</span><span>{analytics.worstDayIdx !== undefined ? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][Number(analytics.worstDayIdx)] : '--'}</span></div>
              <div className="flex justify-between"><span>Peak Hour</span><span>{analytics.peakHour !== undefined ? `${analytics.peakHour}:00` : '--'}</span></div>
            </div>
          </div>
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Customer Insights</p>
            <div className="mt-4 space-y-3 text-sm font-black italic">
              <div className="flex justify-between"><span>Repeat Customers</span><span>{analytics.repeatCustomers}</span></div>
              <div className="flex justify-between"><span>New Customers</span><span>{analytics.newCustomers}</span></div>
            </div>
          </div>
        </div>
        <div className="px-8 pb-10 grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Category Revenue</p>
            {categoryBars.every((entry) => entry.value === 0) ? (
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">No sales in range.</p>
            ) : (
              <div className="space-y-4">
                {categoryBars.map(({ label, value }) => {
                  const width = `${(value / categoryPeak) * 100}%`;
                  return (
                    <div key={label} className="space-y-2">
                      <div className="flex items-center justify-between gap-4 text-[10px] font-black uppercase tracking-widest italic text-slate-500">
                        <span>{label}</span>
                        <span>{formatMoney(value)}</span>
                      </div>
                      <div className="h-3 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${CATEGORY_COLORS[label] || 'bg-slate-400'}`}
                          style={{ width }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Top Products by Revenue</p>
            {analytics.topProductsByRevenue.length === 0 ? (
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">No sales in range.</p>
            ) : (
              analytics.topProductsByRevenue.map(([name, value]) => (
                <div key={name} className="flex justify-between text-sm font-black italic py-1">
                  <span className="truncate max-w-[140px]">{name}</span>
                  <span>{formatMoney(value)}</span>
                </div>
              ))
            )}
          </div>
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Top Products by Units</p>
            {analytics.topProductsByUnits.length === 0 ? (
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">No sales in range.</p>
            ) : (
              analytics.topProductsByUnits.map(([name, value]) => (
                <div key={name} className="flex justify-between text-sm font-black italic py-1">
                  <span className="truncate max-w-[140px]">{name}</span>
                  <span>{value}</span>
                </div>
              ))
            )}
          </div>
        </div>
        <div className="px-8 pb-10">
          <div className="bg-white border border-slate-100 rounded-[32px] p-6">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">Brand Performance</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {analytics.topBrands.length === 0 ? (
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">No sales in range.</p>
              ) : (
                analytics.topBrands.map(([name, value]) => (
                  <div key={name} className="bg-slate-50 rounded-2xl p-3 text-center">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{name}</p>
                    <p className="text-sm font-black italic mt-1">{formatMoney(value)}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden flex flex-col">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Global Order Stream</h3>
          </div>
          <div className="flex-1">
             {(summary.recentOrders ?? []).length > 0 ? (
               <div className="divide-y divide-slate-50">
                  {(summary.recentOrders ?? []).map(order => (
                    <div key={order.id} className="p-6 flex items-center justify-between hover:bg-slate-50 transition-colors">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center font-black italic text-xs uppercase">{order.customerName?.charAt(0) || 'P'}</div>
                        <div><p className="text-sm font-black text-slate-900 italic uppercase truncate max-w-[150px]">{order.customerName}</p><p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{getOrderNumberDisplay(order)}</p></div>
                      </div>
                      <div className="text-right"><p className="text-sm font-black text-slate-900 italic">{formatMoney(getOrderRevenue(order))}</p><span className="text-[8px] font-black text-indigo-500 uppercase italic tracking-widest">{order.status}</span></div>
                    </div>
                  ))}
               </div>
             ) : <p className="p-20 text-center text-slate-300 font-black uppercase text-[10px] italic">Waiting for transactions...</p>}
          </div>
        </div>
        <div className="bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden flex flex-col">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Stock Inventory Alerts</h3>
          </div>
          <div className="flex-1">
             {(summary.lowStockItems ?? []).length > 0 ? (
                <div className="divide-y divide-slate-50">
                  {(summary.lowStockItems ?? []).map(item => (
                    <div key={item.id} className="p-6 flex items-center justify-between hover:bg-slate-50 transition-colors">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center"><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M20 7l-8-4-8 4m16 0" /></svg></div>
                        <div><p className="text-sm font-black text-slate-900 italic uppercase truncate max-w-[150px]">{item.productName}</p><p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{item.barcodeValue}</p></div>
                      </div>
                      <div className="text-right"><p className="text-sm font-black text-slate-900 italic">{formatMoney(item.sellingPrice ?? 0)}</p></div>
                    </div>
                  ))}
                </div>
             ) : <p className="p-20 text-center text-slate-300 font-black uppercase text-[10px] italic">Stock levels optimal.</p>}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Dashboard;

