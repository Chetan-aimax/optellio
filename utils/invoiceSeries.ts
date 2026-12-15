import { Billing, Order } from '../types';

const toDateTime = (value?: string) => {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const deliveryTimeForOrder = (order: Order) =>
  toDateTime(order.deliveredAt) ||
  toDateTime(order.billing?.deliveredAt) ||
  toDateTime(order.deliveredDate) ||
  toDateTime(order.billing?.deliveredDate) ||
  toDateTime(order.deliveryDate) ||
  toDateTime(order.createdAt);

export const isInvoicedOrder = (order: Pick<Order, 'status' | 'billing'> | null | undefined) =>
  order?.status === 'DELIVERED' && Boolean(order.billing?.billNumber);

export const getInvoiceNumber = (order: Pick<Order, 'billing'> | null | undefined) =>
  String(order?.billing?.billNumber || '').trim();

export const getNextInvoiceNumber = (orders: Order[]) => {
  const maxInvoiceNumber = orders.reduce((max, order) => {
    const parsed = Number(getInvoiceNumber(order));
    return Number.isFinite(parsed) ? Math.max(max, parsed) : max;
  }, 0);
  return String(maxInvoiceNumber + 1);
};

export const getInvoiceDateForOrder = (order: Order) =>
  order.deliveredAt ||
  order.billing?.deliveredAt ||
  order.deliveredDate ||
  order.billing?.deliveredDate ||
  order.deliveryDate ||
  order.createdAt;

export const buildBillingWithInvoice = (billing: Billing | undefined, invoiceNumber: string, invoiceDate: string): Billing => ({
  ...((billing || {}) as Billing),
  billGenerated: true,
  billNumber: invoiceNumber,
  billDate: invoiceDate,
});

export const assignSequentialInvoiceNumbers = (orders: Order[]) => {
  const delivered = orders
    .filter((order) => order.status === 'DELIVERED')
    .sort((a, b) => {
      const deliveryDiff = deliveryTimeForOrder(a) - deliveryTimeForOrder(b);
      if (deliveryDiff !== 0) return deliveryDiff;
      const createdDiff = toDateTime(a.createdAt) - toDateTime(b.createdAt);
      if (createdDiff !== 0) return createdDiff;
      return String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''), undefined, { numeric: true });
    });

  const invoiceByOrderId = new Map<string, string>();
  delivered.forEach((order, index) => invoiceByOrderId.set(order.id, String(index + 1)));

  return orders.map((order) => {
    const invoiceNumber = invoiceByOrderId.get(order.id);
    if (!invoiceNumber) return order;
    const invoiceDate = getInvoiceDateForOrder(order);
    const billing = buildBillingWithInvoice(order.billing, invoiceNumber, invoiceDate);
    return { ...order, billing };
  });
};
