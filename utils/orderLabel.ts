import { Order } from '../types';
import { isInvoicedOrder } from './invoiceSeries';

type OrderLike = Pick<Order, 'status' | 'billing'> | null | undefined;

export const isDeliveredOrder = (order: OrderLike) => order?.status === 'DELIVERED';

export const isDeliveredPaymentPending = (order: OrderLike) => {
  if (!order || order.status !== 'DELIVERED' || !order.billing) return false;
  const payments = order.billing.payments || [];
  const hasAdvancePayment = payments.some(p => p.type === 'ADVANCE');
  const advance = hasAdvancePayment ? 0 : (order.billing.advance ?? 0);
  const paid = payments.reduce((sum, p) => sum + (p.amount ?? 0), 0) + advance;
  const total = order.billing.total ?? 0;
  return Math.max(0, total - paid) > 0;
};

export const getOrderNumberLabel = (order: OrderLike) =>
  isInvoicedOrder(order) ? 'Invoice No.' : 'Order No.';

export const getOrderNumberLabelWithColon = (order: OrderLike) =>
  isInvoicedOrder(order) ? 'Invoice No:' : 'Order No:';

export const getPrimaryDisplayNumber = (order: OrderLike) =>
  isInvoicedOrder(order) ? order?.billing?.billNumber || '' : (order as Order | undefined)?.orderNumber || '';

export const getOrderNumberDisplay = (order: Order | null | undefined) => {
  if (!order) return 'Order No. -';
  if (isInvoicedOrder(order)) {
    return `Order No. ${order.orderNumber || '-'} | Invoice No. ${order.billing?.billNumber || '-'}`;
  }
  return `Order No. ${order.orderNumber || '-'}`;
};
