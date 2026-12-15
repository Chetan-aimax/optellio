import { InventoryCategory, Order } from '../types';

const roundMoney = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const FIVE_PERCENT_TYPES = new Set([
  'frame',
  'lens',
  'contact lens',
  'contact lenses',
  'sunglass lens',
  'sunglass lenses'
]);

const EIGHTEEN_PERCENT_TYPES = new Set([
  'sunglasses',
  'sunglass',
  'solution',
  'accessory',
  'accessories'
]);

const normalizeCategory = (value: string) =>
  String(value || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const getTaxRateForCategory = (category: InventoryCategory | string): number => {
  const normalized = normalizeCategory(category);
  if (!normalized) return 5;
  if (EIGHTEEN_PERCENT_TYPES.has(normalized)) return 18;
  if (FIVE_PERCENT_TYPES.has(normalized)) return 5;
  if (normalized.includes('accessor')) return 18;
  if (normalized.includes('solution')) return 18;
  if (normalized.includes('sunglass') && !normalized.includes('lens')) return 18;
  if (normalized.includes('contact lens')) return 5;
  if (normalized.includes('lens')) return 5;
  if (normalized.includes('frame')) return 5;
  return 5;
};

type BillItem = Order['items'][number];

export type AllocatedBillItem = BillItem & {
  lineGross: number;
  allocatedDiscount: number;
  netRevenue: number;
};

export type GstBreakdownEntry = {
  gstRate: number;
  cgstRate: number;
  sgstRate: number;
  taxableValue: number;
  taxAmount: number;
  cgstAmount: number;
  sgstAmount: number;
};

export const allocateDiscountAcrossItems = (items: BillItem[], discount = 0): AllocatedBillItem[] => {
  const safeItems = Array.isArray(items) ? items : [];
  const enriched = safeItems.map((item) => {
    const quantity = Number(item.quantity) || 1;
    const lineGross = roundMoney((Number(item.price) || 0) * quantity);
    return { ...item, quantity, lineGross };
  });

  const subtotal = roundMoney(enriched.reduce((sum, item) => sum + item.lineGross, 0));
  if (subtotal <= 0) {
    return enriched.map((item) => ({
      ...item,
      allocatedDiscount: 0,
      netRevenue: 0,
    }));
  }

  const safeDiscount = Math.min(Math.max(0, Number(discount) || 0), subtotal);
  if (safeDiscount <= 0) {
    return enriched.map((item) => ({
      ...item,
      allocatedDiscount: 0,
      netRevenue: item.lineGross,
    }));
  }

  const rawAllocations = enriched.map((item) => {
    const share = subtotal > 0 ? item.lineGross / subtotal : 0;
    return safeDiscount * share;
  });

  const roundedDown = rawAllocations.map((value) => Math.floor((value + Number.EPSILON) * 100) / 100);
  let remainder = roundMoney(safeDiscount - roundedDown.reduce((sum, value) => sum + value, 0));

  const ranked = rawAllocations
    .map((value, index) => ({
      index,
      fraction: value - roundedDown[index],
    }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (const entry of ranked) {
    if (remainder < 0.01) break;
    roundedDown[entry.index] = roundMoney(roundedDown[entry.index] + 0.01);
    remainder = roundMoney(remainder - 0.01);
  }

  if (remainder > 0 && roundedDown.length > 0) {
    const lastIndex = roundedDown.length - 1;
    roundedDown[lastIndex] = roundMoney(roundedDown[lastIndex] + remainder);
  }

  return enriched.map((item, index) => {
    const allocatedDiscount = Math.min(item.lineGross, roundMoney(roundedDown[index] || 0));
    const netRevenue = roundMoney(Math.max(0, item.lineGross - allocatedDiscount));
    return {
      ...item,
      allocatedDiscount,
      netRevenue,
    };
  });
};

export const calculateInclusiveTaxForItems = (items: BillItem[], discount = 0): number => {
  const allocatedItems = allocateDiscountAcrossItems(items, discount);
  if (allocatedItems.length === 0) return 0;

  const totalTax = allocatedItems.reduce((sum, item) => {
    if (item.netRevenue <= 0) return sum;
    const taxRate = getTaxRateForCategory(item.type);
    const itemBase = item.netRevenue / (1 + (taxRate / 100));
    return sum + (item.netRevenue - itemBase);
  }, 0);

  return roundMoney(totalTax);
};

export const getGstBreakdownForItems = (items: BillItem[], discount = 0): GstBreakdownEntry[] => {
  const allocatedItems = allocateDiscountAcrossItems(items, discount);
  if (allocatedItems.length === 0) return [];

  const buckets = new Map<number, GstBreakdownEntry>();

  for (const item of allocatedItems) {
    if (item.netRevenue <= 0) continue;
    const gstRate = getTaxRateForCategory(item.type);
    const taxableValue = item.netRevenue / (1 + (gstRate / 100));
    const taxAmount = item.netRevenue - taxableValue;
    const cgstRate = gstRate / 2;
    const sgstRate = gstRate / 2;
    const cgstAmount = taxAmount / 2;
    const sgstAmount = taxAmount / 2;

    const existing = buckets.get(gstRate) || {
      gstRate,
      cgstRate,
      sgstRate,
      taxableValue: 0,
      taxAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
    };

    existing.taxableValue += taxableValue;
    existing.taxAmount += taxAmount;
    existing.cgstAmount += cgstAmount;
    existing.sgstAmount += sgstAmount;
    buckets.set(gstRate, existing);
  }

  return Array.from(buckets.values())
    .map((entry) => ({
      ...entry,
      taxableValue: roundMoney(entry.taxableValue),
      taxAmount: roundMoney(entry.taxAmount),
      cgstAmount: roundMoney(entry.cgstAmount),
      sgstAmount: roundMoney(entry.sgstAmount),
    }))
    .sort((a, b) => a.gstRate - b.gstRate);
};
